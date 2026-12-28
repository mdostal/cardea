// The Cardea extension's service worker (D96, PANT-3236), serialized into the extension by bundle.ts.
// It connects to Cardea on this machine only, opens a Google Meet link in a window of its own, and runs
// the page calls Cardea names, from its own table, in that window's tab and in no other. It reads no
// cookies, opens no debugger, and touches no tab the operator opened.

// biome-ignore lint/suspicious/noExplicitAny: the Chrome extension API, typed only where it is used.
type Api = any;
declare const chrome: Api;
declare const WebSocket: new (
  url: string,
) => {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
};
declare function setTimeout(fn: () => void, ms: number): unknown;

export interface WorkerConfig {
  port: number;
  token: string;
  version: string;
}

// biome-ignore lint/suspicious/noExplicitAny: page functions of every shape.
type Table = Record<string, (...args: any[]) => unknown>;

interface Message {
  id?: number;
  t?: string;
  url?: unknown;
  tab?: unknown;
  fn?: unknown;
  arg?: unknown;
  inject?: unknown;
  relay?: unknown;
}

export function extensionWorker(config: WorkerConfig, CALLS: Table, RELAY: Table) {
  const MEET = 'https://meet.google.com';
  const ROOM = /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
  /** The tabs this extension opened for Cardea, with what runs in each on every load. */
  const tabs = new Map<number, { inject: { fn: string; arg: unknown }[]; relay: boolean }>();
  let socket: InstanceType<typeof WebSocket> | undefined;
  const has = (table: Table, name: unknown): name is string => typeof name === 'string' && Object.hasOwn(table, name);
  const send = (message: unknown) => {
    if (socket?.readyState === 1) socket.send(JSON.stringify(message));
  };
  const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  async function run(tabId: number, world: 'MAIN' | 'ISOLATED', fn: Table[string], arg: unknown) {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      world,
      func: fn,
      args: arg === undefined ? [] : [arg],
      injectImmediately: true,
    });
    return result?.result;
  }

  async function open(url: string): Promise<number> {
    const opened = await chrome.windows.create({ url, focused: false, width: 1280, height: 900 });
    const id = opened?.tabs?.[0]?.id;
    if (typeof id !== 'number') throw new Error('no tab');
    return id;
  }

  async function handle(message: Message) {
    if (message.t === 'ping') return send({ t: 'pong' });
    const id = message.id;
    try {
      let value: unknown;
      if (message.t === 'open') {
        if (typeof message.url !== 'string' || !ROOM.test(message.url)) throw new Error('not a Meet room');
        const inject = (Array.isArray(message.inject) ? message.inject : []).filter((step: { fn?: unknown }) =>
          has(CALLS, step?.fn),
        );
        const tab = await open(message.url);
        tabs.set(tab, { inject, relay: message.relay === true });
        value = tab;
      } else if (message.t === 'call') {
        if (typeof message.tab !== 'number' || !tabs.has(message.tab) || !has(CALLS, message.fn))
          throw new Error('not allowed');
        value = await run(message.tab, 'MAIN', CALLS[message.fn] as Table[string], message.arg);
      } else if (message.t === 'close') {
        if (typeof message.tab === 'number' && tabs.delete(message.tab))
          await chrome.tabs.remove(message.tab).catch(() => {});
        value = true;
      } else if (message.t === 'probe') {
        // Whether this profile is signed in to Google, read from Meet's own start page, then closed.
        const tab = await open(`${MEET}/`);
        tabs.set(tab, { inject: [], relay: false });
        try {
          value = 'unknown';
          for (let i = 0; i < 30 && value === 'unknown'; i += 1) {
            await pause(500);
            value = await run(tab, 'MAIN', CALLS.meetAccount as Table[string], undefined).catch(() => 'unknown');
          }
        } finally {
          tabs.delete(tab);
          await chrome.tabs.remove(tab).catch(() => {});
        }
      } else {
        throw new Error('unknown request');
      }
      send({ id, ok: true, value });
    } catch (error) {
      send({ id, ok: false, error: String((error as Error)?.message ?? error).slice(0, 200) });
    }
  }

  function connect() {
    if (!config.port) return; // Setup only. Cardea writes the bound port before starting Chrome.
    if (socket && socket.readyState <= 1) return;
    const ws = new WebSocket(`ws://127.0.0.1:${config.port}/cardea-meet`);
    socket = ws;
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', token: config.token, version: config.version }));
    ws.onmessage = (event) => {
      try {
        void handle(JSON.parse(String(event.data)) as Message);
      } catch {
        /* Not a request. */
      }
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      if (socket === ws) socket = undefined;
      // Without Cardea nobody hears or speaks for the receptionist: it leaves every meeting.
      for (const tab of [...tabs.keys()]) {
        tabs.delete(tab);
        chrome.tabs.remove(tab).catch(() => {});
      }
    };
  }

  chrome.webNavigation.onCommitted.addListener(async (details: { tabId: number; frameId: number; url: string }) => {
    const tab = tabs.get(details.tabId);
    if (!tab || details.frameId !== 0 || new URL(details.url).origin !== MEET) return;
    // Before Meet's own scripts ask for a microphone: the receptionist's voice and ears, as Playwright's
    // init scripts did, on every load of this tab only.
    for (const step of tab.inject)
      await run(details.tabId, 'MAIN', CALLS[step.fn] as Table[string], step.arg).catch(() => {});
    if (tab.relay) await run(details.tabId, 'ISOLATED', RELAY.frameRelay as Table[string], undefined).catch(() => {});
  });
  chrome.tabs.onRemoved.addListener((tab: number) => {
    if (tabs.delete(tab)) send({ t: 'gone', tab });
  });
  chrome.runtime.onMessage.addListener(
    (
      message: { t?: unknown; packet?: unknown },
      sender: { tab?: { id?: number }; frameId?: number; origin?: string },
    ) => {
      const tab = sender.tab?.id;
      if (message?.t !== 'frame' || tab === undefined || !tabs.get(tab)?.relay) return;
      if (sender.frameId !== 0 || sender.origin !== MEET) return;
      send({ t: 'frame', tab, packet: message.packet });
    },
  );
  chrome.alarms.create('cardea-connect', { periodInMinutes: 0.5 });
  chrome.alarms.onAlarm.addListener(connect);
  chrome.runtime.onStartup.addListener(connect);
  chrome.runtime.onInstalled.addListener(connect);
  connect();
}
