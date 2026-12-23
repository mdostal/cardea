// PANT-3236 (D96): Cardea's end of the extension link. Only the Cardea extension's own origin with the token
// Cardea wrote into it connects, on loopback; requests carry page call names, never code.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import WebSocket from 'ws';
import { acquireBridge, BRIDGE_PATH, openBridge } from '../../../src/adapters/channel/meet-browser/extension/bridge.js';
import { type ExtensionIdentity, writeExtension } from '../../../src/adapters/channel/meet-browser/extension/bundle.js';
import { meetDoor } from '../../../src/adapters/channel/meet-browser/extension/door.js';
import { installVoice } from '../../../src/adapters/channel/meet-browser/meet-page.js';
import { testHomeRoot } from '../../support/test-home.js';

const ID = 'abcdefghijklmnopabcdefghijklmnop';

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

const identityOn = async (over: Partial<ExtensionIdentity> = {}): Promise<ExtensionIdentity> => ({
  id: ID,
  token: 'a-token-for-the-test',
  version: 'v-current',
  port: await freePort(),
  folder: '/nowhere',
  ...over,
});

const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

/** A client on the bridge, as the extension's worker would be. */
async function client(identity: ExtensionIdentity, origin = `chrome-extension://${ID}`) {
  const ws = new WebSocket(`ws://127.0.0.1:${identity.port}${BRIDGE_PATH}`, { origin });
  cleanups.push(() => ws.terminate());
  const received: Record<string, unknown>[] = [];
  ws.on('message', (raw) => received.push(JSON.parse(String(raw))));
  const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)));
  const opened = await new Promise<boolean>((resolve) => {
    ws.once('open', () => resolve(true));
    ws.once('error', () => resolve(false));
  });
  const next = async () => {
    for (let n = 0; n < 200 && received.length === 0; n++) await new Promise((r) => setTimeout(r, 5));
    return received.shift() as Record<string, unknown>;
  };
  return { ws, opened, closed, next, send: (m: unknown) => ws.send(JSON.stringify(m)) };
}

async function bridged() {
  const identity = await identityOn();
  const bridge = await openBridge(identity);
  cleanups.push(() => bridge.close());
  return { identity, bridge };
}

it('refuses another origin, a wrong token and an old copy of the extension', async () => {
  const { identity, bridge } = await bridged();
  expect((await client(identity, 'https://meet.google.com')).opened).toBe(false);
  expect((await client(identity, 'chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba')).opened).toBe(false);

  const wrong = await client(identity);
  expect(wrong.opened).toBe(true);
  wrong.send({ t: 'hello', token: 'a-token-for-the-tesT', version: 'v-current' });
  expect(await wrong.closed).toBe(1008);
  expect(bridge.link.state()).toBe('missing');

  const old = await client(identity);
  old.send({ t: 'hello', token: identity.token, version: 'v-older' });
  expect(await old.closed).toBe(1008);
  expect(bridge.link.state()).toBe('outdated');
  expect(await bridge.link.waitFor(10)).toBe('outdated');
});

it('opens a window and runs page calls by name, and fails them all when the extension goes', async () => {
  const { identity, bridge } = await bridged();
  const waiting = bridge.link.waitFor(5_000);
  const ext = await client(identity);
  ext.send({ t: 'hello', token: identity.token, version: identity.version });
  expect(await waiting).toBe('connected');

  const opening = bridge.link.open('https://meet.google.com/abc-defg-hij', [{ fn: installVoice, arg: 1 }], true);
  const open = await ext.next();
  expect(open).toEqual({
    t: 'open',
    url: 'https://meet.google.com/abc-defg-hij',
    inject: [{ fn: 'installVoice', arg: 1 }],
    relay: true,
    id: open.id,
  });
  ext.send({ id: open.id, ok: true, value: 4 });
  const tab = await opening;

  const calling = tab.evaluate(meetDoor, 'join');
  const call = await ext.next();
  expect(call).toEqual({ t: 'call', tab: 4, fn: 'meetDoor', arg: 'join', id: call.id });
  ext.send({ id: call.id, ok: true, value: { inside: true } });
  expect(await calling).toEqual({ inside: true });

  const failing = tab.evaluate(meetDoor);
  const failed = await ext.next();
  ext.send({ id: failed.id, ok: false, error: 'not allowed' });
  await expect(failing).rejects.toThrow('not allowed');
  // Code that is not one of the extension's page calls never leaves Cardea.
  await expect(tab.evaluate(() => process.env)).rejects.toThrow(/not a Meet page call/);

  const frames: unknown[] = [];
  tab.onFrame((packet) => frames.push(packet));
  ext.send({ t: 'frame', tab: 4, packet: [1, 2] });
  ext.send({ t: 'frame', tab: 5, packet: [3] });
  for (let n = 0; n < 100 && frames.length === 0; n++) await new Promise((r) => setTimeout(r, 5));
  expect(frames).toEqual([[1, 2]]);

  const pending = tab.evaluate(meetDoor);
  await ext.next();
  ext.ws.close();
  await expect(pending).rejects.toThrow('Cardea extension disconnected');
  expect(tab.gone.aborted).toBe(true);
  expect(bridge.link.state()).toBe('missing');
  await expect(tab.evaluate(meetDoor)).rejects.toThrow('Meet window closed');
});

it('hears when the operator closes the meeting window', async () => {
  const { identity, bridge } = await bridged();
  const ext = await client(identity);
  ext.send({ t: 'hello', token: identity.token, version: identity.version });
  await bridge.link.waitFor(5_000);
  const opening = bridge.link.open('https://meet.google.com/abc-defg-hij', [], false);
  ext.send({ id: (await ext.next()).id, ok: true, value: 2 });
  const tab = await opening;
  ext.send({ t: 'gone', tab: 2 });
  for (let n = 0; n < 100 && !tab.gone.aborted; n++) await new Promise((r) => setTimeout(r, 5));
  expect(tab.gone.aborted).toBe(true);
});

it('shares one bridge per port and refuses the port to another receptionist', async () => {
  const identity = await identityOn();
  const first = await acquireBridge(identity);
  const second = await acquireBridge(identity);
  expect(second.link).toBe(first.link);
  await expect(acquireBridge({ ...identity, id: 'ponmlkjihgfedcbaponmlkjihgfedcba' })).rejects.toThrow(
    /used by another receptionist/,
  );
  await first.release();
  expect((await client(identity)).opened).toBe(true);
  await second.release();
  expect((await client(identity)).opened).toBe(false);
});

it('binds simultaneous default bridges on distinct free ports and publishes each to its own worker', async () => {
  const first = await acquireBridge(writeExtension(join(testHomeRoot(), 'first'), 0));
  try {
    const second = await acquireBridge(writeExtension(join(testHomeRoot(), 'second'), 0));
    try {
      expect(first.identity.port).not.toBe(second.identity.port);
      for (const { identity, link } of [first, second]) {
        expect(readFileSync(join(identity.folder, 'background.js'), 'utf8')).toContain(
          JSON.stringify({ port: identity.port, token: identity.token, version: identity.version }),
        );
        const ext = await client(identity, `chrome-extension://${identity.id}`);
        ext.send({ t: 'hello', token: identity.token, version: identity.version });
        expect(await link.waitFor(5000)).toBe('connected');
      }
    } finally {
      await second.release();
    }
  } finally {
    await first.release();
  }
});
