// PANT-4315 (D197): the page for Google Meet's side panel is the one page another site may frame, and its pass opens
// the panel's few routes and nothing else. The bad cases come first: another origin, a wrong, spent, withdrawn or
// expired pass, another receptionist, approvals, settings, and the pass on any other route.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { expect, it } from 'vitest';
import { createPanelAsks, MOST_AT_ONCE } from '../../../src/control/ui/panel-asks.js';
import { FRAME_HEADERS, PANEL_PAGE, PANEL_ROUTES } from '../../../src/control/ui/panel-route.js';
import type { HomePath } from '../../../src/home/resolve.js';
import { openOperatorRoutes, operatorRoutes } from '../../../src/http/operator.js';
import {
  createPass,
  listPasses,
  PANEL_FILE,
  PASS_MS,
  setProjectNumber,
  withdrawPass,
} from '../../../src/panel/passes.js';
import type { Slug } from '../../../src/store/slug.js';
import { openStore } from '../../../src/store/sqlite.js';
import { INSTANCE_DB, openSystemStore, REGISTRY_APPLICATION_ID } from '../../../src/store/system-store.js';
import { cardea } from '../../cli/helpers.js';
import { captureLogger } from '../../http/support.js';
import { exchange, HOST, initialised, operatorTokenOf, pair, SAME_ORIGIN, signIn, uiServer } from './support.js';

const MEETING = 'abc-defg-hij';
const OTHER = 'https://elsewhere.example.com';
const APPROVE = '/api/v1/ui/panel';

/** What Chrome sends when Google Meet's page loads the panel in its frame. */
const IN_A_FRAME = {
  host: HOST,
  'sec-fetch-site': 'cross-site',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-dest': 'iframe',
};

function dist(): string {
  const root = mkdtempSync(join(tmpdir(), 'panel-dist-'));
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>Cardea</title>\n');
  writeFileSync(
    join(root, 'panel.html'),
    '<!doctype html><html lang="en"><head><script type="module" src="./assets/panel.js"></script></head><body></body></html>\n',
  );
  writeFileSync(join(root, 'assets', 'panel.js'), 'export {};\n');
  return root;
}

const post = (server: FastifyInstance, url: string, body: unknown, headers: Record<string, string> = {}) =>
  server.inject({ method: 'POST', url, headers: { ...SAME_ORIGIN, ...headers }, payload: JSON.stringify(body) });
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const passFor = (home: HomePath, receptionist = 'studio', at?: Date) =>
  createPass(home, { receptionist, device: 'Chrome on Linux', approvedBy: 'sess-1' }, at);

it('only the panel may be framed, by Google Meet only; every other route refuses', async () => {
  const home = await initialised();
  setProjectNumber(home, '123456789012');
  const server = uiServer(home, { dist: dist() });
  await server.ready();
  const page = await server.inject({ method: 'GET', url: `${PANEL_PAGE}?meet_sdk=x`, headers: IN_A_FRAME });
  expect(page.statusCode).toBe(200);
  const csp = String(page.headers['content-security-policy']);
  expect(csp).toContain('frame-ancestors https://meet.google.com;');
  expect(csp).toContain("default-src 'none'");
  // The page may ask the panel's own routes and no other: not even the sign-in of this computer.
  expect(csp).toContain(`connect-src http://${HOST}/api/v1/panel/;`);
  expect(csp).not.toMatch(/unsafe|\*/);
  expect(page.headers).toMatchObject({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  expect(page.body).toContain('data-project="123456789012"');
  expect(page.body).toContain('src="/ui/assets/panel.js"');

  const routes = operatorRoutes(server);
  expect(routes.length).toBeGreaterThan(100);
  for (const { method, url } of routes) {
    if (url === PANEL_PAGE) continue;
    const at = url.replace('*', 'panel.html');
    const verb = method as 'GET' | 'POST';
    const framed = await server.inject({ method: verb, url: at, headers: IN_A_FRAME });
    expect(framed.statusCode, `${method} ${url}`).toBe(403);
    // A browser that sends no Sec-Fetch headers is told by the page itself.
    const plain = await server.inject({ method: verb, url: at, headers: { host: HOST } });
    if (String(plain.headers['content-type']).startsWith('text/html'))
      expect(plain.headers['content-security-policy'], url).toContain("frame-ancestors 'none'");
    expect(String(plain.headers['content-security-policy'] ?? ''), url).not.toContain('meet.google.com');
  }
  // Framed, yes; asked by a script or a form of another page, no.
  for (const change of [{ 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }, { origin: OTHER }])
    expect(
      (await server.inject({ method: 'GET', url: PANEL_PAGE, headers: { ...IN_A_FRAME, ...change } })).statusCode,
    ).toBe(403);
  expect(FRAME_HEADERS['referrer-policy']).toBe('no-referrer');
});

it('without a pass it shows a code; a signed-in person approves it, once, for one receptionist', async () => {
  const home = await initialised();
  const { log, lines } = captureLogger();
  const server = uiServer(home, { log });
  const { code: some } = await pair(home, '--receptionist', 'annex');
  const annexOnly = (await exchange(server, { code: some })).json().token as string;
  const { token } = await signIn(server, home);

  const asked = await post(server, '/api/v1/panel/code', {}, { 'user-agent': 'Mozilla/5.0 (X11; Linux) Chrome/142' });
  expect(asked.statusCode).toBe(200);
  const { code, secret } = asked.json() as { code: string; secret: string };
  expect(Object.keys(asked.json()).sort()).toEqual(['code', 'minutes', 'secret']);
  const collect = (given = secret) => post(server, '/api/v1/panel/pass', { secret: given });
  expect((await collect()).json()).toEqual({ state: 'waiting' });
  // The code on the screen collects nothing.
  expect((await collect(code)).statusCode).toBe(401);

  // Nobody but a signed-in browser, from Cardea's own page, for a receptionist it reaches.
  const yes = { code, receptionist: 'studio' };
  expect((await post(server, APPROVE, yes)).statusCode).toBe(401);
  expect((await post(server, APPROVE, yes, bearer(operatorTokenOf(home)))).statusCode).toBe(403);
  expect((await post(server, APPROVE, yes, bearer(annexOnly))).statusCode).toBe(403);
  expect((await post(server, APPROVE, yes, { ...bearer(token), origin: OTHER })).statusCode).toBe(403);
  expect((await post(server, APPROVE, { ...yes, code: 'AAAA-AAAA' }, bearer(token))).statusCode).toBe(400);
  expect((await collect()).json()).toEqual({ state: 'waiting' });

  const approved = await post(server, APPROVE, { ...yes, code: code.toLowerCase() }, bearer(token));
  expect(approved.json()).toEqual({ approved: true });
  expect((await post(server, APPROVE, yes, bearer(token))).statusCode).toBe(400);

  const given = (await collect()).json() as { state: string; pass: string };
  expect(given.state).toBe('ready');
  // Replayed: the pass is handed out once.
  expect((await collect()).statusCode).toBe(401);
  expect(listPasses(home, 'studio')).toMatchObject([{ receptionist: 'studio', device: 'Chrome on Linux' }]);
  expect(listPasses(home, 'annex')).toEqual([]);

  const stored = readFileSync(join(home, PANEL_FILE), 'utf8');
  for (const hidden of [given.pass, secret, code]) {
    expect(stored).not.toContain(hidden);
    expect(lines.join('')).not.toContain(hidden);
  }
  const seen = await post(server, '/api/v1/panel/meeting', { code: MEETING }, bearer(given.pass));
  expect(seen.json().data).toMatchObject({ state: 'not_here', lines: [] });
});

it('the row of the approval names the receptionist and the pass, and signing that browser out takes the pass away', async () => {
  const home = await initialised();
  const server = uiServer(home);
  const { token, id } = await signIn(server, home);
  const open = async () => {
    const { code, secret } = (await post(server, '/api/v1/panel/code', {})).json() as { code: string; secret: string };
    expect((await post(server, APPROVE, { code, receptionist: 'studio' }, bearer(token))).statusCode).toBe(200);
    return () => post(server, '/api/v1/panel/pass', { secret });
  };
  const { pass } = (await (await open())()).json() as { pass: string };
  const late = await open();
  const [record] = listPasses(home, 'studio');

  const system = await openSystemStore(home);
  const studio = await system.getReceptionist('studio' as Slug);
  await system.close();
  const store = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  const rows = await store.all(
    "select receptionist_id, token_id, client from system_audit where operation = 'meetings.panel.approve' order by rowid",
  );
  await store.close();
  expect(rows[0]).toEqual({ receptionist_id: studio?.id, token_id: id, client: record?.id });

  const read = () => post(server, '/api/v1/panel/meeting', { code: MEETING }, bearer(pass));
  expect((await read()).statusCode).toBe(200);
  const other = passFor(home);
  const out = await cardea({ CARDEA_HOME: home }, 'ui', 'sessions', 'revoke', id, '--yes');
  expect(out.err).toBe('');
  expect((await read()).statusCode).toBe(401);
  // Approved, but not collected yet: that yes went with the browser too.
  expect((await late()).statusCode).toBe(401);
  // One that another browser approved goes on.
  expect(listPasses(home, 'studio').map((one) => one.id)).toEqual([other.record.id]);
});

it('a full list of waiting codes lets a new one in: the oldest without a yes gives way', () => {
  const asks = createPanelAsks(() => 0);
  const by = { receptionist: 'studio', approvedBy: 'sess-1' };
  const first = asks.start('Chrome on Linux');
  expect(asks.approve(first.code, by)).toBeDefined();
  const second = asks.start('Chrome on Linux');
  for (let i = 2; i < MOST_AT_ONCE; i++) asks.start('A browser');
  expect(asks.collect(second.secret)).toBe('waiting');
  const mine = asks.start('Chrome on Linux');
  expect(asks.collect(second.secret)).toBe('gone');
  expect(asks.approve(mine.code, by)).toBeDefined();
  expect(asks.collect(first.secret)).toMatchObject(by);
});

it('a code runs out, and one address asking on and on does not push out the one being typed', async () => {
  const home = await initialised();
  let now = Date.now();
  const server = uiServer(home, { clock: () => now });
  const { token } = await signIn(server, home);
  const first = (await post(server, '/api/v1/panel/code', {})).json() as { code: string; secret: string };
  let refused = 0;
  for (let minute = 0; minute < 9; minute++) {
    for (let i = 0; i < 25; i++) if ((await post(server, '/api/v1/panel/code', {})).statusCode === 429) refused++;
    now += 60_000;
  }
  expect(refused).toBeGreaterThan(0);
  expect((await post(server, APPROVE, { code: first.code, receptionist: 'studio' }, bearer(token))).statusCode).toBe(
    200,
  );
  now += 60_000;
  expect((await post(server, '/api/v1/panel/pass', { secret: first.secret })).statusCode).toBe(401);
  expect(listPasses(home, 'studio')).toEqual([]);
});

it('guessing codes in the signed-in page is stopped', async () => {
  const home = await initialised();
  const server = uiServer(home);
  const { token } = await signIn(server, home);
  const guess = () => post(server, APPROVE, { code: 'AAAA-AAAA', receptionist: 'studio' }, bearer(token));
  for (let i = 0; i < 5; i++) expect((await guess()).statusCode).toBe(400);
  const { code } = (await post(server, '/api/v1/panel/code', {})).json() as { code: string };
  expect((await post(server, APPROVE, { code, receptionist: 'studio' }, bearer(token))).statusCode).toBe(429);
});

it('a pass opens the routes of the panel and no other route of Cardea', async () => {
  const home = await initialised();
  const { pass } = passFor(home);
  const server = uiServer(home);
  await server.ready();
  const open = new Set(openOperatorRoutes(server).map(({ url }) => url));
  const own = new Set<string>(PANEL_ROUTES);
  const closed = operatorRoutes(server).filter(({ url }) => !open.has(url));
  // Settings, approvals, calls, every operation there is: a pass is a wrong token there.
  expect(closed.map(({ url }) => url)).toEqual(
    expect.arrayContaining([
      APPROVE,
      '/api/v1/ui/approval',
      '/api/v1/operations/settings.set',
      '/api/v1/operations/approvals.list',
      '/api/v1/operations/meetings.list',
      '/api/v1/operations/calls.list',
    ]),
  );
  for (const { method, url } of closed) {
    expect(own.has(url), url).toBe(false);
    const answer = await server.inject({
      method: method as 'GET' | 'POST',
      url,
      headers: { ...SAME_ORIGIN, ...bearer(pass) },
      ...(method === 'POST' ? { payload: '{}' } : {}),
    });
    expect(answer.statusCode, `${method} ${url}`).toBe(401);
  }
});

const NEEDS_A_PASS: [string, object][] = [
  ['/api/v1/panel/meeting', { code: MEETING }],
  ['/api/v1/panel/notes', { code: MEETING }],
  ['/api/v1/panel/stop', { code: MEETING }],
  ['/api/v1/panel/ask', { code: MEETING, question: 'What was agreed?' }],
];
it.each(NEEDS_A_PASS)('%s refuses anybody without a pass that still holds', async (url, body) => {
  const home = await initialised();
  const server = uiServer(home);
  const { token } = await signIn(server, home);
  const { pass, record } = passFor(home);
  const old = passFor(home, 'studio', new Date(Date.now() - PASS_MS)).pass;

  const status = async (headers: Record<string, string>) => (await post(server, url, body, headers)).statusCode;
  const { statusCode, body: says } = await post(server, url, body);
  expect(statusCode).toBe(401);
  expect(says).not.toContain(MEETING);
  for (const wrong of [old, token, operatorTokenOf(home), `${pass}x`, record.id])
    expect(await status(bearer(wrong))).toBe(401);
  expect(await status({ ...bearer(pass), origin: OTHER })).toBe(403);
  expect(await status({ ...bearer(pass), origin: 'https://meet.google.com' })).toBe(403);
  expect(await status({ ...bearer(pass), 'sec-fetch-site': 'cross-site' })).toBe(403);
  // Anything beside its own fields, such as a receptionist or a meeting's id, is refused.
  for (const more of [{ slug: 'annex' }, { receptionist: 'annex' }, { id: 'meeting-1' }, { code: '../settings' }])
    expect((await post(server, url, { ...body, ...more }, bearer(pass))).statusCode, JSON.stringify(more)).toBe(400);

  expect(withdrawPass(home, 'annex', record.id)).toBe(false);
  expect(await status(bearer(pass))).not.toBe(401);
  expect(withdrawPass(home, 'studio', record.id)).toBe(true);
  expect(await status(bearer(pass))).toBe(401);
});
