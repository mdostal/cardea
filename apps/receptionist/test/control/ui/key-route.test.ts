// PANT-3412 (D110): a signed-in person types a receptionist's carrier, calendar, joiner or channel key in the
// browser. Nobody else can: not the operator token, another origin, or a session for another receptionist. A
// wrong key is refused in plain words and nothing is stored; a good key goes to the secret store and is in no
// answer, log line or later read. The fake provider stands in for the carrier's own check.
import { secretKey } from '@cardea/conversation';
import type { FastifyInstance } from 'fastify';
import { expect, it } from 'vitest';
import { createLocalSecretBackend } from '../../../src/adapters/secrets-local.js';
import { cliServices } from '../../../src/cli/services.js';
import { createTerminalApprovals } from '../../../src/control/approvals/terminal.js';
import { KEY_ROUTE } from '../../../src/control/ui/person-route.js';
import type { HomePath } from '../../../src/home/resolve.js';
import { operations } from '../../../src/operations/index.js';
import { readSettings, writeSettings } from '../../../src/settings/service.js';
import { ReceptionistStores } from '../../../src/store/receptionist-store.js';
import type { Slug } from '../../../src/store/slug.js';
import { openSystemStore } from '../../../src/store/system-store.js';
import { cardea } from '../../cli/helpers.js';
import { captureLogger } from '../../http/support.js';
import { exchange, initialised, operatorTokenOf, pair, SAME_ORIGIN, signIn, uiServer } from './support.js';

const GOOD = 'KEY0SENTINEL0GOOD0000000000000000';
const WRONG = 'KEY0SENTINEL0WRONG000000000000000';
const ADAPTER = 'numbers.telnyx';

/** The carrier's balance page: it knows one key only, as the real one does. */
const provider: typeof globalThis.fetch = async (_url, init) => {
  const auth = new Headers(init?.headers).get('authorization');
  return new Response('{}', { status: auth === `Bearer ${GOOD}` ? 200 : 401 });
};

const poster =
  (app: FastifyInstance) =>
  (bearer: string, payload: unknown, origin: string = SAME_ORIGIN.origin) =>
    app.inject({
      method: 'POST',
      url: KEY_ROUTE,
      headers: { ...SAME_ORIGIN, origin, authorization: `Bearer ${bearer}` },
      payload: payload as object,
    });

async function withCarrier(): Promise<HomePath> {
  const home = await initialised();
  const chosen = await cardea({ CARDEA_HOME: home }, 'settings', 'adapter', 'studio', 'numbers', ADAPTER, '--yes');
  expect(chosen.exitCode, chosen.err).toBe(0);
  return home;
}

const stored = (home: HomePath) =>
  createLocalSecretBackend({ home, env: {} }).read(secretKey('studio', ADAPTER, 'API_KEY'));

it('a signed-in person types a carrier key; a wrong one is refused in place and nothing leaks', async () => {
  const home = await withCarrier();
  const { log, lines } = captureLogger();
  const app = uiServer(home, { log, fetch: provider });
  const post = poster(app);
  const { token } = await signIn(app, home);
  const ask = { receptionist: 'studio', adapter: ADAPTER };

  // The box: one plain sentence from the adapter and the page that shows the key.
  const asked = await post(token, ask);
  expect(asked.statusCode, asked.body).toBe(200);
  const [field] = asked.json().keys as { name: string; about: string; link?: string; label: string }[];
  expect(field).toMatchObject({ name: 'API_KEY', required: true });
  expect(field?.about.length).toBeGreaterThan(10);
  expect(field?.link).toMatch(/^https:\/\//);

  // Nobody but the signed-in person for this receptionist.
  const give = { ...ask, keys: { API_KEY: GOOD } };
  expect((await post(operatorTokenOf(home), give)).statusCode).toBe(403);
  expect((await post(token, give, 'https://outside.invalid')).statusCode).toBe(403);
  const { code } = await pair(home, '--receptionist', 'annex');
  const other = (await exchange(app, { code })).json().token as string;
  expect((await post(other, give)).statusCode).toBe(403);
  // Only the adapters it uses, never the model's, a host's or Flayr's.
  for (const adapter of ['numbers.twilio', 'llm.openai-compatible', 'character.flayr']) {
    expect((await post(token, { receptionist: 'studio', adapter, keys: { API_KEY: GOOD } })).statusCode).toBe(400);
  }
  expect((await post(token, { ...ask, keys: { OTHER: GOOD } })).statusCode).toBe(400);
  expect((await post(token, { ...ask, keys: { API_KEY: `${GOOD}\nCARDEA_OPERATOR_TOKEN=x` } })).statusCode).toBe(400);
  expect(await stored(home)).toBeUndefined();

  // A wrong key: a plain message, nothing stored, typed again in place.
  const wrong = await post(token, { ...ask, keys: { API_KEY: WRONG } });
  expect(wrong.statusCode).toBe(400);
  expect(wrong.json().error.message).toMatch(/Telnyx/);
  expect(wrong.body).not.toContain(WRONG);
  expect(await stored(home)).toBeUndefined();

  const right = await post(token, give);
  expect(right.statusCode, right.body).toBe(200);
  expect(right.json()).toEqual({ stored: true, checked: true });
  expect(await stored(home)).toBe(GOOD);

  for (const text of [right.body, (await post(token, ask)).body, JSON.stringify(lines)]) {
    expect(text).not.toContain(GOOD);
    expect(text).not.toContain(WRONG);
  }
});

const BOT = '123456789:SENTINELBOTTOKEN000000000000000000000';
const CHAT = '987654321';

it('an agent asks to connect a channel; the person approving types its keys in the page, never the agent', async () => {
  const home = await initialised();
  const { log, lines } = captureLogger();
  const app = uiServer(home, { log });
  const { token } = await signIn(app, home);
  const approval = (payload: unknown) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/ui/approval',
      headers: { ...SAME_ORIGIN, authorization: `Bearer ${token}` },
      payload: payload as object,
    });
  const services = cliServices();
  const port = createTerminalApprovals({ home, ops: operations, services });

  // The agent only asks: its input has no place for a key.
  const pending = await port.request({
    operation: 'channels.connect',
    input: { slug: 'studio', adapter: 'channel.telegram' },
    summary: 'Connect Telegram to studio.',
    surface: 'mcp',
  });
  const shown = await approval({ id: pending.id, decision: 'show' });
  expect(shown.statusCode, shown.body).toBe(200);
  expect(shown.json().terminal_only).toBe(false);
  const asked = shown.json().keys as { name: string; about: string; required: boolean }[];
  expect(asked.map((field) => field.name).sort()).toEqual(['BOT_TOKEN', 'NOTICE_DESTINATION']);
  for (const field of asked) expect(field.about.length).toBeGreaterThan(10);

  // Missing or unknown keys are refused in place and the approval waits.
  expect((await approval({ id: pending.id, decision: 'approve' })).statusCode).toBe(400);
  const unknown = await approval({ id: pending.id, decision: 'approve', keys: { OTHER: BOT } });
  expect([unknown.statusCode, unknown.json().error.message]).toEqual([400, expect.stringContaining('OTHER')]);
  expect((await port.list()).map((one) => one.id)).toContain(pending.id);

  const approved = await approval({
    id: pending.id,
    decision: 'approve',
    keys: { BOT_TOKEN: BOT, NOTICE_DESTINATION: CHAT },
  });
  expect(approved.statusCode, approved.body).toBe(200);
  const read = createLocalSecretBackend({ home, env: {} });
  expect(await read.read(secretKey('studio', 'channel.telegram', 'BOT_TOKEN'))).toBe(BOT);
  const record = (await port.list()).find((one) => one.id === pending.id);
  expect(record).toBeUndefined();
  for (const text of [shown.body, approved.body, JSON.stringify(lines), JSON.stringify(pending)]) {
    expect(text).not.toContain(BOT);
  }

  // Gmail's keys are typed here too (PANT-3413); its grant is Google's consent in this browser (gmail-consent.test.ts).
  const gmail = await port.request({
    operation: 'channels.connect',
    input: { slug: 'studio', adapter: 'channel.gmail' },
    summary: 'Connect Gmail to studio.',
    surface: 'mcp',
  });
  const gmailShown = await approval({ id: gmail.id, decision: 'show' });
  expect(gmailShown.json().terminal_only).toBe(false);
  expect((gmailShown.json().keys as { name: string }[]).map((field) => field.name)).toEqual([
    'GMAIL_CLIENT_ID',
    'CLIENT_SECRET',
  ]);
});

it('a change of carrier in Settings takes the new key with its approval, and stores it where the carrier reads it', async () => {
  const home = await initialised();
  const { log, lines } = captureLogger();
  const app = uiServer(home, { log, fetch: provider });
  const { token } = await signIn(app, home);
  const approval = (payload: unknown) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/ui/approval',
      headers: { ...SAME_ORIGIN, authorization: `Bearer ${token}` },
      payload: payload as object,
    });
  const port = createTerminalApprovals({ home, ops: operations, services: cliServices() });
  const pending = await port.request({
    operation: 'settings.wizard',
    input: { slug: 'studio', capability: 'numbers', adapter: ADAPTER, [`${ADAPTER}.number_choice`]: 'skip' },
    summary: 'Reconfigure the numbers capability of studio.',
    surface: 'api',
  });
  const shown = await approval({ id: pending.id, decision: 'show' });
  expect(shown.statusCode, shown.body).toBe(200);
  expect(shown.json()).toMatchObject({ terminal_only: false, keys: [{ name: `${ADAPTER}.API_KEY`, required: true }] });

  expect((await approval({ id: pending.id, decision: 'approve' })).statusCode).toBe(400);
  expect(await stored(home)).toBeUndefined();

  const approved = await approval({ id: pending.id, decision: 'approve', keys: { [`${ADAPTER}.API_KEY`]: GOOD } });
  expect(approved.statusCode, approved.body).toBe(200);
  expect(await stored(home)).toBe(GOOD);
  for (const text of [shown.body, approved.body, JSON.stringify(lines)]) expect(text).not.toContain(GOOD);
});

it('browser voice held beside the phone takes its speech key here (PANT-3415)', async () => {
  const home = await initialised();
  const system = await openSystemStore(home);
  const stores = new ReceptionistStores(home, system);
  try {
    const db = await stores.get('studio' as Slug);
    const { document } = await readSettings(db);
    const local_voice = { version: 1, enabled: true, adapter: 'voice_runtime.livekit', settings: {} };
    await writeSettings(db, { ...document, response_rules: { ...document.response_rules, local_voice } });
  } finally {
    await stores.closeAll();
    await system.close();
  }
  const { log, lines } = captureLogger();
  // The fake provider stands in for OpenAI's own check of the key.
  const app = uiServer(home, { log, fetch: provider });
  const { token } = await signIn(app, home);
  const ask = { receptionist: 'studio', adapter: 'voice_runtime.livekit' };
  const asked = await poster(app)(token, ask);
  expect(asked.statusCode, asked.body).toBe(200);
  expect((asked.json().keys as { name: string }[]).map((field) => field.name)).toEqual(['OPENAI_API_KEY']);
  const given = await poster(app)(token, { ...ask, keys: { OPENAI_API_KEY: GOOD } });
  expect(given.statusCode, given.body).toBe(200);
  expect(given.json()).toEqual({ stored: true, checked: true });
  const read = createLocalSecretBackend({ home, env: {} });
  expect(await read.read(secretKey('studio', 'voice_runtime.livekit', 'OPENAI_API_KEY'))).toBe(GOOD);
  expect(JSON.stringify(lines) + given.body).not.toContain(GOOD);
});
