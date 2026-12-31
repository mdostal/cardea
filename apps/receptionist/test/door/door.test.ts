// The shared page itself (PANT-4909, D250 to D254): one code for all companies, what is checked of each kind of
// request, what the company is told of it, devices and their removal, and a company that is away.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { leaveDoor } from '../../src/control/ui/door-route.js';
import { createPairing } from '../../src/control/ui/pairing.js';
import { listUiSessions, revokeUiSession } from '../../src/home/token.js';
import {
  ask,
  company,
  door,
  doorStore,
  join2,
  readUntil,
  send,
  signIn,
  socket,
  type TestCompany,
  type TestDoor,
} from './support.js';

const DAY = 24 * 60 * 60 * 1000;
const STATUS = '/api/v1/status';

/** A door with one company, and a device signed in. */
async function single(clock?: () => number) {
  const one = await company('one', 'Marigold');
  const store = doorStore(clock);
  const { tag } = await join2(store, one);
  const gate = await door(store, clock === undefined ? {} : { clock });
  return { one, store, gate, tag, base: `/ui/c/${tag}`, ...(await signIn(gate)) };
}
const companiesOf = async (gate: TestDoor, token: string) =>
  (await ask(gate.url, '/door/v1/companies', { token })).json().companies;

describe('signing in', () => {
  it('one code gives one token for all companies', async () => {
    const [one, two] = [await company('one', 'Marigold'), await company('two', 'Juniper')];
    const store = doorStore();
    const tags = [(await join2(store, one)).tag, (await join2(store, two)).tag];
    const gate = await door(store);
    const code = createPairing(store.folder, { receptionists: [], name: null });
    const signedIn = await ask(gate.url, '/door/v1/session', {
      body: { code, device: 'Test phone', remember: true, installed: true },
    });
    expect(Object.keys(signedIn.json()).sort()).toEqual(['expires_at', 'id', 'token']);
    expect(signedIn.headers['set-cookie']).toBeUndefined();
    const { token, id } = signedIn.json();
    for (const tag of tags) expect((await ask(gate.url, `/ui/c/${tag}${STATUS}`, { token })).status).toBe(200);
    expect(await companiesOf(gate, token)).toEqual([
      { tag: tags[0], name: 'Example Marigold', state: 'up' },
      { tag: tags[1], name: 'Example Juniper', state: 'up' },
    ]);
    // In each company the device has the same digits.
    for (const { home } of [one, two])
      expect(listUiSessions(home)).toMatchObject([
        { id: id.replace('dev_', 'ui_'), device: 'Test phone', via: 'door' },
      ]);
    // The code works once.
    expect((await ask(gate.url, '/door/v1/session', { body: { code } })).status).toBe(401);
  });

  it('five wrong codes lock it for a minute, for the right code too', async () => {
    let now = Date.now();
    const store = doorStore(() => now);
    const gate = await door(store, { clock: () => now });
    const code = createPairing(store.folder, { receptionists: [], name: null });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++)
      statuses.push((await ask(gate.url, '/door/v1/session', { body: { code: 'ABCD-EFGH' } })).status);
    expect(statuses).toEqual([401, 401, 401, 401, 429]);
    expect((await ask(gate.url, '/door/v1/session', { body: { code } })).status).toBe(429);
    now += 61_000;
    expect((await ask(gate.url, '/door/v1/session', { body: { code } })).status).toBe(200);
  });

  it('lasts 30 days from the last use, a year at most, and 12 hours on a shared device', async () => {
    let now = Date.now();
    const store = doorStore(() => now);
    const gate = await door(store, { clock: () => now, watchMs: 3_600_000 });
    const kept = await signIn(gate);
    const lent = await signIn(gate, 'Borrowed', false);
    const status = async (token: string) => (await ask(gate.url, '/door/v1/companies', { token })).status;
    now += 13 * 60 * 60 * 1000;
    expect(await status(lent.token)).toBe(401);
    for (let day = 0; day < 336; day += 28) {
      now += 28 * DAY;
      expect(await status(kept.token), `day ${day}`).toBe(200);
    }
    now += 29.4 * DAY;
    expect(await status(kept.token)).toBe(401);
    const idle = await signIn(gate, 'Idle', true, new Date(now));
    now += 31 * DAY;
    expect(await status(idle.token)).toBe(401);
  });

  it('keeps no token, in private files, and logs neither code, token nor key', async () => {
    const { gate, store, base, token } = await single();
    await ask(gate.url, `${base}${STATUS}?slug=secret-word`, { token });
    const names = readdirSync(store.folder);
    expect(names.sort()).toEqual(['companies.json', 'devices.json']);
    const files = names.map((name) => {
      expect(statSync(join(store.folder, name)).mode & 0o777, name).toBe(0o600);
      return readFileSync(join(store.folder, name), 'utf8');
    });
    expect(statSync(store.folder).mode & 0o777).toBe(0o700);
    expect(files.join('')).not.toContain(token);
    const log = gate.log();
    for (const secret of [token, store.companies()[0]?.key as string, 'secret-word', 'Marigold'])
      expect(log).not.toContain(secret);
    expect(log).toContain(`"route":"${STATUS}"`);
  });
});

describe('what is checked of each request', () => {
  const FOREIGN = 'https://elsewhere.example';

  it('follows the table: Host, Origin, token, by kind', async () => {
    const { gate, base, token, store } = await single();
    const host = { host: 'elsewhere.example' };
    const cross = { 'sec-fetch-site': 'cross-site' };
    const own = `http://127.0.0.1:${new URL(gate.url).port}`;
    const post = { method: 'POST', token, body: {} };
    const rename = `${base}/api/v1/operations/receptionist.list`;
    const rows: [string, string, Parameters<typeof ask>[2], number][] = [
      // The page and its files: Host only.
      ['page', '/ui/', {}, 200],
      ['page, another Host', '/ui/', { headers: host }, 403],
      ['page, foreign Origin', '/ui/', { headers: { origin: FOREIGN } }, 200],
      ['page, cross-site', '/ui/', { headers: cross }, 403],
      ['page of a company', `${base}/calls`, {}, 200],
      ['manifest', '/ui/manifest.webmanifest', { headers: { origin: FOREIGN } }, 200],
      // The code: Host and Origin.
      ['code, no Origin', '/door/v1/session', { body: { code: 'x' }, headers: { origin: '' } }, 403],
      ['code, foreign Origin', '/door/v1/session', { body: { code: 'x' }, headers: { origin: FOREIGN } }, 403],
      ['code, another Host', '/door/v1/session', { body: { code: 'x' }, headers: host }, 403],
      ['code', '/door/v1/session', { body: { code: 'x' } }, 401],
      // Reading: Origin only when it is there, and the token.
      ['read', `${base}${STATUS}`, { token }, 200],
      ['read, own Origin', `${base}${STATUS}`, { token, headers: { origin: own } }, 200],
      ['read, foreign Origin', `${base}${STATUS}`, { token, headers: { origin: FOREIGN } }, 403],
      ['read, another Host', `${base}${STATUS}`, { token, headers: host }, 403],
      ['read, cross-site', `${base}${STATUS}`, { token, headers: cross }, 403],
      ['read, no token', `${base}${STATUS}`, {}, 401],
      ['read, wrong token', `${base}${STATUS}`, { token: 'x'.repeat(43) }, 401],
      ['read, token in the address', `${base}${STATUS}?token=${token}`, {}, 401],
      ['read, token in a cookie', `${base}${STATUS}`, { headers: { cookie: `token=${token}` } }, 401],
      ['companies, no token', '/door/v1/companies', {}, 401],
      // Changing: Origin and token.
      ['change', rename, post, 200],
      ['change, another port as Origin', rename, { ...post, headers: { origin: 'http://127.0.0.1:1' } }, 403],
      ['change, same site only', rename, { ...post, headers: { 'sec-fetch-site': 'same-site' } }, 403],
      ['change, cross-site', rename, { ...post, headers: cross }, 403],
      ['change, no token', rename, { method: 'POST', body: {} }, 401],
      ['remove a device, no token', '/door/v1/devices/remove', { body: { id: 'x' } }, 401],
      // Through Funnel, whatever else is right.
      ['from the internet', '/ui/', { headers: { 'tailscale-funnel-request': '?1' } }, 403],
      ['from the internet, read', `${base}${STATUS}`, { token, headers: { 'tailscale-funnel-request': '?1' } }, 403],
      // Nothing of a company at the root, and no worker.
      ['a company call at the root', STATUS, { token }, 404],
      ['unknown company', `/ui/c/aaaaaaaaaaaa${STATUS}`, { token }, 404],
      ['worker', '/ui/sw.js', {}, 404],
      ['health', '/health', {}, 200],
    ];
    for (const [what, path, how, status] of rows) expect((await ask(gate.url, path, how)).status, what).toBe(status);
    const signedOut = await ask(gate.url, `${base}${STATUS}`);
    expect(signedOut.json().error.code).toBe('door_signed_out');
    expect((await ask(gate.url, `/ui/c/aaaaaaaaaaaa${STATUS}`, { token })).json().error.code).toBe('company_unknown');
    // No Origin at all on a change.
    const bare = await fetch(`${gate.url}/door/v1/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"code":"x"}',
    });
    expect(bare.status).toBe(403);
    // The private address counts as its own once it is chosen.
    const name = ['desk', 'example', 'ts', 'net'].join('.');
    expect((await ask(gate.url, '/ui/', { headers: { host: name } })).status).toBe(403);
    store.setAddress({ url: `https://${name}:8443`, port: 8443 });
    expect((await ask(gate.url, '/ui/', { headers: { host: `${name}:8443` } })).status).toBe(200);
    const there = { host: `${name}:8443`, origin: `https://${name}:8443` };
    expect((await ask(gate.url, rename, { ...post, headers: there })).status).toBe(200);
  });

  it('serves the page from its own folder, marked, with the page rules', async () => {
    const { gate, base } = await single();
    for (const path of ['/ui/', `${base}/`, `${base}/calls`]) {
      const page = await ask(gate.url, path);
      expect(page.text).toContain('<head><meta name="cardea-door" content="1">');
      expect(page.headers['content-security-policy']).toContain("script-src 'self'");
      expect(page.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    }
    expect((await ask(gate.url, `${base}/assets/app.js`)).text).toBe('export {};');
  });

  it('a socket needs the Origin, then the token within its first message', async () => {
    const { gate, base, one } = await single();
    const talk = `${base}/api/v1/ui/voice`;
    for (const [path, headers, status] of [
      [talk, {}, 403],
      [talk, { origin: FOREIGN }, 403],
      [talk, { origin: gate.url, host: 'elsewhere.example' }, 403],
      [talk, { origin: gate.url, 'sec-fetch-site': 'cross-site' }, 403],
      [`${base}/api/v1/events/stream`, { origin: gate.url }, 404],
      ['/api/v1/ui/voice', { origin: gate.url }, 404],
      [`${base}/api/v1/ui/%76oice`, { origin: gate.url }, 404],
    ] as const)
      await expect(socket(gate.url, path, headers as Record<string, string>), path).rejects.toThrow(String(status));
    const before = one.seen.length;
    for (const first of [
      '{"t":"start","token":"wrong","receptionist":"studio"}',
      'not json',
      Buffer.alloc(8),
      'null',
    ]) {
      const asked = await socket(gate.url, talk);
      asked.ws.send(first);
      expect(await asked.closed).toBe(1008);
      expect(asked.notices).toEqual([{ t: 'refused' }]);
    }
    expect(one.seen.length).toBe(before);
  });

  it('a socket that says nothing is closed', async () => {
    const one = await company('one', 'Marigold');
    const store = doorStore();
    const { tag } = await join2(store, one);
    const gate = await door(store, { helloMs: 100 });
    expect(await (await socket(gate.url, `/ui/c/${tag}/api/v1/ui/voice`)).closed).toBe(1008);
  });
});

describe('what the company is told', () => {
  it('throws away what a proxy wrote and says itself that the call came through another program', async () => {
    const { gate, base, token, one } = await single();
    const forged = {
      'x-forwarded-for': '203.0.113.9',
      'x-forwarded-host': 'elsewhere.example',
      'x-forwarded-proto': 'http',
      'x-real-ip': '203.0.113.9',
      forwarded: 'for=203.0.113.9',
      'tailscale-user-login': 'someone',
      via: '1.1 elsewhere',
      cookie: 'a=b',
      'x-anything': 'else',
    };
    await ask(gate.url, `${base}${STATUS}?a=1`, { token, headers: { ...forged, 'last-event-id': '7' } });
    // The company asks itself something too while it answers.
    const seen = one.seen.findLast(({ url }) => url.startsWith(STATUS));
    const own = new URL(one.app.listeningOrigin);
    expect(seen?.url).toBe(`${STATUS}?a=1`);
    const { authorization, ...rest } = seen?.headers ?? {};
    expect(rest).toEqual({
      host: own.host,
      origin: own.origin,
      connection: 'close',
      'last-event-id': '7',
      'x-forwarded-for': '127.0.0.1',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': new URL(gate.url).host,
    });
    expect(authorization).toMatch(/^Bearer /);
    expect(authorization).not.toContain(token);

    const talk = await socket(gate.url, `${base}/api/v1/ui/voice`, { origin: gate.url, ...forged });
    talk.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
    await expect.poll(() => talk.notices.length).toBe(1);
    const headers = one.seen.findLast(({ url }) => url === '/api/v1/ui/voice')?.headers;
    expect(headers).toMatchObject({ host: own.host, origin: own.origin, 'x-forwarded-for': '127.0.0.1' });
    expect(headers?.cookie).toBeUndefined();
    expect(headers?.authorization).toBeUndefined();
  });

  it('a large body passes as it comes, up to what the company takes', async () => {
    const { gate, base, token } = await single();
    const at = `${base}/api/v1/operations/knowledge.list`;
    const big = await ask(gate.url, at, { token, raw: Buffer.from(JSON.stringify({ slug: 'x'.repeat(6_000_000) })) });
    // Not "does not answer": the company is there and refuses it. Its own answer is 400; if it hangs up before that is
    // read, the shared page says 413.
    expect([400, 413]).toContain(big.status);
    const less = await ask(gate.url, at, { token, raw: Buffer.from(JSON.stringify({ slug: 'x'.repeat(100_000) })) });
    expect([400, 413]).toContain(less.status);
    // One that ends in the middle breaks off and nothing else.
    expect((await ask(gate.url, `${base}${STATUS}`, { token })).status).toBe(200);
  });
});

describe('sessions in the companies', () => {
  it('many first calls at once open one session', async () => {
    const { gate, base, token, one } = await single();
    const answers = await Promise.all(Array.from({ length: 12 }, () => ask(gate.url, `${base}${STATUS}`, { token })));
    expect(answers.map(({ status }) => status)).toEqual(Array(12).fill(200));
    expect(one.seen.filter(({ url }) => url === '/api/v1/door/session')).toHaveLength(1);
  });

  it('a session that ended is opened again once, silently, for reading, changing and sockets', async () => {
    const { gate, base, token, one, store } = await single();
    const { dropDoorKey, storeDoorKey } = await import('../../src/home/door-sessions.js');
    const key = store.companies()[0]?.key as string;
    /** Ends every session and joins again with the same key, as a folder put back from a copy would have it. */
    const end = () => {
      dropDoorKey(one.home);
      storeDoorKey(one.home, key);
    };
    expect((await ask(gate.url, `${base}${STATUS}`, { token })).status).toBe(200);
    end();
    expect((await ask(gate.url, `${base}${STATUS}`, { token })).status).toBe(200);
    end();
    const list = await ask(gate.url, `${base}/api/v1/operations/receptionist.list`, { token, body: {} });
    expect(list.text).toContain('Marigold');
    end();
    const talk = await socket(gate.url, `${base}/api/v1/ui/voice`);
    talk.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
    await expect.poll(() => talk.notices).toEqual([{ t: 'session', id: 'talk-Marigold' }]);
  });

  it('a session that ends within a week is renewed by any use, in every company', async () => {
    let now = Date.now();
    const [one, two] = [await company('one', 'Marigold'), await company('two', 'Juniper')];
    const store = doorStore(() => now);
    const tags = [(await join2(store, one)).tag, (await join2(store, two)).tag];
    const gate = await door(store, { clock: () => now });
    const { token } = await signIn(gate);
    for (const tag of tags) await ask(gate.url, `/ui/c/${tag}${STATUS}`, { token });
    const opened = (of: TestCompany) => of.seen.filter(({ url }) => url === '/api/v1/door/session').length;
    now += 20 * DAY;
    await ask(gate.url, `/ui/c/${tags[0]}${STATUS}`, { token });
    expect([opened(one), opened(two)]).toEqual([1, 1]);
    now += 4 * DAY;
    await ask(gate.url, `/ui/c/${tags[0]}${STATUS}`, { token });
    await expect.poll(() => [opened(one), opened(two)]).toEqual([2, 2]);
  });

  it('a device removed on the company page stays out of that company only', async () => {
    const [one, two] = [await company('one', 'Marigold'), await company('two', 'Juniper')];
    const store = doorStore();
    const tags = [(await join2(store, one)).tag, (await join2(store, two)).tag];
    const gate = await door(store);
    const { token, id } = await signIn(gate);
    const at = (n: number) => ask(gate.url, `/ui/c/${tags[n]}${STATUS}`, { token });
    expect((await at(0)).status).toBe(200);
    revokeUiSession(one.home, id.replace('dev_', 'ui_'));
    const out = await at(0);
    expect(out.status).toBe(403);
    expect(out.json().error.code).toBe('company_removed_device');
    expect((await at(1)).status).toBe(200);
    // Signed in anew, it is another device.
    const again = await signIn(gate);
    expect((await ask(gate.url, `/ui/c/${tags[0]}${STATUS}`, { token: again.token })).status).toBe(200);
  });
});

describe('devices', () => {
  it('lists, names and removes them; a removed one is out at once, everywhere, with all it has open', async () => {
    const { gate, base, token, id, one } = await single();
    const mine = await signIn(gate, 'Desk');
    const list = async () => (await ask(gate.url, '/door/v1/devices', { token: mine.token })).json().devices;
    expect(await list()).toMatchObject([
      { id, label: 'Test phone', this_one: false, owed: [] },
      { id: mine.id, label: 'Desk', this_one: true, owed: [] },
    ]);
    const post = (path: string, body: unknown) =>
      ask(gate.url, `/door/v1/devices/${path}`, { token: mine.token, body });
    expect((await post('rename', { id, label: 'Old phone' })).json()).toEqual({ ok: true });
    expect((await list())[0].label).toBe('Old phone');
    expect((await post('rename', { id: 'dev_0000000000000000', label: 'x' })).status).toBe(400);

    const stream = await send(gate.url, `${base}/api/v1/events/stream?slug=studio`, { token });
    const talk = await socket(gate.url, `${base}/api/v1/ui/voice`);
    talk.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
    await expect.poll(() => talk.notices.length).toBe(1);
    expect((await post('remove', { id })).json()).toEqual({ ok: true, owed: [] });
    await expect(readUntil(stream, () => false)).rejects.toThrow('aborted');
    expect(await talk.closed).toBe(1006);
    expect((await ask(gate.url, `${base}${STATUS}`, { token })).json().error.code).toBe('door_signed_out');
    expect(listUiSessions(one.home).some(({ id: session }) => session === id.replace('dev_', 'ui_'))).toBe(false);
    expect((await list()).map(({ id: left }: { id: string }) => left)).toEqual([mine.id]);
  });

  it('a removal a company did not hear is kept, also over a restart, and told when it is back', async () => {
    const { gate, base, token, id, one, store } = await single();
    await ask(gate.url, `${base}${STATUS}`, { token });
    const mine = await signIn(gate, 'Desk');
    await one.stop();
    const gone = await ask(gate.url, '/door/v1/devices/remove', { token: mine.token, body: { id } });
    expect(gone.json()).toEqual({ ok: true, owed: ['Example Marigold'] });
    const listed = (await ask(gate.url, '/door/v1/devices', { token: mine.token })).json().devices;
    expect(listed).toContainEqual(expect.objectContaining({ id, label: 'Test phone', owed: ['Example Marigold'] }));
    expect(listUiSessions(one.home)).toHaveLength(1);
    await gate.app.close();
    await door(doorStore());
    await one.start();
    await expect.poll(() => listUiSessions(one.home)).toEqual([]);
    await expect.poll(() => store.owed()).toEqual([]);
  });

  it('what a command takes away ends in the running page too', async () => {
    const { gate, base, token, id, store, one, tag } = await single();
    const open = () => send(gate.url, `${base}/api/v1/events/stream?slug=studio`, { token });
    const first = await open();
    // Another process: a store of its own on the same files.
    doorStore().removeDevice(id);
    await expect(readUntil(first, () => false)).rejects.toThrow('aborted');
    const again = await signIn(gate);
    const second = await send(gate.url, `${base}/api/v1/events/stream?slug=studio`, { token: again.token });
    await leaveDoor(one.home);
    doorStore().dropCompany(tag);
    await expect(readUntil(second, () => false)).rejects.toThrow('aborted');
    expect((await ask(gate.url, `${base}${STATUS}`, { token: again.token })).json().error.code).toBe('company_unknown');
    expect(listUiSessions(one.home)).toEqual([]);
    expect(store.owed()).toEqual([]);
  });

  it('has at most 32 streams and sockets open', async () => {
    const { gate, base, token } = await single();
    const live = `${base}/api/live/talk%3A0001/voice`;
    const open = await Promise.all(Array.from({ length: 32 }, () => send(gate.url, live, { token })));
    expect(open.every(({ statusCode }) => statusCode === 200)).toBe(true);
    expect((await ask(gate.url, live, { token })).status).toBe(429);
    const talk = await socket(gate.url, `${base}/api/v1/ui/voice`);
    talk.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
    expect(await talk.closed).toBe(1008);
    expect(talk.notices).toEqual([{ t: 'busy' }]);
    // A place that is given back is free again; another device has its own.
    const other = await signIn(gate, 'Desk');
    const theirs = await send(gate.url, live, { token: other.token });
    expect(theirs.statusCode).toBe(200);
    theirs.destroy();
    open[0]?.destroy();
    await expect
      .poll(async () => {
        const next = await send(gate.url, live, { token });
        next.destroy();
        return next.statusCode;
      })
      .toBe(200);
    for (const one of open) one.destroy();
  });
});

describe('a company that is away', () => {
  it('has an answer of its own while the others go on, and comes back by itself', async () => {
    let now = Date.now();
    const [one, two] = [await company('one', 'Marigold'), await company('two', 'Juniper')];
    const store = doorStore(() => now);
    const tags = [(await join2(store, one)).tag, (await join2(store, two)).tag];
    const gate = await door(store, { clock: () => now });
    const { token } = await signIn(gate);
    const states = async () => (await companiesOf(gate, token)).map(({ state }: { state: string }) => state);
    expect(await states()).toEqual(['up', 'up']);
    await one.stop();
    now += 2000;
    expect(await states()).toEqual(['starting', 'up']);
    now += 61_000;
    expect(await states()).toEqual(['down', 'up']);
    for (const path of [STATUS, '/health', '/api/v1/events/stream?slug=studio']) {
      const answer = await ask(gate.url, `/ui/c/${tags[0]}${path}`, { token });
      expect(answer.status, path).toBe(503);
      expect(answer.json().error.code, path).toBe('company_down');
    }
    const talk = await socket(gate.url, `/ui/c/${tags[0]}/api/v1/ui/voice`);
    talk.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
    expect(await talk.closed).toBe(1011);
    expect((await ask(gate.url, `/ui/c/${tags[1]}${STATUS}`, { token })).status).toBe(200);
    // It comes back at another port and nothing has to be told.
    await one.start();
    now += 2000;
    expect((await ask(gate.url, `/ui/c/${tags[0]}${STATUS}`, { token })).status).toBe(200);
    expect(await states()).toEqual(['up', 'up']);
  });
});
