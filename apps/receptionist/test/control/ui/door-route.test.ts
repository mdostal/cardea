// PANT-4908 (D250, D251): an install lets the shared page for several companies open a browser session for a device.
// The key opens, renews and ends it and nothing else; such a session is never this computer, whatever its headers
// say; a device a person removed stays out; Google's consent is refused before the button; the record names whom.
import { randomBytes } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { cliServices } from '../../../src/cli/services.js';
import { createTerminalApprovals } from '../../../src/control/approvals/terminal.js';
import { joinDoor, leaveDoor } from '../../../src/control/ui/door-route.js';
import { createReceptionist } from '../../../src/core/init.js';
import { DOOR_KEY_FILE } from '../../../src/home/door-key.js';
import type { HomePath } from '../../../src/home/resolve.js';
import { listUiSessions, UI_SESSIONS_FILE } from '../../../src/home/token.js';
import { operations } from '../../../src/operations/index.js';
import type { Slug } from '../../../src/store/slug.js';
import { openStore } from '../../../src/store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID } from '../../../src/store/system-store.js';
import { captureLogger } from '../../http/support.js';
import { HOST, initialised, operatorTokenOf, SAME_ORIGIN, signIn, uiServer } from './support.js';

const DEVICE = 'dev_0123456789abcdef';
const SESSION_ID = 'ui_0123456789abcdef';
const newKey = () => randomBytes(32).toString('base64url');

const call = (app: FastifyInstance, method: 'GET' | 'POST', url: string, authorization?: string, body?: object) =>
  app.inject({
    method,
    url,
    headers: {
      host: HOST,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(authorization === undefined ? {} : { authorization }),
    },
    ...(body === undefined ? {} : { payload: body }),
  });

const open = (app: FastifyInstance, key: string, device = DEVICE, label = 'Sam phone') =>
  call(app, 'POST', '/api/v1/door/session', `Door ${key}`, { device, label });

/** What a signed-in page sends. */
const asPage = (app: FastifyInstance, token: string, url: string, body: object, headers: object = {}) =>
  app.inject({
    method: 'POST',
    url,
    headers: { ...SAME_ORIGIN, authorization: `Bearer ${token}`, ...headers },
    payload: body,
  });

const works = async (app: FastifyInstance, token: string) =>
  (await call(app, 'GET', '/api/v1/status', `Bearer ${token}`)).statusCode === 200;

async function rows(home: HomePath) {
  const store = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  try {
    return await store.all<Record<string, unknown>>('select * from system_audit order by at, rowid', []);
  } finally {
    await store.close();
  }
}

async function joined() {
  const home = await initialised();
  const key = newKey();
  await joinDoor(home, key);
  const { log, lines } = captureLogger();
  return { home, key, app: uiServer(home, { log }), lines };
}

describe('the key of the shared page', () => {
  it('opens a whole-install session under the number of the device, and renews it', async () => {
    const { home, key, app } = await joined();
    const first = await open(app, key);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    const { token, id, expires_at } = first.json();
    expect(id).toBe(SESSION_ID);
    expect(Date.parse(expires_at) - Date.now()).toBeGreaterThan(29 * 24 * 3600_000);
    expect(await works(app, token)).toBe(true);
    expect(listUiSessions(home)).toMatchObject([
      { id, device: 'Sam phone', via: 'door', scopes: ['read', 'read_sensitive', 'write'] },
    ]);
    expect([...(listUiSessions(home)[0]?.receptionists ?? [])].sort()).toEqual(['annex', 'studio']);

    const again = (await open(app, key, DEVICE, 'Sam new phone')).json();
    expect(again.id).toBe(id);
    expect(again.token).not.toBe(token);
    expect(await works(app, token)).toBe(false);
    expect(await works(app, again.token)).toBe(true);
    expect(listUiSessions(home).map(({ device }) => device)).toEqual(['Sam new phone']);

    // The door's file keeps a digest, privately.
    expect(statSync(join(home, DOOR_KEY_FILE)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(home, DOOR_KEY_FILE), 'utf8')).not.toContain(key);
  });

  it('is 401 when wrong, with a limit of its own that never stops the right one', async () => {
    const { key, app } = await joined();
    const { token } = (await open(app, key)).json();
    for (const wrong of [undefined, `Door ${newKey()}`, `Bearer ${key}`, `Door ${token}`, 'Door ', `door ${key}`]) {
      const body = { device: DEVICE, label: 'x' };
      expect((await call(app, 'POST', '/api/v1/door/session', wrong, body)).statusCode, wrong).toBe(401);
    }
    let last = 0;
    for (let i = 0; i < 20; i++) last = (await open(app, newKey())).statusCode;
    expect(last).toBe(429);
    expect((await open(app, key)).statusCode).toBe(200);
    // The key is no token anywhere else.
    expect((await call(app, 'GET', '/api/v1/status', `Bearer ${key}`)).statusCode).toBe(401);
    expect((await call(app, 'GET', '/api/v1/status', `Door ${key}`)).statusCode).toBe(401);
  });

  it('takes a device and a label and nothing else, and never another browser of this install', async () => {
    const { home, key, app } = await joined();
    const post = (body: object) => call(app, 'POST', '/api/v1/door/session', `Door ${key}`, body);
    for (const body of [
      {},
      { device: DEVICE },
      { device: SESSION_ID, label: 'x' },
      { device: DEVICE, label: '' },
      { device: DEVICE, label: 'x', scopes: ['admin'] },
    ])
      expect((await post(body)).statusCode, JSON.stringify(body)).toBe(400);
    const own = await signIn(app, home);
    expect((await open(app, key, own.id.replace('ui_', 'dev_'))).statusCode).toBe(403);
    expect(await works(app, own.token)).toBe(true);
  });

  it('says the name of the company and the version', async () => {
    const { key, app } = await joined();
    const hello = await call(app, 'GET', '/api/v1/door/hello', `Door ${key}`);
    expect(hello.json()).toEqual({ name: expect.stringMatching(/^Example /), version: expect.stringMatching(/^\d/) });
  });

  it('ends a session, also one that is not there', async () => {
    const { key, app } = await joined();
    const { token } = (await open(app, key)).json();
    const end = () => call(app, 'POST', '/api/v1/door/session/end', `Door ${key}`, { device: DEVICE });
    expect((await end()).json()).toEqual({ ok: true });
    expect(await works(app, token)).toBe(false);
    expect((await end()).json()).toEqual({ ok: true });
    // Ended by the shared page is not removed here: it may open one again.
    expect((await open(app, key)).statusCode).toBe(200);
  });

  it('keeps reaching the whole install when a receptionist is made', async () => {
    const { home, key, app } = await joined();
    await open(app, key);
    await createReceptionist(home, { slug: 'third' as Slug, brand: 'Example Third', blurb: 'Third' });
    expect(listUiSessions(home)[0]?.receptionists).toContain('third');
  });
});

describe('a session of the shared page', () => {
  it('is never this computer, with or without a forwarding header', async () => {
    const { home, key } = await joined();
    const app = uiServer(home, {
      installs: {
        list: { read: () => [], remember: () => {}, forget: () => false },
        add: () => Promise.reject(new Error('not here')),
      },
    });
    const { token } = (await open(app, key)).json();
    const own = (await signIn(app, home)).token;
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    const url = `http://127.0.0.1:${address.port}`;
    const ask = async (bearer: string, route: string, headers: Record<string, string> = {}, body: object = {}) =>
      (
        await fetch(`${url}/api/v1/ui/${route}`, {
          method: 'POST',
          headers: { origin: url, 'content-type': 'application/json', authorization: `Bearer ${bearer}`, ...headers },
          body: JSON.stringify(body),
        })
      ).json();
    // The same real connection counts as this computer for a browser of its own.
    expect(await ask(own, 'here')).toEqual({ state: 'complete' });
    expect(await ask(own, 'installs')).toMatchObject({ shown: true });
    for (const headers of [{}, { 'x-forwarded-for': '203.0.113.7' }] as Record<string, string>[]) {
      expect(await ask(token, 'here', headers)).toEqual({ state: 'elsewhere' });
      expect(await ask(token, 'device', headers)).toEqual({ state: 'elsewhere' });
      expect(await ask(token, 'installs', headers)).toEqual({ shown: false });
      expect(await ask(token, 'installs', headers, { add: 'Example Other' })).toEqual({ shown: false });
      const panel = (await ask(token, 'panel', headers, { code: 'ABCD-EFGH', receptionist: 'studio' })) as {
        error: { code: string };
      };
      expect(panel.error.code).toBe('not_through_door');
    }
  });

  it('is not admin', async () => {
    const { key, app } = await joined();
    const { token } = (await open(app, key)).json();
    expect((await asPage(app, token, '/api/v1/operations/token.rotate', {})).statusCode).not.toBe(200);
  });

  it("stays out once removed on the company's own Devices page", async () => {
    const { home, key, app } = await joined();
    const { token } = (await open(app, key)).json();
    const own = await signIn(app, home);
    const revoke = (body: object) => asPage(app, own.token, '/api/v1/operations/ui.sessions.revoke', body);
    const asked = await revoke({ id: SESSION_ID });
    expect(asked.statusCode).toBe(409);
    const { revokeSentence } = await import('../../../src/operations/ops/ui.js');
    expect((await revoke({ id: SESSION_ID, confirm: revokeSentence(SESSION_ID) })).statusCode).toBe(200);
    expect(await works(app, token)).toBe(false);
    const refused = await open(app, key);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.code).toBe('device_removed');
    // Signed in anew it has another number; joining again does not let the removed one in.
    expect((await open(app, key, 'dev_fedcba9876543210')).statusCode).toBe(200);
    await leaveDoor(home);
    const next = newKey();
    await joinDoor(home, next);
    expect((await open(app, next)).json().error.code).toBe('device_removed');
  });
});

describe("Google's consent through the shared page", () => {
  it('is told before the button and refused', async () => {
    const { home, key, app } = await joined();
    const { token } = (await open(app, key)).json();
    const port = createTerminalApprovals({ home, ops: operations, services: cliServices() });
    const mail = await port.request({
      operation: 'channels.connect',
      input: {
        slug: 'studio',
        adapter: 'channel.gmail',
        settings: { operator: 'Sam Operator', organisation: 'Example Studio' },
      },
      summary: 'Connect Gmail to studio.',
      surface: 'mcp',
    });
    const calendar = await port.request({
      operation: 'settings.wizard',
      input: { slug: 'studio', capability: 'calendar', adapter: 'calendar.google' },
      summary: 'Read a Google calendar.',
      surface: 'mcp',
    });
    for (const { id } of [mail, calendar]) {
      const shown = (await asPage(app, token, '/api/v1/ui/approval', { id, decision: 'show' })).json();
      expect(shown).toMatchObject({ keys: [], google_consent: { not_here: true, ready: false, redirect_uri: null } });
      expect(shown.google_consent.register).toContain("on this company's own page");
      for (const more of [{}, { registered: true }]) {
        const refused = await asPage(app, token, '/api/v1/ui/approval', { id, decision: 'approve', ...more });
        expect(refused.statusCode).toBe(403);
        expect(refused.json().error).toMatchObject({
          code: 'not_through_door',
          message: shown.google_consent.register,
        });
      }
    }
    expect((await port.list()).map(({ id }) => id)).toEqual(expect.arrayContaining([mail.id, calendar.id]));
    // A browser of its own sees and does what it did before.
    const own = await signIn(app, home);
    const shown = await asPage(app, own.token, '/api/v1/ui/approval', { id: mail.id, decision: 'show' });
    expect(shown.json().google_consent).toMatchObject({ ready: true });
    expect(shown.json().google_consent).not.toHaveProperty('not_here');
  });

  it('is refused on the Google page too', async () => {
    const { key, app } = await joined();
    const { token } = (await open(app, key)).json();
    const google = (body: object) => asPage(app, token, '/api/v1/ui/google', body);
    // Even before any Google client is saved, read-only status succeeds and every consent-starting action is refused.
    const initial = await google({});
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toMatchObject({ ready: false, register: expect.stringContaining('own page') });
    for (const body of [{ connect: ['studio'] }, { transcripts: ['studio'] }, { transcripts_auto: true }]) {
      const refused = await google(body);
      expect(refused.statusCode, JSON.stringify(body)).toBe(403);
      expect(refused.json().error.code).toBe('not_through_door');
    }
    const client = {
      client_id: '1234-example.apps.googleusercontent.com',
      client_secret: 'google-test-secret-EXAMPLE000000000000',
    };
    const view = await google(client);
    expect(view.json()).toMatchObject({ ready: false, register: expect.stringContaining('own page') });
    for (const body of [
      { connect: ['studio'], registered: true },
      { transcripts: ['studio'], registered: true },
      { transcripts_auto: true, registered: true },
    ]) {
      const refused = await google(body);
      expect(refused.statusCode, refused.body).toBe(403);
      expect(refused.json().error.code).toBe('not_through_door');
    }
  });
});

describe('refused machine operations through the shared page', () => {
  it('refuses show, approve, approve_all (even mixed with allowed ops) and ask_again for refused machine operations', async () => {
    const { home, key, app } = await joined();
    const { token } = (await open(app, key)).json();
    const now = Date.now();
    const port = createTerminalApprovals({ home, ops: operations, services: cliServices(), now: () => now });
    const address = await port.request({
      operation: 'operator_address.set',
      input: { provider: 'tailscale' },
      summary: 'Set operator address.',
      surface: 'mcp',
      requester: 'setup-helper',
    });
    const update = await port.request({
      operation: 'update.apply',
      input: {},
      summary: 'Install the newest Cardea release.',
      surface: 'mcp',
      requester: 'setup-helper',
    });
    const allowed = await port.request({
      operation: 'knowledge.add',
      input: { slug: 'studio', kind: 'info', title: 'Hours', body: 'Open nine to five.' },
      summary: 'Add hours note.',
      surface: 'mcp',
      requester: 'setup-helper',
    });
    const usual = "Open this company's own page on the computer Cardea runs on for this.";

    const shown = (await asPage(app, token, '/api/v1/ui/approval', { id: address.id, decision: 'show' })).json();
    expect(shown).toMatchObject({ keys: [], terminal_only: false, not_here: usual });

    for (const pending of [address, update]) {
      const refused = await asPage(app, token, '/api/v1/ui/approval', { id: pending.id, decision: 'approve' });
      expect(refused.statusCode, pending.operation).toBe(403);
      expect(refused.json().error).toMatchObject({ code: 'not_through_door', message: usual });
    }

    // Batch approval mixing an allowed operation and a refused machine operation must refuse the whole batch.
    const mixedBatch = await asPage(app, token, '/api/v1/ui/approval', {
      ids: [allowed.id, address.id],
      decision: 'approve_all',
    });
    expect(mixedBatch.statusCode).toBe(403);
    expect(mixedBatch.json().error).toMatchObject({ code: 'not_through_door', message: usual });

    expect((await port.list()).map(({ id }) => id)).toEqual(
      expect.arrayContaining([address.id, update.id, allowed.id]),
    );

    // Timed-out refused machine op cannot be re-asked through the door either.
    const expiredPort = createTerminalApprovals({
      home,
      ops: operations,
      services: cliServices(),
      now: () => now - 25 * 60 * 60 * 1000,
    });
    const oldAddress = await expiredPort.request({
      operation: 'operator_address.set',
      input: { provider: 'none' },
      summary: 'Old operator address change.',
      surface: 'mcp',
      requester: 'setup-helper',
    });
    // Listing sweeps expired pending approvals into Ran out so ask_again finds it.
    await port.list();
    const askAgain = await asPage(app, token, '/api/v1/ui/approval', {
      id: oldAddress.id,
      decision: 'ask_again',
    });
    expect(askAgain.statusCode).toBe(403);
    expect(askAgain.json().error).toMatchObject({ code: 'not_through_door', message: usual });

    // A direct browser on the company's own page still sees no not_here restriction.
    const own = await signIn(app, home);
    const direct = (await asPage(app, own.token, '/api/v1/ui/approval', { id: address.id, decision: 'show' })).json();
    expect(direct).not.toHaveProperty('not_here');
    expect(direct.terminal_only).toBe(false);
  });
});

describe('the record', () => {
  it('names the device for each step and never holds a key or a token', async () => {
    const { home, key, app, lines } = await joined();
    const { token } = (await open(app, key)).json();
    const own = await signIn(app, home);
    const { revokeSentence } = await import('../../../src/operations/ops/ui.js');
    await asPage(app, own.token, '/api/v1/operations/ui.sessions.revoke', {
      id: SESSION_ID,
      confirm: revokeSentence(SESSION_ID),
    });
    const second = (await open(app, key, 'dev_fedcba9876543210', 'Office laptop')).json();
    expect(await works(app, second.token)).toBe(true);
    expect(await leaveDoor(home)).toBe(true);
    expect(await works(app, second.token)).toBe(false);
    expect(await works(app, own.token)).toBe(true);
    expect(await leaveDoor(home)).toBe(false);

    const all = await rows(home);
    const door = all.filter(({ operation }) => String(operation).startsWith('door.'));
    expect(door.map(({ operation, token_id, client }) => [operation, token_id, client])).toEqual([
      ['door.join', null, null],
      ['door.session.open', SESSION_ID, 'Sam phone'],
      ['door.session.remove', SESSION_ID, 'Sam phone'],
      ['door.session.open', 'ui_fedcba9876543210', 'Office laptop'],
      ['door.session.end', 'ui_fedcba9876543210', 'Office laptop'],
      ['door.leave', null, null],
    ]);
    const kept = `${JSON.stringify(all)}${lines.join('')}${readFileSync(join(home, UI_SESSIONS_FILE), 'utf8')}`;
    for (const secret of [key, token, second.token]) expect(kept).not.toContain(secret);
  });

  it('ends every session at once when only the file of the key goes', async () => {
    const { home, key, app } = await joined();
    const { token } = (await open(app, key)).json();
    const { rmSync } = await import('node:fs');
    rmSync(join(home, DOOR_KEY_FILE));
    expect(await works(app, token)).toBe(false);
    expect(listUiSessions(home)).toEqual([]);
  });
});

it('an install that never joined answers 404 and keeps nothing', async () => {
  const home = await initialised();
  const app = uiServer(home);
  const key = newKey();
  expect((await open(app, key)).statusCode).toBe(404);
  const end = await call(app, 'POST', '/api/v1/door/session/end', `Door ${key}`, { device: DEVICE });
  expect(end.statusCode).toBe(404);
  const hello = await call(app, 'GET', '/api/v1/door/hello', `Door ${key}`);
  expect([hello.statusCode, hello.json()]).toEqual([404, { error: 'not_found' }]);
  expect(() => statSync(join(home, DOOR_KEY_FILE))).toThrow();
  expect((await call(app, 'GET', '/api/v1/status', `Bearer ${operatorTokenOf(home)}`)).statusCode).toBe(200);
});
