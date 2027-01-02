// s20-flayr-link: a signed-in person links the install's Flayr account from the browser. Only that person can
// start it: not the operator token, another origin, or a session for one receptionist of several. D112 (b): the
// key goes from Flayr to the install's secret store; no answer, log line or other file holds it.
import type { FastifyInstance } from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { readFlayrKey } from '../../../src/character/flayr-account.js';
import type { HomePath } from '../../../src/home/resolve.js';
import { fakeFlayr, KEY } from '../../adapters/flayr-fake.js';
import { fakeFlayrLink, filesHolding, granted, LINK_KEY, pending, USER_CODE } from '../../character/flayr-link-fake.js';
import { captureLogger } from '../../http/support.js';
import { SECRETS_FILE } from '../../support/secrets-file.js';
import { exchange, initialised, operatorTokenOf, pair, SAME_ORIGIN, signIn, uiServer } from './support.js';

afterEach(() => vi.restoreAllMocks());

const poster =
  (app: FastifyInstance) =>
  (bearer: string, payload: unknown, origin: string = SAME_ORIGIN.origin) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/ui/flayr',
      headers: { ...SAME_ORIGIN, origin, authorization: `Bearer ${bearer}` },
      payload: payload as object,
    });

/** Reads the link's state until it is no longer waiting, for up to ten seconds. */
async function settled(post: ReturnType<typeof poster>, token: string, id: string, answers: string[]) {
  for (let i = 0; i < 40; i += 1) {
    const res = await post(token, { id });
    answers.push(res.body);
    const { state } = res.json() as { state: string };
    if (state !== 'waiting') return state;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return 'waiting';
}

async function started(home: HomePath) {
  const { log, lines } = captureLogger();
  const app = uiServer(home, { log });
  const { token } = await signIn(app, home);
  return { app, post: poster(app), token, lines };
}

it('a signed-in person links Flayr; the key is stored and no answer, log or other file holds it', async () => {
  const home = await initialised();
  const { post, token, lines } = await started(home);
  const flayr = fakeFlayrLink([pending, granted], { interval: 1 });

  const start = await post(token, {});
  expect(start.statusCode, start.body).toBe(200);
  expect(start.headers['cache-control']).toBe('no-store');
  const body = start.json() as Record<string, string>;
  expect(Object.keys(body).sort()).toEqual([
    'expires_at',
    'id',
    'user_code',
    'verification_uri',
    'verification_uri_complete',
  ]);
  expect(body.user_code).toBe(USER_CODE);
  expect(new URL(body.verification_uri_complete ?? '').protocol).toBe('https:');
  expect(Date.parse(body.expires_at ?? '') - Date.now()).toBeLessThanOrEqual(600_000);

  const answers = [start.body];
  expect(await settled(post, token, body.id ?? '', answers)).toBe('linked');
  expect(await readFlayrKey(home)).toBe(LINK_KEY);
  expect(flayr.polls()).toHaveLength(2);
  expect(flayr.seen[0]?.body).toMatchObject({ client: 'cardea', scope: 'characters:read characters:export' });
  expect(answers.join('\n')).not.toContain(LINK_KEY);
  expect(lines.join('')).not.toContain(LINK_KEY);
  expect(filesHolding(home, LINK_KEY)).toEqual([SECRETS_FILE]);
});

it('nobody else starts or reads a link: the operator token, another origin, a partial session', async () => {
  const home = await initialised();
  const { app, post, token } = await started(home);
  const flayr = fakeFlayrLink([pending]);
  const { code } = await pair(home, '--receptionist', 'annex');
  const partial = (await exchange(app, { code })).json().token as string;

  expect((await post(operatorTokenOf(home), {})).statusCode).toBe(403);
  expect((await post(token, {}, 'https://outside.invalid')).statusCode).toBe(403);
  expect((await post(partial, {})).statusCode).toBe(403);
  expect((await post(token, { start: true })).statusCode).toBe(400);
  expect(flayr.seen).toEqual([]);

  // The link a person started is theirs to read; a new start stops the one before.
  const first = (await post(token, {})).json().id as string;
  expect((await post(partial, { id: first })).statusCode).toBe(403);
  expect((await post(token, { id: first })).json()).toEqual({ state: 'waiting' });
  const second = (await post(token, {})).json().id as string;
  expect((await post(token, { id: first })).statusCode).toBe(400);
  expect((await post(token, { id: second })).json()).toEqual({ state: 'waiting' });
  expect(await readFlayrKey(home)).toBeUndefined();
});

it('a person turning the code down on Flayr ends the link with nothing stored', async () => {
  const home = await initialised();
  const { post, token } = await started(home);
  fakeFlayrLink([{ status: 400, json: { error: 'access_denied' } }], { interval: 1 });

  const id = (await post(token, {})).json().id as string;
  expect(await settled(post, token, id, [])).toBe('denied');
  expect(await readFlayrKey(home)).toBeUndefined();
});

it('Flayr refusing to start a link is said in our words', async () => {
  const home = await initialised();
  const { post, token } = await started(home);
  fakeFlayrLink([pending], { verification_uri: 'https://elsewhere.invalid/link' });

  const res = await post(token, {});
  expect(res.statusCode).toBe(400);
  expect(res.body).not.toContain('elsewhere.invalid');
});

it('PANT-3536: a 404 from the link address tells the person to paste a read key', async () => {
  const home = await initialised();
  const { post, token } = await started(home);
  fakeFlayrLink([pending], {}, 204, 404);

  const res = await post(token, {});
  expect(res.statusCode).toBe(400);
  expect(res.json().error.message).toBe('Flayr cannot start links yet. Paste a read key instead.');
});

const keyPoster = (app: FastifyInstance) => (bearer: string, payload: unknown) =>
  app.inject({
    method: 'POST',
    url: '/api/v1/ui/key',
    headers: { ...SAME_ORIGIN, authorization: `Bearer ${bearer}` },
    payload: payload as object,
  });

const whoami = '/api/v2/whoami';

it('PANT-3536: a pasted read key is tried with one read, stored as the install key, and held by no answer or log', async () => {
  const home = await initialised();
  const { app, token, lines } = await started(home);
  const flayr = fakeFlayr();
  flayr.routes[whoami] = { keyId: 'k1', scopes: ['read'], effectiveScopes: ['read'] };
  const give = keyPoster(app);

  const res = await give(token, { adapter: 'character.flayr', keys: { API_KEY: KEY } });
  expect(res.statusCode, res.body).toBe(200);
  expect(res.headers['cache-control']).toBe('no-store');
  expect(res.json()).toEqual({ stored: true, characters: 2 });
  expect(await readFlayrKey(home)).toBe(KEY);
  expect(flayr.requests.map((r) => r.path)).toEqual(['/api/v2/characters?status=all', whoami]);
  expect(res.body).not.toContain(KEY);
  expect(lines.join('')).not.toContain(KEY);
  expect(filesHolding(home, KEY)).toEqual([SECRETS_FILE]);
});

it('PANT-3536: a refused key is not stored and the answer says why in our words', async () => {
  const home = await initialised();
  const { app, token } = await started(home);
  const flayr = fakeFlayr();
  flayr.statuses['/api/v2/characters?status=all'] = 401;

  const res = await keyPoster(app)(token, { adapter: 'character.flayr', keys: { API_KEY: KEY } });
  expect(res.statusCode).toBe(400);
  expect(res.json().error.message).toMatch(/^Flayr refused this key, so nothing was stored\./);
  expect(res.json().error.message).toContain('https://flayr.social/developers');
  expect(res.body).not.toContain(KEY);
  expect(await readFlayrKey(home)).toBeUndefined();
});

it('PANT-3536: a key that can do more than read is stored only once the person goes on', async () => {
  const home = await initialised();
  const { app, token } = await started(home);
  const flayr = fakeFlayr();
  flayr.routes[whoami] = { scopes: ['admin'], effectiveScopes: ['read', 'write', 'publish'] };
  const give = keyPoster(app);

  const first = await give(token, { adapter: 'character.flayr', keys: { API_KEY: KEY } });
  expect(first.json()).toEqual({ stored: false, wide: true, scopes: ['read', 'write', 'publish'] });
  expect(await readFlayrKey(home)).toBeUndefined();

  const goOn = await give(token, { adapter: 'character.flayr', keys: { API_KEY: KEY }, wide: true });
  expect(goOn.json()).toEqual({ stored: true, characters: 2 });
  expect(await readFlayrKey(home)).toBe(KEY);
});

it('PANT-3536: only a session that reaches the whole install pastes the Flayr key; the operator token cannot', async () => {
  const home = await initialised();
  const { app } = await started(home);
  const flayr = fakeFlayr();
  const { code } = await pair(home, '--receptionist', 'annex');
  const partial = (await exchange(app, { code })).json().token as string;
  const give = keyPoster(app);
  const body = { adapter: 'character.flayr', keys: { API_KEY: KEY } };

  expect((await give(operatorTokenOf(home), body)).statusCode).toBe(403);
  expect((await give(partial, body)).statusCode).toBe(403);
  expect(flayr.requests).toEqual([]);
  expect(await readFlayrKey(home)).toBeUndefined();
});
