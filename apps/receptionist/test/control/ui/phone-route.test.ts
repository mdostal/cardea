// PANT-3453 (D110): a signed-in person gets the phone number in the browser: the phone company and its keys, a
// number from the list, one purchase, a restart, and the calls reach this machine. Nobody else can do any of it:
// not the operator token, a page of another origin, or a session for another receptionist. The fake Twilio wire
// stands in for the phone company; the service, its settings and its tunnel hook are the real ones.
import { afterEach, expect, it } from 'vitest';
import { writePairing } from '../../../src/assistants/store.js';
import { cliServices } from '../../../src/cli/services.js';
import { PHONE_ROUTE } from '../../../src/control/ui/phone-route.js';
import type { LiveCallsAccess } from '../../../src/events/live-calls.js';
import type { PhoneLineServices } from '../../../src/operations/types.js';
import { changeLine, importLines, lines } from '../../../src/phone/lines.js';
import { newRouteId } from '../../../src/public/route-id.js';
import { openSystemStore } from '../../../src/store/system-store.js';
import { selfRestart } from '../../../src/where/self-restart.js';
import { FakeCarrier, TEST_PUBLIC_URL } from '../../support/fake-carrier.js';
import { loopbackTransport } from '../../support/fake-carrier-net.js';
import { type FakeInstall, fakeInstall } from '../../support/fake-providers.js';
import { fictionalNumbers, SENTINEL_SID, SENTINEL_TOKEN } from '../../support/fake-twilio-http.js';
import { initialised, operatorTokenOf, SAME_ORIGIN, signIn, uiServer } from './support.js';

const NUMBER = fictionalNumbers()[1] as string;
const KEYS = { ACCOUNT_SID: SENTINEL_SID, AUTH_TOKEN: SENTINEL_TOKEN };

/** The company's account page: it knows one token only. */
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
  expect((await post({ buy: '+14155559999' })).status).toBe(400);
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

  // A second number is refused before the company is asked for one.
  await post({ look: {} });
  const other = fictionalNumbers()[2] as string;
  expect((await post({ buy: other })).json.error.message).toMatch(/already has the number/);
  expect(fake.twilio.calls('incoming.create')).toHaveLength(1);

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
  expect(ran.at(-1)).toBe('systemctl --user --no-block restart cardea.service');
});

it('keeps two lines on one account, moves just one and refuses an inside role', async () => {
  const { fake, must } = await made();
  const post = await running(fake, must);
  await post({ company: 'twilio', keys: KEYS });
  await post({ look: {} });
  expect((await post({ buy: NUMBER })).status).toBe(200);
  const second = fictionalNumbers()[2] as string;
  await post({ look: {} });
  const result = await post({ buy: second, additional: true });
  expect(result.status, result.text).toBe(200);
  expect((await post({ buy: second, additional: true })).status).toBe(400);
  expect(fake.twilio.calls('incoming.create')).toHaveLength(2);
  expect((await lines(fake.home)).map((l) => l.target)).toEqual(['studio', 'studio']);
  const next = { target: 'annex', assistant: 'annex', allowed: [], label: 'Sales' };
  const can = () => true;
  await writePairing(fake.home, { role: 'annex', audience: 'inside', defaultAssistant: 'annex', allowed: [] });
  await expect(changeLine(fake.home, second, can, next)).rejects.toThrow(/inside/);
  await writePairing(fake.home, { role: 'annex', audience: 'outside', defaultAssistant: 'annex', allowed: [] });
  await expect(changeLine(fake.home, second, (s) => s === 'annex', next)).rejects.toThrow(/unavailable/);
  await expect(changeLine(fake.home, second, can, { ...next, assistant: 'studio' })).rejects.toThrow(/allowed/);
  await must('numbers', 'assign', second, 'annex', 'annex', '--label', 'Sales', '--yes');
  await fake.started.splice(0).at(-1)?.close();
  await running(fake, must);
  const registered = await lines(fake.home);
  expect(registered.map((l) => l.target)).toEqual(['studio', 'annex']);
  expect(new Set(registered.map((l) => l.route)).size).toBe(2);
  expect(await must('numbers', 'list')).toContain('Sales');
  const routeId = registered[1]?.route as string;
  expect(fake.twilio.voiceUrl(second)).toContain(routeId);
  const transport = loopbackTransport(fake.started.at(-1)?.publicUrl ?? '');
  try {
    const carrier = new FakeCarrier({ transport, routeId, token: SENTINEL_TOKEN });
    expect((await carrier.call({ to: NUMBER })).answer.status).toBe(403);
    expect((await carrier.call({ to: second, send: { signature: null } })).answer.status).toBe(403);
    expect((await carrier.call({ to: second })).answer.status).toBe(200);
  } finally {
    await transport.close();
  }
  await changeLine(fake.home, NUMBER, can);
  await importLines(fake.home);
  expect((await lines(fake.home)).map((l) => l.number)).toEqual([second]);
}, 120000);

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
