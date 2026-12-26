// An in-memory `NumbersAdapter` (s1-numbers-twilio): the second implementation the numbers conformance
// suite runs against, so the suite is proven against two adapters before a second carrier exists.
// Numbers use the reserved fictional 555-01xx range.

import { checkedQuery, pageBySize } from '../../src/adapters/numbers/search.js';
import { type NumberOffer, type NumbersAdapter, NumbersError, type OwnedNumber } from '../../src/contracts/numbers.js';

export interface FakeNumbersOptions {
  trial?: boolean;
  /** Offered numbers; default twenty in the fictional range. */
  offers?: readonly string[];
  monthlyPrice?: { amount: string; currency: string };
}

export interface FakeNumbers extends NumbersAdapter {
  /** How many carrier-side writes (purchases and webhook updates) happened. */
  readonly writes: { buys: number; updates: number };
}

export function createFakeNumbers(opts: FakeNumbersOptions = {}): FakeNumbers {
  const offers = opts.offers ?? Array.from({ length: 20 }, (_, i) => `+120255501${String(i).padStart(2, '0')}`);
  const owned = new Map<string, { numberId: string; e164: string; voiceUrl?: string; statusUrl?: string }>();
  const writes = { buys: 0, updates: 0 };
  let next = 1;
  return {
    writes,
    async connect() {
      return { accountLabel: `In-memory carrier (${opts.trial ? 'trial' : 'full'})`, trial: opts.trial === true };
    },
    filters: () => ({
      areaCode: true,
      town: false,
      region: false,
      townNeedsRegion: false,
      digits: true,
      tollFree: false,
    }),
    async search(query) {
      const q = checkedQuery('The fake company', this.filters, query);
      const fits = offers.filter(
        (e164) =>
          (q.exact === undefined || e164.startsWith(q.exact)) &&
          (q.digits === undefined || e164.includes(q.digits)) &&
          (q.areaCode === undefined || e164.slice(2).startsWith(q.areaCode)),
      );
      return pageBySize(q, async (size) =>
        fits.slice(0, size).map(
          (e164): NumberOffer => ({
            offerId: `offer-${e164.slice(1)}`,
            e164,
            capabilities: { voice: true },
            ...(opts.monthlyPrice ? { monthlyPrice: { ...opts.monthlyPrice } } : {}),
          }),
        ),
      );
    },
    async buy(offerId, confirm) {
      const e164 = `+${offerId.replace(/^offer-/, '')}`;
      if (!offers.includes(e164)) throw new NumbersError('not_found', 'No such offer.');
      if (confirm?.e164 !== e164) throw new NumbersError('confirmation', 'Type the offer number exactly to buy it.');
      writes.buys += 1;
      const number = { numberId: `mem-${next++}`, e164 };
      owned.set(number.numberId, number);
      return { ...number };
    },
    async list() {
      return [...owned.values()].map(
        (n): OwnedNumber => ({
          numberId: n.numberId,
          e164: n.e164,
          ...(n.voiceUrl ? { boundTo: n.voiceUrl } : {}),
        }),
      );
    },
    async bind(numberId, b) {
      const number = owned.get(numberId);
      if (!number) throw new NumbersError('not_found', 'No such number on this account.');
      if (number.voiceUrl === b.voiceUrl && (b.statusUrl === undefined || number.statusUrl === b.statusUrl)) return;
      writes.updates += 1;
      number.voiceUrl = b.voiceUrl;
      if (b.statusUrl !== undefined) number.statusUrl = b.statusUrl;
    },
  };
}
