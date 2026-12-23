// Cardea's end of the extension link (D96, PANT-3236): a WebSocket on this machine's loopback only. It takes
// one connection, from the Cardea extension's own id with the token Cardea wrote into it, and nothing else.
// Requests name a page call from the extension's table; no code crosses this link.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type WebSocket from 'ws';
import { WebSocketServer } from 'ws';
import { configureWorker, type ExtensionIdentity } from './bundle.js';
import { callName } from './calls.js';

export const BRIDGE_PATH = '/cardea-meet';

/** Whether Cardea's extension is there: `connected`, `missing` (none came) or `outdated` (needs a reload). */
export type LinkState = 'connected' | 'missing' | 'outdated';

/** One meeting window the extension opened. */
export interface ExtensionTab {
  /** Runs a page call by name in the tab: `fn` must be one of the extension's own (calls.ts). */
  evaluate<A, R>(fn: (arg: A) => R, arg?: A): Promise<Awaited<R>>;
  /** Audio frames from the tab (installReceivers through the relay). */
  onFrame(cb: ((packet: unknown) => void) | undefined): void;
  /** Aborts when the window is gone or the extension went away. */
  gone: AbortSignal;
  close(): Promise<void>;
}

export interface ExtensionLink {
  state(): LinkState;
  /** Waits up to `ms` for the extension to connect. */
  waitFor(ms: number): Promise<LinkState>;
  /** Opens `url` (a Meet room) in a window of its own, running `inject` in it on every load before Meet's code. */
  open(url: string, inject: { fn: unknown; arg?: unknown }[], relay: boolean): Promise<ExtensionTab>;
  /** Whether this Chrome profile is signed in to Google, as Meet shows it. */
  probe(): Promise<'signed_in' | 'signed_out' | 'unknown'>;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Opens the bridge for one receptionist's extension on 127.0.0.1:`identity.port`. */
export async function openBridge(identity: ExtensionIdentity, host = '127.0.0.1') {
  const origin = `chrome-extension://${identity.id}`;
  const server = new WebSocketServer({
    host,
    port: identity.port,
    path: BRIDGE_PATH,
    maxPayload: 1 << 20,
    verifyClient: ({ origin: from, req }: { origin: string; req: IncomingMessage }) =>
      from === origin &&
      req.socket.remoteAddress !== undefined &&
      /^(127\.|::1$|::ffff:127\.)/.test(req.socket.remoteAddress),
  });
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  server.on('error', () => {});
  // Keep the socket reserved throughout setup. A probe cannot steal a meeting's port.
  if (!identity.port) {
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing Meet bridge port');
      // The OS may reuse this port later. A stale worker must never present a future launch's token.
      identity = configureWorker({ ...identity, token: randomBytes(32).toString('base64url') }, address.port);
    } catch (error) {
      server.close();
      throw error;
    }
  }

  let socket: WebSocket | undefined;
  let version: string | undefined;
  let next = 1;
  const pending = new Map<number, Pending>();
  const tabs = new Map<number, { frame?: (packet: unknown) => void; gone: AbortController }>();
  const waiters = new Set<() => void>();
  const state = (): LinkState =>
    socket ? 'connected' : version !== undefined && version !== identity.version ? 'outdated' : 'missing';
  const wake = () => {
    for (const fn of [...waiters]) fn();
  };

  function drop(ws: WebSocket) {
    if (socket !== ws) return;
    socket = undefined;
    for (const [id, call] of pending) {
      clearTimeout(call.timer);
      call.reject(new Error('Cardea extension disconnected'));
      pending.delete(id);
    }
    for (const tab of tabs.values()) tab.gone.abort();
    tabs.clear();
    wake();
  }

  server.on('connection', (ws) => {
    let hello = false;
    const late = setTimeout(() => ws.close(), 5000);
    ws.on('message', (raw) => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(String(raw)) as Record<string, unknown>;
      } catch {
        return ws.close();
      }
      if (!hello) {
        clearTimeout(late);
        if (message.t !== 'hello' || typeof message.token !== 'string' || !same(message.token, identity.token))
          return ws.close(1008);
        version = typeof message.version === 'string' ? message.version : '';
        if (version !== identity.version) {
          // An older copy of the extension is loaded: it runs other page calls. The operator reloads it.
          ws.close(1008);
          return wake();
        }
        hello = true;
        if (socket) socket.close();
        socket = ws;
        return wake();
      }
      if (socket !== ws) return;
      if (typeof message.id === 'number') {
        const call = pending.get(message.id);
        if (!call) return;
        pending.delete(message.id);
        clearTimeout(call.timer);
        if (message.ok === true) call.resolve(message.value);
        else call.reject(new Error(typeof message.error === 'string' ? message.error : 'extension call failed'));
      } else if (message.t === 'frame' && typeof message.tab === 'number') {
        tabs.get(message.tab)?.frame?.(message.packet);
      } else if (message.t === 'gone' && typeof message.tab === 'number') {
        tabs.get(message.tab)?.gone.abort();
        tabs.delete(message.tab);
      }
    });
    ws.on('close', () => {
      clearTimeout(late);
      drop(ws);
    });
    ws.on('error', () => {});
  });

  // Keeps the extension's service worker awake while Cardea is up.
  const ping = setInterval(() => socket?.send(JSON.stringify({ t: 'ping' })), 20_000);
  ping.unref();

  function request(body: Record<string, unknown>, ms: number): Promise<unknown> {
    const ws = socket;
    if (!ws) return Promise.reject(new Error('Cardea extension not connected'));
    const id = next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Cardea extension did not answer'));
      }, ms);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ ...body, id }));
    });
  }

  const link: ExtensionLink = {
    state,
    waitFor(ms) {
      if (state() === 'connected' || ms <= 0) return Promise.resolve(state());
      return new Promise((resolve) => {
        const done = () => {
          if (state() !== 'connected' && version === undefined) return;
          clearTimeout(timer);
          waiters.delete(done);
          resolve(state());
        };
        const timer = setTimeout(() => {
          waiters.delete(done);
          resolve(state());
        }, ms);
        waiters.add(done);
      });
    },
    async open(url, inject, relay) {
      const steps = inject.map(({ fn, arg }) => ({ fn: callName(fn), arg }));
      const tab = await request({ t: 'open', url, inject: steps, relay }, 15_000);
      if (typeof tab !== 'number') throw new Error('Cardea extension opened no tab');
      const entry = { gone: new AbortController() } as { frame?: (packet: unknown) => void; gone: AbortController };
      tabs.set(tab, entry);
      return {
        gone: entry.gone.signal,
        // biome-ignore lint/suspicious/noExplicitAny: values come back as the page call returned them.
        evaluate: async (fn: any, arg?: unknown) => {
          if (entry.gone.signal.aborted) throw new Error('Meet window closed');
          return (await request({ t: 'call', tab, fn: callName(fn), arg }, 30_000)) as never;
        },
        onFrame(cb) {
          entry.frame = cb;
        },
        async close() {
          if (tabs.delete(tab)) {
            entry.gone.abort();
            await request({ t: 'close', tab }, 5_000).catch(() => {});
          }
        },
      };
    },
    async probe() {
      const value = await request({ t: 'probe' }, 25_000);
      return value === 'signed_in' || value === 'signed_out' ? value : 'unknown';
    },
  };
  return {
    link,
    identity,
    async close() {
      clearInterval(ping);
      socket?.close();
      for (const ws of server.clients) ws.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const open = new Map<number, { id: string; bridge: Promise<Awaited<ReturnType<typeof openBridge>>>; refs: number }>();

/** The bridge for this receptionist's extension, shared while anything holds it; `release` when done. */
export async function acquireBridge(identity: ExtensionIdentity) {
  if (!identity.port) {
    const bridge = await openBridge(identity);
    return { identity: bridge.identity, link: bridge.link, release: bridge.close };
  }
  let entry = open.get(identity.port);
  if (entry && entry.id !== identity.id)
    throw new Error(`extension_port ${identity.port} is used by another receptionist`);
  if (!entry) {
    entry = { id: identity.id, bridge: openBridge(identity), refs: 0 };
    open.set(identity.port, entry);
    entry.bridge.catch(() => open.delete(identity.port));
  }
  entry.refs += 1;
  const held = entry;
  const bridge = await held.bridge.catch((error) => {
    held.refs -= 1;
    throw error;
  });
  let released = false;
  return {
    identity: bridge.identity,
    link: bridge.link,
    async release() {
      if (released) return;
      released = true;
      held.refs -= 1;
      if (held.refs === 0 && open.get(identity.port) === held) {
        open.delete(identity.port);
        await bridge.close();
      }
    },
  };
}
