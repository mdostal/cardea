// PANT-3453 (D110): Settings > Phone line. A signed-in person picks the phone company, pastes its keys, picks a
// number the account has or one on offer with its monthly price, buys it in its own step and restarts Cardea.
// Nobody else can: not the operator token, another origin, or a session for another receptionist. Nothing is
// bought unless the Buy step names the number and the price the page showed; a receptionist gets one number; an
// inside role gets none; a key is in no answer or log line. The fake phone company stands in for the carrier,
// behind the real phone setup, so the price check and the one-number rule are the ones `cardea` runs.
import { secretKey } from '@cardea/conversation';
import type { FastifyInstance } from 'fastify';
import { expect, it } from 'vitest';
import { createLocalSecretBackend } from '../../../src/adapters/secrets-local.js';
import { cliServices } from '../../../src/cli/services.js';
import type { NumberOffer, NumbersAdapter, OwnedNumber } from '../../../src/contracts/numbers.js';
import { PHONE_ROUTE } from '../../../src/control/ui/phone-route.js';
import type { HomeRuntime } from '../../../src/core/adapters.js';
import type { LiveCallsAccess } from '../../../src/events/live-calls.js';
import type { HomePath } from '../../../src/home/resolve.js';
import { createPhoneSetup } from '../../../src/phone/setup.js';
import { createSettingsChooser, receptionistSettings } from '../../../src/settings/service.js';
import type { Slug } from '../../../src/store/slug.js';
import { cardeaWith } from '../../cli/helpers.js';
import { captureLogger } from '../../http/support.js';
import { exchange, initialised, operatorTokenOf, pair, SAME_ORIGIN, signIn, uiServer } from './support.js';

const GOOD = 'KEY0SENTINEL0GOOD0000000000000000';
const WRONG = 'KEY0SENTINEL0WRONG000000000000000';
const OWNED = '+12025550101';
const OFFERED = '+12025550142';
const DEAR = '+12025550177';

/** Telnyx's balance page: it knows one key only, as the real one does. */
const provider: typeof globalThis.fetch = async (_url, init) => {
  const auth = new Headers(init?.headers).get('authorization');
  return new Response('{}', { status: auth === `Bearer ${GOOD}` ? 200 : 401 });
};

/** A phone company with one number the account owns and two on offer; `price` moves the cheap one's price. */
function fakeCompany() {
  const bought: string[] = [];
  const state = { price: '1.00' };
  const offers = (): NumberOffer[] => [
    {
      offerId: 'offer-1',
      e164: OFFERED,
      locality: 'Washington',
      monthlyPrice: { amount: state.price, currency: 'USD' },
      capabilities: { voice: true, sms: false },
    } as NumberOffer,
    {
      offerId: 'offer-2',
      e164: DEAR,
      monthlyPrice: { amount: '9.00', currency: 'USD' },
      capabilities: { voice: true, sms: false },
    } as NumberOffer,
  ];
  const owned: OwnedNumber[] = [{ numberId: 'owned-1', e164: OWNED } as OwnedNumber];
  const numbers = {
    capabilities: {},
    connect: async () => ({ accountLabel: 'Test account', trial: false }),
    search: async (q: { contains?: string }) =>
      offers().filter((offer) => q.contains === undefined || offer.e164 === q.contains),
    buy: async (offerId: string, confirm: { e164: string }) => {
      bought.push(confirm.e164);
      const number = { numberId: `bought-${offerId}`, e164: confirm.e164 } as OwnedNumber;
      owned.push(number);
      return number;
    },
    list: async () => [...owned],
    bind: async () => {},
  } as unknown as NumbersAdapter;
  const services = cliServices();
  const phone = createPhoneSetup({
    open: (home) => {
      const chooser = createSettingsChooser(home);
      return {
        resolver: { get: async () => ({ ok: true, instance: numbers }) },
        choose: (slug: string, capability: string) => chooser.choose(slug, capability),
        close: () => chooser.close(),
      } as unknown as HomeRuntime;
    },
    async patchAdapter(home, { slug, capability, patch }, by) {
      const chooser = createSettingsChooser(home);
      const current = await chooser.choose(slug, capability).finally(() => chooser.close());
      if (current === null || current === undefined) throw new Error(`no ${capability} adapter`);
      const settings = { ...((current.settings ?? {}) as Record<string, unknown>), ...patch };
      const result = await services.setAdapter(home, { slug, capability, adapter: current.adapterId, settings }, by);
      if (!result.ok) throw new Error(result.reason);
    },
    async setInstall() {},
  });
  return { bought, state, phone, services };
}

function phoneServer(
  home: HomePath,
  opts: { live?: number; restart?: () => void } = {},
): { app: FastifyInstance; company: ReturnType<typeof fakeCompany>; lines: unknown[]; restarts: number[] } {
  const company = fakeCompany();
  const restarts: number[] = [];
  const { log, lines } = captureLogger();
  const live = { list: () => Array.from({ length: opts.live ?? 0 }, () => ({})) } as unknown as LiveCallsAccess;
  const app = uiServer(home, {
    log,
    fetch: provider,
    services: {
      ...company.services,
      phoneNumbers: {
        search: (h, s, q) => company.phone.search(h, s, q),
        buy: (h, s, wanted, by) => company.phone.buy(h, s, wanted, by),
        owned: (h, s) => company.phone.owned(h, s),
        bind: async () => ({ e164: OWNED, bound: 'at_start' }),
      },
      liveCalls: async () => live,
      restartService: async () => {
        restarts.push(Date.now());
        return { restarted: true };
      },
    },
  });
  return { app, company, lines, restarts };
}

const poster =
  (app: FastifyInstance) =>
  (bearer: string, payload: unknown, origin: string = SAME_ORIGIN.origin) =>
    app.inject({
      method: 'POST',
      url: PHONE_ROUTE,
      headers: { ...SAME_ORIGIN, origin, authorization: `Bearer ${bearer}` },
      payload: payload as object,
    });

const numbersOf = async (home: HomePath, slug: string) => {
  const read = await receptionistSettings(home, slug as Slug);
  if (!read.ok) throw new Error(read.reason);
  return read.settings.document.adapters;
};

it('a signed-in person sets up a phone line: company, keys, a number with its price, Buy, restart', async () => {
  const home = await initialised();
  const { app, company, lines, restarts } = phoneServer(home);
  const post = poster(app);
  const { token } = await signIn(app, home);

  const look = await post(token, { step: 'look', receptionist: 'studio' });
  expect(look.statusCode, look.body).toBe(200);
  expect(look.json()).toMatchObject({ inside: false, carrier: null, number: null, can_restart: true });
  const carriers = look.json().carriers as { id: string; name: string; keys: { name: string }[] }[];
  expect(carriers.map((one) => one.id)).toEqual(expect.arrayContaining(['telnyx', 'twilio', 'plivo']));
  expect(carriers.map((one) => one.id)).not.toContain('sip-trunk');
  expect(carriers.find((one) => one.id === 'telnyx')?.keys.map((key) => key.name)).toEqual(['API_KEY']);

  // Numbers wait for a company and its keys.
  expect((await post(token, { step: 'numbers', receptionist: 'studio', country: 'US' })).statusCode).toBe(400);

  // A wrong key: refused in plain words, nothing chosen or stored.
  const wrong = await post(token, {
    step: 'carrier',
    receptionist: 'studio',
    carrier: 'telnyx',
    keys: { API_KEY: WRONG },
  });
  expect(wrong.statusCode).toBe(400);
  expect(wrong.json().error.message).toMatch(/Telnyx/);
  expect((await numbersOf(home, 'studio')).numbers ?? null).toBeNull();

  const chose = await post(token, {
    step: 'carrier',
    receptionist: 'studio',
    carrier: 'telnyx',
    keys: { API_KEY: GOOD },
  });
  expect(chose.statusCode, chose.body).toBe(200);
  expect(chose.json()).toEqual({ carrier: 'telnyx', stored: true, checked: true });
  const adapters = await numbersOf(home, 'studio');
  expect(adapters.numbers?.id).toBe('numbers.telnyx');
  expect(adapters.channel?.id).toBe('channel.phone-telnyx');
  expect(adapters.voice_runtime?.id).toBeDefined();
  const secrets = createLocalSecretBackend({ home, env: {} });
  expect(await secrets.read(secretKey('studio', 'numbers.telnyx', 'API_KEY'))).toBe(GOOD);

  // The list: the number the account has, and those on offer with their monthly price.
  const listed = await post(token, { step: 'numbers', receptionist: 'studio', country: 'us' });
  expect(listed.statusCode, listed.body).toBe(200);
  expect(listed.json().owned).toEqual([{ e164: OWNED }]);
  expect(listed.json().offers).toContainEqual({
    e164: OFFERED,
    locality: 'Washington',
    monthly_price: { amount: '1.00', currency: 'USD' },
  });

  // The price moved since the page showed it: nothing is bought.
  company.state.price = '2.00';
  const buy = { step: 'buy', receptionist: 'studio', number: OFFERED, country: 'US', owned: false };
  const moved = await post(token, { ...buy, price: { amount: '1.00', currency: 'USD' } });
  expect(moved.statusCode).toBe(400);
  expect(moved.json().error.message).toMatch(/price/);
  // Nor without the price shown, nor a number "owned" that the account does not have.
  expect((await post(token, { ...buy, price: null })).statusCode).toBe(400);
  expect((await post(token, { ...buy, price: null, owned: true })).statusCode).toBe(400);
  expect((await post(token, { step: 'buy', receptionist: 'studio', number: OFFERED, country: 'US' })).statusCode).toBe(
    400,
  );
  expect(company.bought).toEqual([]);

  const paid = await post(token, { ...buy, price: { amount: '2.00', currency: 'USD' } });
  expect(paid.statusCode, paid.body).toBe(200);
  expect(paid.json()).toMatchObject({
    number: OFFERED,
    how: 'bought',
    monthly_price: { amount: '2.00', currency: 'USD' },
    next: 'restart',
  });
  expect(company.bought).toEqual([OFFERED]);
  expect((await numbersOf(home, 'studio')).numbers?.settings).toMatchObject({ e164: OFFERED });

  // One number per receptionist: pressing Buy again keeps it, another one is refused.
  const again = await post(token, { ...buy, price: { amount: '2.00', currency: 'USD' } });
  expect(again.json()).toMatchObject({ number: OFFERED, how: 'kept' });
  const second = await post(token, { ...buy, number: DEAR, price: { amount: '9.00', currency: 'USD' } });
  expect(second.statusCode).toBe(400);
  expect(company.bought).toEqual([OFFERED]);
  expect((await post(token, { step: 'look', receptionist: 'studio' })).json()).toMatchObject({
    carrier: 'telnyx',
    number: OFFERED,
    carrier_keys_missing: [],
  });

  const restarted = await post(token, { step: 'restart' });
  expect(restarted.statusCode, restarted.body).toBe(200);
  expect(restarted.json()).toEqual({ restarted: true });
  expect(restarts).toHaveLength(1);

  const everything = JSON.stringify(lines);
  for (const text of [look.body, chose.body, wrong.body, listed.body, paid.body, everything]) {
    expect(text).not.toContain(GOOD);
    expect(text).not.toContain(WRONG);
  }
});

it('a number the account already has is used, never bought', async () => {
  const home = await initialised();
  const { app, company } = phoneServer(home);
  const post = poster(app);
  const { token } = await signIn(app, home);
  await post(token, { step: 'carrier', receptionist: 'studio', carrier: 'telnyx', keys: { API_KEY: GOOD } });
  const used = await post(token, {
    step: 'buy',
    receptionist: 'studio',
    number: OWNED,
    country: 'US',
    price: null,
    owned: true,
  });
  expect(used.statusCode, used.body).toBe(200);
  expect(used.json()).toMatchObject({ number: OWNED, how: 'owned', monthly_price: null });
  expect(company.bought).toEqual([]);
});

it('nobody but the signed-in person for the receptionist can use it', async () => {
  const home = await initialised();
  const { app, company, restarts } = phoneServer(home);
  const post = poster(app);
  const { token } = await signIn(app, home);
  const steps = [
    { step: 'look', receptionist: 'studio' },
    { step: 'carrier', receptionist: 'studio', carrier: 'telnyx', keys: { API_KEY: GOOD } },
    { step: 'buy', receptionist: 'studio', number: OFFERED, country: 'US', price: null, owned: false },
    { step: 'restart' },
  ];
  const { code } = await pair(home, '--receptionist', 'annex');
  const annexOnly = (await exchange(app, { code })).json().token as string;
  for (const body of steps) {
    expect((await post(operatorTokenOf(home), body)).statusCode).toBe(403);
    expect((await post(token, body, 'https://outside.invalid')).statusCode).toBe(403);
    expect((await post(annexOnly, body)).statusCode).toBe(403);
  }
  // The operator API has no form of it: buying stays a terminal operation there.
  const api = await app.inject({
    method: 'POST',
    url: '/api/v1/operations/numbers.buy',
    headers: { authorization: `Bearer ${operatorTokenOf(home)}`, 'content-type': 'application/json' },
    payload: { slug: 'studio', number: OFFERED },
  });
  expect(api.statusCode).not.toBe(200);
  expect(company.bought).toEqual([]);
  expect(restarts).toEqual([]);
  expect((await numbersOf(home, 'studio')).numbers ?? null).toBeNull();
});

it('an inside role gets no phone line', async () => {
  const home = await initialised();
  for (const args of [
    ['assistants', 'set', 'bo', '--name', 'Bo'],
    ['roles', 'assign', 'annex', '--audience', 'inside', '--default', 'bo', '--yes'],
  ]) {
    const run = await cardeaWith({ isTerminal: true, ask: async () => 'yes' }, { CARDEA_HOME: home }, ...args);
    expect(run.exitCode, run.err).toBe(0);
  }
  const { app, company } = phoneServer(home);
  const post = poster(app);
  const { token } = await signIn(app, home);
  expect((await post(token, { step: 'look', receptionist: 'annex' })).json()).toMatchObject({ inside: true });
  const chose = await post(token, {
    step: 'carrier',
    receptionist: 'annex',
    carrier: 'telnyx',
    keys: { API_KEY: GOOD },
  });
  expect(chose.statusCode).toBe(403);
  const buy = { step: 'buy', receptionist: 'annex', number: OFFERED, country: 'US', price: null, owned: false };
  expect((await post(token, buy)).statusCode).toBe(403);
  expect(company.bought).toEqual([]);
  expect((await numbersOf(home, 'annex')).numbers ?? null).toBeNull();
});

it('a restart waits while a call is live', async () => {
  const home = await initialised();
  const { app, restarts } = phoneServer(home, { live: 1 });
  const { token } = await signIn(app, home);
  const asked = await poster(app)(token, { step: 'restart' });
  expect(asked.statusCode).toBe(200);
  expect(asked.json()).toMatchObject({ restarted: false, how: expect.stringMatching(/call is live/) });
  expect(restarts).toEqual([]);
});
