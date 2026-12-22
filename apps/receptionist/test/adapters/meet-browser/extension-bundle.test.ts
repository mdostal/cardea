// PANT-3236 (D96): the Cardea Meet extension Cardea writes for one receptionist. Its manifest asks for the
// meeting's site and three permissions only, its id is fixed by its key, and its worker, run here from the
// written background.js against a stand-in of Chrome's extension API, acts only in windows it opened and
// runs only the page calls of its own table.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { expect, it } from 'vitest';
import {
  EXTENSION_HOSTS,
  EXTENSION_PERMISSIONS,
  extensionId,
  writeExtension,
} from '../../../src/adapters/channel/meet-browser/extension/bundle.js';
import { PAGE_CALLS } from '../../../src/adapters/channel/meet-browser/extension/calls.js';
import { testHomeRoot } from '../../support/test-home.js';

const ROOM = 'https://meet.google.com/abc-defg-hij';
const flush = async () => {
  for (let n = 0; n < 5; n++) await new Promise((resolve) => setImmediate(resolve));
};

it('asks for the meeting site and scripting, navigation and alarms only, under a fixed id', () => {
  const dir = join(testHomeRoot(), 'desk');
  const first = writeExtension(dir, 47_831);
  const manifest = JSON.parse(readFileSync(join(first.folder, 'manifest.json'), 'utf8'));
  expect(manifest.permissions).toEqual(['scripting', 'webNavigation', 'alarms']);
  expect(EXTENSION_PERMISSIONS).toEqual(manifest.permissions);
  expect(manifest.host_permissions).toEqual(['https://meet.google.com/*']);
  expect(EXTENSION_HOSTS).toEqual(manifest.host_permissions);
  expect(Object.keys(manifest).sort()).toEqual([
    'background',
    'description',
    'host_permissions',
    'key',
    'manifest_version',
    'minimum_chrome_version',
    'name',
    'permissions',
    'version',
  ]);
  expect(manifest.manifest_version).toBe(3);
  expect(first.id).toMatch(/^[a-p]{32}$/);
  expect(first.id).toBe(extensionId(Buffer.from(manifest.key, 'base64')));

  // The token is in the worker only, never in the manifest; the folder and the state are the service's own.
  const worker = readFileSync(join(first.folder, 'background.js'), 'utf8');
  expect(worker).toContain(first.token);
  expect(JSON.stringify(manifest)).not.toContain(first.token);
  expect(statSync(first.folder).mode & 0o777).toBe(0o700);
  expect(statSync(join(dir, 'meet-extension.json')).mode & 0o777).toBe(0o600);
  expect(statSync(join(first.folder, 'background.js')).mode & 0o777).toBe(0o600);

  // Written again, it is the same extension; another port is another version the operator reloads.
  const before = statSync(join(first.folder, 'background.js')).mtimeMs;
  expect(writeExtension(dir, 47_831)).toEqual(first);
  expect(statSync(join(first.folder, 'background.js')).mtimeMs).toBe(before);
  const moved = writeExtension(dir, 47_832);
  expect([moved.id, moved.token]).toEqual([first.id, first.token]);
  expect(moved.version).not.toBe(first.version);
});

/** The written worker, run against stand-ins of the Chrome extension API and the browser's WebSocket. */
function loadWorker() {
  const dir = join(testHomeRoot(), 'desk');
  const identity = writeExtension(dir, 47_831);
  const source = readFileSync(join(identity.folder, 'background.js'), 'utf8');
  const listeners: Record<string, (...args: never[]) => unknown> = {};
  const on = (name: string) => ({ addListener: (fn: (...args: never[]) => unknown) => (listeners[name] = fn) });
  const ran: { tabId: number; world: string; name: string; args: unknown[] }[] = [];
  const removed: number[] = [];
  let nextTab = 1;
  const chrome = {
    scripting: {
      executeScript: async ({
        target,
        world,
        func,
        args,
      }: {
        target: { tabId: number };
        world: string;
        func: { name: string };
        args: unknown[];
      }) => {
        const { tabId } = target;
        const { name } = func;
        ran.push({ tabId, world, name, args });
        return [{ result: `ran ${name}` }];
      },
    },
    windows: { create: async () => ({ tabs: [{ id: nextTab++ }] }) },
    tabs: { remove: async (tab: number) => void removed.push(tab), onRemoved: on('removed') },
    webNavigation: { onCommitted: on('committed') },
    runtime: { onMessage: on('message'), onStartup: on('startup'), onInstalled: on('installed') },
    alarms: { create: () => {}, onAlarm: on('alarm') },
  };
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    readyState = 0;
    sent: Record<string, unknown>[] = [];
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    constructor(readonly url: string) {
      sockets.push(this);
    }
    send(data: string) {
      this.sent.push(JSON.parse(data));
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
    open() {
      this.readyState = 1;
      this.onopen?.();
    }
    async deliver(message: unknown) {
      this.onmessage?.({ data: JSON.stringify(message) });
      await flush();
      return this.sent.at(-1);
    }
  }
  runInContext(source, createContext({ chrome, WebSocket: FakeSocket, setTimeout, URL }));
  const socket = sockets[0] as FakeSocket;
  socket.open();
  return { identity, socket, ran, removed, listeners };
}

it('says hello with its token, and opens only a Meet room in a window of its own', async () => {
  const w = loadWorker();
  expect(w.socket.url).toBe('ws://127.0.0.1:47831/cardea-meet');
  expect(w.socket.sent[0]).toEqual({ t: 'hello', token: w.identity.token, version: w.identity.version });

  for (const url of [
    'https://example.com/abc-defg-hij',
    `${ROOM}?authuser=1`,
    'https://meet.google.com/',
    'https://accounts.google.com/',
    'javascript:alert(1)',
  ])
    expect(await w.socket.deliver({ id: 1, t: 'open', url, inject: [] })).toEqual({
      id: 1,
      ok: false,
      error: 'not a Meet room',
    });

  // Steps outside the table are dropped; the ones kept run on every Meet load of that tab only.
  const inject = [
    { fn: 'installVoice', arg: { displayName: 'Example Desk' } },
    { fn: 'eval', arg: 'alert(1)' },
    { fn: 'constructor' },
    { fn: '__proto__' },
  ];
  expect(await w.socket.deliver({ id: 2, t: 'open', url: ROOM, inject, relay: true })).toEqual({
    id: 2,
    ok: true,
    value: 1,
  });
  expect(w.ran).toEqual([]);
  await w.listeners.committed?.({ tabId: 1, frameId: 0, url: ROOM } as never);
  await flush();
  expect(w.ran).toEqual([
    { tabId: 1, world: 'MAIN', name: 'installVoice', args: [{ displayName: 'Example Desk' }] },
    { tabId: 1, world: 'ISOLATED', name: 'frameRelay', args: [] },
  ]);
  // Not in a frame, not off Meet, not in a tab the operator opened.
  await w.listeners.committed?.({ tabId: 1, frameId: 3, url: ROOM } as never);
  await w.listeners.committed?.({ tabId: 1, frameId: 0, url: 'https://accounts.google.com/x' } as never);
  await w.listeners.committed?.({ tabId: 9, frameId: 0, url: ROOM } as never);
  await flush();
  expect(w.ran).toHaveLength(2);
});

it('runs page calls from its own table in its own tabs only', async () => {
  const w = loadWorker();
  await w.socket.deliver({ id: 1, t: 'open', url: ROOM, inject: [] });
  expect(await w.socket.deliver({ id: 2, t: 'call', tab: 1, fn: 'meetDoor', arg: 'join' })).toEqual({
    id: 2,
    ok: true,
    value: 'ran meetDoor',
  });
  expect(w.ran).toEqual([{ tabId: 1, world: 'MAIN', name: 'meetDoor', args: ['join'] }]);
  for (const [tab, fn] of [
    [7, 'meetDoor'],
    [1, 'eval'],
    [1, 'constructor'],
    [1, 'toString'],
    [1, '__proto__'],
    [1, 'frameRelay'],
  ])
    expect(await w.socket.deliver({ id: 3, t: 'call', tab, fn })).toEqual({ id: 3, ok: false, error: 'not allowed' });
  expect(await w.socket.deliver({ id: 4, t: 'cookies' })).toEqual({ id: 4, ok: false, error: 'unknown request' });
  expect(await w.socket.deliver({ id: 5, t: 'close', tab: 7 })).toEqual({ id: 5, ok: true, value: true });
  expect(w.removed).toEqual([]);
  expect(w.ran).toHaveLength(1);

  // Every page call Cardea names is in the table the worker carries.
  for (const name of Object.keys(PAGE_CALLS))
    expect((await w.socket.deliver({ id: 6, t: 'call', tab: 1, fn: name })) as { ok: boolean }).toMatchObject({
      ok: true,
    });
});

it('relays audio from its own tab and leaves every meeting when Cardea goes away', async () => {
  const w = loadWorker();
  await w.socket.deliver({ id: 1, t: 'open', url: ROOM, inject: [], relay: true });
  await w.socket.deliver({ id: 2, t: 'open', url: 'https://meet.google.com/xyz-abcd-efg', inject: [] });
  const frame = { t: 'frame', packet: { n: 1 } };
  const meet = { frameId: 0, origin: 'https://meet.google.com' };
  w.listeners.message?.(frame as never, { tab: { id: 1 }, ...meet } as never);
  w.listeners.message?.(frame as never, { tab: { id: 2 }, ...meet } as never);
  w.listeners.message?.(frame as never, { tab: { id: 1 }, frameId: 0, origin: 'https://evil.example' } as never);
  w.listeners.message?.(frame as never, { tab: { id: 1 }, frameId: 2, origin: meet.origin } as never);
  expect(w.socket.sent.filter((m) => m.t === 'frame')).toEqual([{ t: 'frame', tab: 1, packet: { n: 1 } }]);

  // The operator closed one window: Cardea hears it is gone.
  w.listeners.removed?.(2 as never);
  w.listeners.removed?.(5 as never);
  expect(w.socket.sent.filter((m) => m.t === 'gone')).toEqual([{ t: 'gone', tab: 2 }]);

  w.socket.close();
  await flush();
  expect(w.removed).toEqual([1]);
});
