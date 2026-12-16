// Runs the generated service worker (`dist/sw.js` and the workbox runtime it loads) in a Node `vm`
// context that stands in for a browser's ServiceWorkerGlobalScope: `caches` is an in-memory
// CacheStorage that records every write, `fetch` is the test's network, and `install`, `activate` and
// `fetch` events are dispatched the way a browser does. The worker's code runs unchanged; only the
// browser around it is a fake. No network, no browser.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

/** The network as the worker sees it; throws a TypeError when offline, as `fetch` does. */
export type Network = (request: Request) => Promise<Response>;

class FakeCache {
  readonly entries = new Map<string, Response>();
  constructor(private readonly writes: string[]) {}

  private key(request: RequestInfo | URL, ignoreSearch = false): string {
    const url = new URL(typeof request === 'string' || request instanceof URL ? request : request.url);
    if (ignoreSearch) url.search = '';
    return url.href;
  }

  async match(request: RequestInfo | URL, options: { ignoreSearch?: boolean } = {}) {
    const wanted = this.key(request, options.ignoreSearch);
    for (const [url, response] of this.entries) {
      if (this.key(url, options.ignoreSearch) === wanted) return response.clone();
    }
    return undefined;
  }

  async put(request: RequestInfo | URL, response: Response) {
    const url = this.key(request);
    this.writes.push(url);
    this.entries.set(url, response.clone());
  }

  async keys() {
    return [...this.entries.keys()].map((url) => new Request(url));
  }

  async delete(request: RequestInfo | URL) {
    return this.entries.delete(this.key(request));
  }
}

class FakeCacheStorage {
  readonly stores = new Map<string, FakeCache>();
  /** Every URL ever written to any cache, in order. */
  readonly writes: string[] = [];

  async open(name: string) {
    let cache = this.stores.get(name);
    if (!cache) {
      cache = new FakeCache(this.writes);
      this.stores.set(name, cache);
    }
    return cache;
  }

  async has(name: string) {
    return this.stores.has(name);
  }

  async keys() {
    return [...this.stores.keys()];
  }

  async delete(name: string) {
    return this.stores.delete(name);
  }

  async match(request: RequestInfo | URL, options?: { ignoreSearch?: boolean }) {
    for (const cache of this.stores.values()) {
      const found = await cache.match(request, options);
      if (found) return found;
    }
    return undefined;
  }

  /** Every URL held in any cache now. */
  async urls(): Promise<string[]> {
    return [...this.stores.values()].flatMap((cache) => [...cache.entries.keys()]).sort();
  }
}

class ExtendableEvent extends Event {
  readonly pending: Promise<unknown>[] = [];
  waitUntil(promise: Promise<unknown>) {
    this.pending.push(promise);
  }
}

class FetchEvent extends ExtendableEvent {
  readonly request: Request;
  readonly preloadResponse = Promise.resolve(undefined);
  readonly clientId = '';
  readonly resultingClientId = '';
  responded: Promise<Response> | undefined;
  constructor(type: string, init: { request: Request }) {
    super(type);
    this.request = init.request;
  }
  respondWith(response: Promise<Response> | Response) {
    if (this.responded) throw new Error('respondWith called twice');
    this.responded = Promise.resolve(response);
  }
}

/** A request the way a browser sends a page load: Node's Request refuses `mode: 'navigate'`. */
class NavigationRequest extends Request {
  override get mode(): RequestMode {
    return 'navigate';
  }
}

export interface PageRequest {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  navigate?: boolean;
}

export interface FetchOutcome {
  /** True when the worker answered the request itself (from a cache); false when it let it through. */
  handled: boolean;
  /** What the page gets: the worker's answer, or the network's. Rejects when neither answers. */
  response: Promise<Response>;
}

export interface LoadedWorker {
  caches: FakeCacheStorage;
  install(): Promise<void>;
  activate(): Promise<void>;
  /** Sends a request from a page the worker controls, as the browser would. */
  fetch(path: string, init?: PageRequest): Promise<FetchOutcome>;
}

/**
 * Loads `dist/sw.js` for an app served at `${origin}${scope}`. `network` answers every request the
 * worker lets through, and every request it makes itself (precaching).
 */
export function loadWorker(dist: string, opts: { origin: string; scope: string; network: Network }): LoadedWorker {
  const caches = new FakeCacheStorage();
  const listeners = new Map<string, ((event: Event) => void)[]>();
  const location = new URL(`${opts.origin}${opts.scope}sw.js`);
  const network: Network = (request) => opts.network(request);
  // In a worker, a relative address in `new Request` is read against the worker's own address.
  class WorkerRequest extends Request {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === 'string' ? new URL(input, location).href : input, init);
    }
  }

  const scope: Record<string, unknown> = {
    location,
    registration: { scope: `${opts.origin}${opts.scope}` },
    caches,
    clients: { matchAll: async () => [], claim: async () => {}, openWindow: async () => null },
    skipWaiting: async () => {},
    addEventListener(type: string, listener: (event: Event) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    fetch: (input: RequestInfo | URL, init?: RequestInit) => network(new WorkerRequest(input, init)),
    Request: WorkerRequest,
    Response,
    Headers,
    URL,
    URLSearchParams,
    ReadableStream,
    Blob,
    Event,
    ExtendableEvent,
    FetchEvent,
    setTimeout,
    clearTimeout,
    console,
  };
  scope.self = scope;
  const context = vm.createContext(scope);
  // `importScripts` runs a file of the build in the worker's own scope, synchronously, as in a browser.
  scope.importScripts = (...urls: string[]) => {
    for (const url of urls) {
      const file = new URL(url, location);
      if (file.origin !== location.origin || !file.pathname.startsWith(opts.scope)) {
        throw new Error(`importScripts outside the app: ${file.href}`);
      }
      const name = file.pathname.slice(opts.scope.length);
      vm.runInContext(readFileSync(join(dist, name), 'utf8'), context, { filename: name });
    }
  };
  vm.runInContext(readFileSync(join(dist, 'sw.js'), 'utf8'), context, { filename: 'sw.js' });

  async function dispatch(event: ExtendableEvent) {
    for (const listener of listeners.get(event.type) ?? []) listener(event);
    // A waitUntil promise may add more while it runs (workbox does): wait until none is left.
    for (let done = 0; done < event.pending.length; done++) await event.pending[done];
  }

  async function settle() {
    // The worker's `define` loader resolves its modules on later turns; wait until it has listened.
    for (let turn = 0; turn < 50 && !listeners.has('install'); turn++) await new Promise((r) => setTimeout(r, 0));
    if (!listeners.has('install')) throw new Error('the worker registered no install listener');
  }

  return {
    caches,
    async install() {
      await settle();
      await dispatch(new ExtendableEvent('install'));
    },
    async activate() {
      await dispatch(new ExtendableEvent('activate'));
    },
    async fetch(path, init = {}) {
      const url = new URL(path, `${opts.origin}${opts.scope}`).href;
      const requestInit: RequestInit = {
        method: init.method ?? 'GET',
        headers: init.headers ?? {},
        ...(init.body === undefined ? {} : { body: init.body }),
      };
      const request = init.navigate ? new NavigationRequest(url, requestInit) : new Request(url, requestInit);
      const event = new FetchEvent('fetch', { request });
      for (const listener of listeners.get('fetch') ?? []) listener(event);
      const handled = event.responded !== undefined;
      // Not answered by the worker: the browser sends the request to the network itself.
      const response = event.responded ?? network(request.clone());
      // The page waits for the answer, not for the worker's housekeeping; let that finish too.
      const done = response.then(
        async (value) => {
          for (let i = 0; i < event.pending.length; i++) await event.pending[i];
          return value;
        },
        async (error: unknown) => {
          for (let i = 0; i < event.pending.length; i++) await event.pending[i]?.catch(() => {});
          throw error;
        },
      );
      return { handled, response: done };
    },
  };
}
