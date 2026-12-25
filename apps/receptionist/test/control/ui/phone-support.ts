// The fake phone company for the phone line route (PANT-3453): it stands behind the real phone setup, so the price
// check and the one-number rule are the ones `cardea` runs. Shared by the route tests and the page's contract test.
import type { FastifyInstance } from 'fastify';
import { cliServices } from '../../../src/cli/services.js';
import type { NumberOffer, NumbersAdapter, OwnedNumber } from '../../../src/contracts/numbers.js';
import type { HomeRuntime } from '../../../src/core/adapters.js';
import type { LiveCallsAccess } from '../../../src/events/live-calls.js';
import type { HomePath } from '../../../src/home/resolve.js';
import { createPhoneSetup } from '../../../src/phone/setup.js';
import { createSettingsChooser } from '../../../src/settings/service.js';
import { captureLogger } from '../../http/support.js';
import { uiServer } from './support.js';

export const GOOD = 'KEY0SENTINEL0GOOD0000000000000000';
export const WRONG = 'KEY0SENTINEL0WRONG000000000000000';
export const OWNED = '+12025550101';
export const OFFERED = '+12025550142';
export const DEAR = '+12025550177';

/** Telnyx's balance page: it knows one key only, as the real one does. */
export const provider: typeof globalThis.fetch = async (_url, init) => {
  const auth = new Headers(init?.headers).get('authorization');
  return new Response('{}', { status: auth === `Bearer ${GOOD}` ? 200 : 401 });
};

/** A phone company with one number the account owns and two on offer; `price` moves the cheap one's price. */
export function fakeCompany() {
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

export function phoneServer(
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
