// Whether this app can reach the install that serves it (S12.02). The installed app opens from the
// service worker's copy of the shell even with no network, but nothing it shows is ever cached, so
// without the operator listener there is nothing to show: the app says so on the offline screen.
//
// Offline means the browser says it is offline, or a request to the operator listener failed
// without an answer. Any answer at all, even an error status, means the install is there. The probe
// is `GET /health`: the liveness route needs no token and answers the status and the version only.
// The service worker has no route for it, so the answer always comes from the network.

import { address, atDoor } from '../api/place';
import type { Session } from '../api/session';

export const PROBE_PATH = '/health';
/** How often the offline screen tries again by itself. */
export const RETRY_MS = 15_000;

export interface Reachability {
  subscribe(listener: () => void): () => void;
  offline(): boolean;
  /** Asks the install now; resolves once the answer (or its absence) is known. */
  check(): Promise<void>;
  stop(): void;
}

export interface ReachabilityOptions {
  /** The window whose `online` and `offline` events and `navigator.onLine` count. */
  win?: Pick<Window, 'addEventListener' | 'removeEventListener' | 'setTimeout' | 'clearTimeout'> & {
    navigator: Pick<Navigator, 'onLine'>;
  };
  fetch?: typeof fetch;
  /** Signed-in session: at the shared address `/ui/c/<tag>/health` carries the bearer token. */
  session?: Pick<Session, 'token'>;
  retryMs?: number;
}

export function createReachability(options: ReachabilityOptions = {}): Reachability {
  const win = options.win ?? window;
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const retryMs = options.retryMs ?? RETRY_MS;
  const listeners = new Set<() => void>();
  let offline = win.navigator.onLine === false;
  let retry: number | undefined;
  let checking: Promise<void> | undefined;

  const set = (next: boolean) => {
    if (retry !== undefined) win.clearTimeout(retry);
    retry = next ? win.setTimeout(() => void check(), retryMs) : undefined;
    if (next === offline) return;
    offline = next;
    for (const listener of listeners) listener();
  };

  async function probe(): Promise<void> {
    if (win.navigator.onLine === false) return set(true);
    try {
      const token = options.session?.token() ?? null;
      const door = atDoor();
      const target = door && options.session !== undefined && token === null ? PROBE_PATH : address(PROBE_PATH);
      await doFetch(target, {
        method: 'GET',
        ...(door && token !== null ? { headers: { authorization: `Bearer ${token}` } } : {}),
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      set(false);
    } catch {
      set(true);
    }
  }

  function check(): Promise<void> {
    checking ??= probe().finally(() => {
      checking = undefined;
    });
    return checking;
  }

  const onOffline = () => set(true);
  const onOnline = () => void check();
  win.addEventListener('offline', onOffline);
  win.addEventListener('online', onOnline);
  if (offline) set(true);

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    offline: () => offline,
    check,
    stop() {
      win.removeEventListener('offline', onOffline);
      win.removeEventListener('online', onOnline);
      if (retry !== undefined) win.clearTimeout(retry);
      listeners.clear();
    },
  };
}
