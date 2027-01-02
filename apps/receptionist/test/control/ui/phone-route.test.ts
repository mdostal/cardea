// PANT-3453 (D110): a signed-in person gets the phone number in the browser: the phone company and its keys, a
// number from the list, one purchase, a restart, and the calls reach this machine. Nobody else can do any of it:
// not the operator token, a page of another origin, or a session for another receptionist. The fake Twilio wire
// stands in for the phone company; the service, its settings and its tunnel hook are the real ones.
import { afterEach, expect, it } from 'vitest';
import { assistantForCall, writeAssistant, writePairing } from '../../../src/assistants/store.js';
import { cliServices } from '../../../src/cli/services.js';
import { PHONE_ROUTE } from '../../../src/control/ui/phone-route.js';
import type { LiveCallsAccess } from '../../../src/events/live-calls.js';
import { removeReceptionist } from '../../../src/lifecycle/remove.js';
import { phoneNumbersOf } from '../../../src/operations/ops/phone-lines.js';
import type { PhoneLineServices } from '../../../src/operations/types.js';
import { calledNumber, importLines, lines } from '../../../src/phone/lines.js';
import { newRouteId } from '../../../src/public/route-id.js';
import { FIRST_SERVICE_UNIT, userService } from '../../../src/service-manager/index.js';
import { openReceptionistFile } from '../../../src/store/receptionist-store.js';
import type { Slug } from '../../../src/store/slug.js';
import { openSystemStore } from '../../../src/store/system-store.js';
import { LINK_REMOVED } from '../../../src/tunnel/port.js';
import { selfRestart } from '../../../src/where/self-restart.js';
import { FakeCarrier, TEST_PUBLIC_URL } from '../../support/fake-carrier.js';
import { loopbackTransport } from '../../support/fake-carrier-net.js';
import { type FakeInstall, fakeInstall } from '../../support/fake-providers.js';
import { fictionalNumbers, SENTINEL_SID, SENTINEL_TOKEN } from '../../support/fake-twilio-http.js';
import { asLeftByTheChangingLink } from '../../support/old-link.js';
import { initialised, operatorTokenOf, SAME_ORIGIN, signIn, uiServer } from './support.js';

const NUMBER = fictionalNumbers()[1] as string;
const KEYS = { ACCOUNT_SID: SENTINEL_SID, AUTH_TOKEN: SENTINEL_TOKEN };

/** The company's account page: it knows one token only. */
const SECOND = fictionalNumbers()[2] as string;
const keyCheckFetch: typeof globalThis.fetch = async (_url, init) => {
  const auth = new Headers(init?.headers).get('authorization') ?? '';
  const good = Buffer.from(`${SENTINEL_SID}:${SENTINEL_TOKEN}`).toString('base64');
  return new Response('{}', { status: auth === `Basic ${good}` ? 200 : 401 });
};

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

async function made(opts: Parameters<typeof fakeInstall>[0] = {}) {
  const fake = fakeInstall({ keyCheckFetch, ...opts });
  install = fake;
  const must = async (...argv: string[]) => {
    const run = await fake.run(argv, { isTerminal: true });
    expect(run.exitCode, run.err).toBe(0);
    return run.out;
  };
  const about = ['--blurb', 'Design consulting.', '--no-record-audio', '--yes'];
  await must('init', '--receptionist', 'studio', '--brand', 'Example Studio', ...about);
  await must('receptionist', 'add', 'annex', '--brand', 'Example Annex', ...about);
  return { fake, must };
}

async function running(fake: FakeInstall, must: (...argv: string[]) => Promise<string>, reach?: string) {
  await must('start');
  const url = fake.started.at(-1)?.operatorUrl as string;
  const headers = { origin: url, 'content-type': 'application/json' };
  const out = await must('ui', 'pair', ...(reach === undefined ? [] : ['--receptionist', reach]));
  const code = /\b([A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4})\b/.exec(out)?.[1];
  const signed = await fetch(`${url}/api/v1/ui/session`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ code, device: 'Test browser' }),
  });
  const { token } = (await signed.json()) as { token: string };
  return async (ask: object, bearer = token, origin = url) => {
    const answer = await fetch(`${url}${PHONE_ROUTE}`, {
      method: 'POST',
      headers: { ...headers, origin, authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ receptionist: 'studio', ...ask }),
    });
    const text = await answer.text();
    expect(text).not.toContain(SENTINEL_TOKEN);
    // biome-ignore lint/suspicious/noExplicitAny: the test reads the answer as the page does
    return { status: answer.status, text, json: JSON.parse(text) as any };
  };
}

it('a signed-in person connects the company, buys one number and gets calls after a restart', async () => {
  const { fake, must } = await made();
  const post = await running(fake, must);

  const first = await post({});
  expect(first.json).toMatchObject({ connected: false, number: null, ready: false, restart_needed: false });
  const twilio = first.json.companies.find((one: { id: string }) => one.id === 'twilio');
  expect(twilio.keys.map((key: { name: string }) => key.name)).toEqual(['ACCOUNT_SID', 'AUTH_TOKEN']);
  const plivo = first.json.companies.find((one: { id: string }) => one.id === 'plivo');
  expect(plivo.keys.map((key: { name: string }) => key.name)).toContain('DEEPGRAM_API_KEY');

  // Only this person may: not the operator token, another origin, or a session for another receptionist.
  const connect = { company: 'twilio', keys: KEYS };
  expect((await post(connect, operatorTokenOf(fake.home))).status).toBe(403);
  expect((await post(connect, undefined, 'https://outside.invalid')).status).toBe(403);
  expect((await post({ ...connect, receptionist: 'nobody' })).status).toBe(403);

  // A wrong key changes nothing and says so in plain words.
  const wrong = await post({ company: 'twilio', keys: { ...KEYS, AUTH_TOKEN: 'WRONG00000000000000' } });
  expect(wrong.status).toBe(400);
  expect(wrong.json.error.message).toMatch(/Twilio/);
  expect((await post({})).json).toMatchObject({ connected: false, company: null });

  expect((await post(connect)).json).toMatchObject({ connected: true, company: 'Twilio', number: null });

  // Nothing is bought before the number was shown, or for a number that was not.
  expect((await post({ buy: NUMBER })).status).toBe(400);
  const list = await post({ look: { country: 'US', area_code: '415' } });
  expect(list.status, list.text).toBe(200);
  expect(list.json.offers.map((one: { number: string }) => one.number)).toContain(NUMBER);
  expect(list.json.offers[0].price).toMatchObject({ currency: 'USD' });
  expect((await post({ buy: '+14155550199' })).status).toBe(400);
  expect((await post({ use: NUMBER })).status).toBe(400);
  expect(fake.twilio.calls('incoming.create')).toHaveLength(0);

  // Two presses, one purchase.
  const both = await Promise.all([post({ buy: NUMBER }), post({ buy: NUMBER })]);
  expect(both.map((one) => one.status).sort()).toEqual([200, 400]);
  expect(fake.twilio.calls('incoming.create')).toHaveLength(1);
  const bought = both.find((one) => one.status === 200)?.json;
  // Cardea is not run by the service manager here, so the page asks the person to restart it.
  expect(bought).toMatchObject({ number: NUMBER, ready: false, restart_needed: true, can_restart: false });
  expect((await post({ restart: true })).json).toEqual({ restarting: false });

  await fake.started.splice(0).at(-1)?.close();
  const again = await running(fake, must);
  expect((await again({})).json).toMatchObject({ number: NUMBER, ready: true, restart_needed: false, problem: null });
  expect(fake.twilio.voiceUrl(NUMBER)).toContain(TEST_PUBLIC_URL);
  expect(fake.logged()).not.toContain(SENTINEL_TOKEN);
}, 60_000);

it('uses a number the account already has without buying one', async () => {
  const { fake, must } = await made({ twilio: { owned: [{ sid: `PN${'9'.repeat(32)}`, phoneNumber: NUMBER }] } });
  const post = await running(fake, must);
  await post({ company: 'twilio', keys: KEYS });
  expect((await post({ look: {} })).json.owned).toEqual([NUMBER]);
  expect((await post({ use: NUMBER })).json).toMatchObject({ number: NUMBER, restart_needed: true });
  expect(fake.twilio.calls('incoming.create')).toHaveLength(0);

  // One number never rings two assistants: the other one is neither shown it nor given it.
  const annex = { receptionist: 'annex' };
  await post({ ...annex, company: 'twilio', keys: KEYS });
  const seen = (await post({ ...annex, look: {} })).json;
  expect(seen.owned).toEqual([]);
  expect(seen.offers.map((one: { number: string }) => one.number)).not.toContain(NUMBER);
  expect((await post({ ...annex, use: NUMBER })).status).toBe(400);
}, 60_000);

it('an install still set to the changing link of old versions buys and connects nothing, and says why (PANT-4975)', async () => {
  const { fake, must } = await made({ twilio: { owned: [{ sid: `PN${'9'.repeat(32)}`, phoneNumber: SECOND }] } });
  await asLeftByTheChangingLink(fake.home);
  const post = await running(fake, must);
  await post({ company: 'twilio', keys: KEYS });
  await post({ look: {} });
  for (const ask of [{ buy: NUMBER }, { use: SECOND }]) {
    const refused = await post(ask);
    expect(refused.status).toBe(400);
    expect(refused.json.error.message).toBe(LINK_REMOVED);
  }
  expect(fake.twilio.calls('incoming.create')).toHaveLength(0);
  expect(fake.twilio.calls('incoming.update')).toHaveLength(0);
}, 60_000);

it('buys nothing when the price is no longer the one the page showed', async () => {
  const twilio = { localPrice: '1.15' };
  const { fake, must } = await made({ twilio });
  const post = await running(fake, must);
  await post({ company: 'twilio', keys: KEYS });
  await post({ look: {} });
  twilio.localPrice = '9.00';
  const refused = await post({ buy: NUMBER });
  expect(refused.status).toBe(400);
  expect(refused.json.error.message).toMatch(/price of that number changed/);
  expect(fake.twilio.calls('incoming.create')).toHaveLength(0);
}, 60_000);

it('a restart waits while a call is live', async () => {
  const home = await initialised();
  let restarts = 0;
  let live = 1;
  const app = uiServer(home, {
    services: {
      ...cliServices(),
      liveCalls: async () => ({ list: () => Array.from({ length: live }, () => ({})) }) as unknown as LiveCallsAccess,
      phoneLine: {
        restart: async () => {
          restarts += 1;
          return true;
        },
      } as unknown as PhoneLineServices,
    },
  });
  const { token } = await signIn(app, home);
  const restart = () =>
    app.inject({
      method: 'POST',
      url: PHONE_ROUTE,
      headers: { ...SAME_ORIGIN, authorization: `Bearer ${token}` },
      payload: { receptionist: 'studio', restart: true },
    });
  const waits = await restart();
  expect(waits.statusCode).toBe(400);
  expect(waits.json().error.message).toMatch(/call is going on/);
  expect(restarts).toBe(0);
  live = 0;
  expect((await restart()).json()).toEqual({ restarting: true });
  expect(restarts).toBe(1);
}, 60_000);

it('a session for one receptionist sets up that one only and restarts nothing', async () => {
  const { fake, must } = await made();
  const post = await running(fake, must, 'annex');
  expect((await post({})).status).toBe(403);
  expect((await post({ receptionist: 'annex' })).status).toBe(200);
  expect((await post({ receptionist: 'annex', restart: true })).status).toBe(403);
}, 60_000);

it('restarts only when this process is the service', async () => {
  const ran: string[] = [];
  const shell = {
    where: 'here',
    run: async (argv: readonly string[]) => {
      ran.push(argv.join(' '));
      return { code: 0, stdout: '4711\n', stderr: '' };
    },
  };
  expect(await selfRestart(shell, 1).restart()).toBe(false);
  expect(ran.some((line) => line.includes(' restart '))).toBe(false);
  expect(await selfRestart(shell, 4711).restart()).toBe(true);
  expect(ran.at(-1)).toBe(userService.restartSoon(FIRST_SERVICE_UNIT).join(' '));
});

it('two numbers on one receptionist: one moves in a step, one is let go, and calls follow', async () => {
  const { fake, must } = await made();
  let post = await running(fake, must);
  await post({ company: 'twilio', keys: KEYS });
  await post({ look: {} });
  expect((await post({ buy: NUMBER })).status).toBe(200);

  // Another number, with the keys that are here already. A repeat buys nothing.
  await post({ look: {} });
  const bought = await post({ buy: SECOND });
  expect(bought.status, bought.text).toBe(200);
  expect(bought.json.number).toBe(SECOND);
  expect((await post({ buy: SECOND })).status).toBe(400);
  await post({ look: {} });
  expect((await post({ buy: SECOND })).status).toBe(400);
  expect(fake.twilio.calls('incoming.create')).toHaveLength(2);
  const all = () => phoneNumbersOf(fake.home, () => true);
  expect((await all()).map((one) => [one.receptionist, one.state])).toEqual([
    ['studio', 'needs_start'],
    ['studio', 'needs_start'],
  ]);

  // A receptionist for the team only is refused, and so is an assistant the new one does not allow.
  const move = (answer: object) => post({ number: SECOND, answer: { receptionist: 'annex', ...answer } });
  await writePairing(fake.home, { role: 'annex', audience: 'inside', defaultAssistant: 'annex', allowed: [] });
  expect((await move({})).json.error.message).toMatch(/team only/);
  await writePairing(fake.home, { role: 'annex', audience: 'outside', defaultAssistant: 'annex', allowed: [] });
  expect((await move({ assistant: 'studio' })).json.error.message).toMatch(/assistants that annex allows/);
  expect((await all()).map((one) => one.receptionist)).toEqual(['studio', 'studio']);
  expect((await move({ label: 'Sales' })).json).toEqual({ number: SECOND, receptionist: 'annex' });

  await fake.started.splice(0).at(-1)?.close();
  post = await running(fake, must);
  expect(await all()).toMatchObject([
    { number: NUMBER, receptionist: 'studio', state: 'live', last_call_at: null },
    { number: SECOND, receptionist: 'annex', account: 'studio', label: 'Sales', state: 'live', problem: null },
  ]);
  expect(await must('numbers', 'list')).toContain('Sales');

  const routes = new Map((await lines(fake.home)).map((line) => [line.number, line.route]));
  const [first, second] = [routes.get(NUMBER) as string, routes.get(SECOND) as string];
  expect(fake.twilio.voiceUrl(NUMBER)).toContain(first);
  expect(fake.twilio.voiceUrl(SECOND)).toContain(second);
  const transport = loopbackTransport(fake.started.at(-1)?.publicUrl ?? '');
  const ring = async (routeId: string, to: string, send?: { signature: null }) => {
    const carrier = new FakeCarrier({ transport, routeId, token: SENTINEL_TOKEN });
    const { answer } = await carrier.call({ to, ...(send === undefined ? {} : { send }) });
    return { status: answer.status, body: String(answer.body) };
  };
  try {
    expect((await ring(second, SECOND, { signature: null })).status).toBe(403);
    expect(await ring(first, NUMBER)).toMatchObject({ status: 200, body: expect.stringContaining('Example Studio') });
    expect(await ring(second, SECOND)).toMatchObject({ status: 200, body: expect.stringContaining('Example Annex') });
    // A phone company that rings one address for all numbers: the called number decides, still signed.
    expect(await ring(first, SECOND)).toMatchObject({ status: 200, body: expect.stringContaining('Example Annex') });
    expect((await ring(first, SECOND, { signature: null })).status).toBe(403);

    // Keys that others still need are not removed with their receptionist.
    const gone = await removeReceptionist(fake.home, { slug: 'studio' as Slug, via: 'cli', now: true });
    expect(gone).toMatchObject({ ok: false, reason: expect.stringContaining('numbers release') });

    // Let go: nobody answers, also after another start, and it can be taken again without buying.
    expect((await post({ number: NUMBER, let_go: true })).status).toBe(200);
    expect((await ring(first, NUMBER)).status).toBe(404);
  } finally {
    transport.close();
  }
  await importLines(fake.home);
  expect((await all()).map((one) => one.number)).toEqual([SECOND]);
  expect((await post({})).json.number).toBeNull();
  await post({ look: {} });
  expect((await post({ use: NUMBER })).json).toMatchObject({ number: NUMBER });
  expect((await all()).map((one) => one.receptionist)).toEqual(['studio', 'annex']);
  expect(fake.twilio.calls('incoming.create')).toHaveLength(2);
}, 120_000);

it('a number of a session that reaches one receptionist does not move to another', async () => {
  const { fake, must } = await made({ twilio: { owned: [{ sid: `PN${'9'.repeat(32)}`, phoneNumber: NUMBER }] } });
  const post = await running(fake, must, 'studio');
  await post({ company: 'twilio', keys: KEYS });
  await post({ look: {} });
  expect((await post({ use: NUMBER })).status).toBe(200);
  expect((await post({ number: NUMBER, answer: { receptionist: 'annex' } })).status).toBe(400);
  expect((await lines(fake.home)).map((line) => line.target)).toEqual(['studio']);
}, 60_000);

// PANT-3641: the registered-name lookup is off for every number until a person turns it on; the phone company is
// told first, and the switch is refused for a number outside the US and for anyone not signed in for it.
it('a signed-in person turns the name lookup of a number on and off, at the phone company first', async () => {
  const UK = '+447700900123';
  const owned = [
    { sid: `PN${'9'.repeat(32)}`, phoneNumber: NUMBER },
    { sid: `PN${'8'.repeat(32)}`, phoneNumber: UK },
  ];
  const { fake, must } = await made({ twilio: { owned } });
  const post = await running(fake, must);
  await post({ company: 'twilio', keys: KEYS });
  await post({ look: {} });
  expect((await post({ use: NUMBER })).status).toBe(200);
  const flag = async () => (await phoneNumbersOf(fake.home, () => true)).find((one) => one.number === NUMBER);
  expect((await flag())?.name_lookup).toBe(false);

  const updates = () => fake.twilio.calls('incoming.update').filter((one) => 'VoiceCallerIdLookup' in one.data);
  expect((await post({ number: NUMBER, name_lookup: true }, operatorTokenOf(fake.home))).status).toBe(403);
  expect((await post({ number: NUMBER, name_lookup: true }, undefined, 'https://outside.invalid')).status).toBe(403);
  expect(updates()).toHaveLength(0);

  const on = await post({ number: NUMBER, name_lookup: true });
  expect(on.status, on.text).toBe(200);
  expect(on.json).toEqual({ number: NUMBER, name_lookup: true });
  expect(updates().map((one) => one.data.VoiceCallerIdLookup)).toEqual(['true']);
  expect((await flag())?.name_lookup).toBe(true);

  const off = await post({ number: NUMBER, name_lookup: false });
  expect(off.json).toEqual({ number: NUMBER, name_lookup: false });
  expect(updates().map((one) => one.data.VoiceCallerIdLookup)).toEqual(['true', 'false']);
  expect((await flag())?.name_lookup).toBe(false);

  // A number that is not here, and a number outside the US, change nothing at the phone company.
  expect((await post({ number: SECOND, name_lookup: true })).status).toBe(400);
  await post({ look: {} });
  expect((await post({ use: UK })).status).toBe(200);
  const abroad = await post({ number: UK, name_lookup: true });
  expect(abroad.status).toBe(400);
  expect(abroad.json.error.message).toMatch(/US numbers only/);
  expect((await post({ number: UK, name_lookup: false })).status).toBe(200);
  expect(updates().map((one) => one.data.VoiceCallerIdLookup)).toEqual(['true', 'false', 'false']);
}, 60_000);

it('a number picks among its own assistants, and the receptionist decides again when none is allowed', async () => {
  const { fake } = await made();
  for (const slug of ['ada', 'bo', 'cy'])
    await writeAssistant(fake.home, { slug, name: slug, personality: {}, character: null });
  const weights = { ada: 1, bo: 1, cy: 98 };
  const role = { role: 'studio', audience: 'outside' as const, defaultAssistant: 'ada', allowed: ['bo', 'cy'] };
  await writePairing(fake.home, { ...role, mix: { weights, keepPerContact: false } });
  const file = await openReceptionistFile(fake.home, 'studio' as Slug);
  try {
    const pick = (allowed: string[]) =>
      assistantForCall(fake.home, 'studio', { defaultAssistant: allowed[0] as string, allowed }, { picks: file.store });
    const seen = new Set<string | undefined>();
    for (let i = 0; i < 30; i += 1) seen.add((await pick(['ada', 'bo']))?.assistant.slug);
    expect([...seen].sort()).toEqual(['ada', 'bo']);
    expect((await pick(['bo']))?.assistant.slug).toBe('bo');
    expect(['ada', 'bo', 'cy']).toContain((await pick(['gone']))?.assistant.slug);
  } finally {
    await file.close();
  }
}, 60_000);

it('reads the called number of every phone company', () => {
  const read = (body: string) => calledNumber(Buffer.from(body));
  expect(read('CallSid=x&To=%2B14155550100&From=anonymous')).toBe('+14155550100');
  expect(read('CallUUID=x&To=14155550100')).toBe('+14155550100');
  expect(read(JSON.stringify({ eventType: 'initiate', to: '+14155550100' }))).toBe('+14155550100');
  expect(read(JSON.stringify({ call: { to: { phone: { number: '+14155550100' } } } }))).toBe('+14155550100');
  for (const body of ['', '{', 'To=sip:x', '{"to":{"a":1}}']) expect(read(body)).toBeUndefined();
});

it('imports a wizard number exactly once and preserves its original webhook', async () => {
  const fake = fakeInstall();
  install = fake;
  expect((await fake.run(['init', '--answers', fake.answersFile()])).exitCode).toBe(0);
  const system = await openSystemStore(fake.home);
  const row = (await system.listReceptionists())[0];
  if (!row) throw new Error('Expected legacy receptionist');
  const before = await system.ensureRouteBinding({
    receptionistId: row.id,
    adapterId: 'channel.phone-twilio',
    routeId: newRouteId(),
  });
  await system.close();
  await importLines(fake.home);
  await importLines(fake.home);
  const entries = await lines(fake.home);
  expect(entries).toHaveLength(1);
  expect(entries[0]?.route).toBe(before.routeId);
});
