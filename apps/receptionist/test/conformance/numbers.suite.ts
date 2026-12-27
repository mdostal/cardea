// The numbers conformance suite (s1-numbers-twilio, D24, D25): the one suite every numbers adapter must
// pass. It is written before the contract freezes and runs against two adapters today (Twilio over the
// fake HTTP client, and the in-memory fake); later carriers run it unchanged.

import { defineConformance, type Harness } from '@cardea/conversation/testing';
import type { expect } from 'vitest';
import { NUMBERS_SEARCH_CAP, type NumbersAdapter, NumbersError } from '../../src/contracts/numbers.js';

const E164 = /^\+[1-9]\d{1,14}$/;
const VOICE_URL = 'https://cardea.example.com/hooks/voice';
const STATUS_URL = 'https://cardea.example.com/hooks/status';

async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return undefined;
}

export const numbersConformance = defineConformance('numbers', (adapter, h: Harness<typeof expect>) => {
  const numbers = async () => (await adapter()) as NumbersAdapter;

  h.it('connect reports a label and whether the account is a trial', async () => {
    const result = await (await numbers()).connect();
    h.expect(typeof result.accountLabel).toBe('string');
    h.expect(result.accountLabel.length).toBeGreaterThan(0);
    h.expect(typeof result.trial).toBe('boolean');
  });

  h.it('search returns voice offers in E.164, capped', async () => {
    const { offers } = await (await numbers()).search({ country: 'US', limit: 50 });
    h.expect(offers.length).toBeGreaterThan(0);
    h.expect(offers.length).toBeLessThanOrEqual(NUMBERS_SEARCH_CAP);
    h.expect(new Set(offers.map((o) => o.offerId)).size).toBe(offers.length);
    for (const offer of offers) {
      h.expect(offer.e164).toMatch(E164);
      h.expect(offer.capabilities.voice).toBe(true);
      if (offer.monthlyPrice) h.expect(offer.monthlyPrice.amount).toMatch(/^\d+(\.\d+)?$/);
    }
    h.expect((await (await numbers()).search({ country: 'US', limit: 3 })).offers.length).toBeLessThanOrEqual(3);
  });

  h.it('declares its filters and refuses the ones it does not have', async () => {
    const n = await numbers();
    for (const country of ['US', 'DE']) {
      const can = n.filters(country);
      const asks = [
        [can.areaCode, { areaCode: '415' }],
        [can.town, { town: 'Example City', ...(can.region ? { region: 'CA' } : {}) }],
        [can.region, { region: 'CA' }],
        [can.digits, { contains: '555' }],
        [can.tollFree, { tollFree: true }],
      ] as const;
      for (const [supported, ask] of asks) {
        if (supported) continue;
        const refused = await rejection(() => n.search({ country, limit: 1, ...ask }));
        h.expect((refused as NumbersError | undefined)?.kind).toBe('invalid');
      }
    }
  });

  h.it('buy refuses without the typed number and buys with it', async () => {
    const n = await numbers();
    const [offer] = (await n.search({ country: 'US', limit: 2 })).offers;
    if (!offer) throw new Error('no offer');
    const before = await n.list();
    const other = offer.e164.replace(/\d$/, (d) => String((Number(d) + 1) % 10));
    const wrong = await rejection(() => n.buy(offer.offerId, { e164: other }));
    h.expect(wrong).toBeInstanceOf(NumbersError);
    h.expect((wrong as NumbersError).kind).toBe('confirmation');
    const none = await rejection(() => n.buy(offer.offerId, undefined as never));
    h.expect((none as NumbersError).kind).toBe('confirmation');
    h.expect(await n.list()).toEqual(before);

    const bought = await n.buy(offer.offerId, { e164: offer.e164 });
    h.expect(bought.e164).toBe(offer.e164);
    h.expect((await n.list()).map((o) => o.numberId)).toContain(bought.numberId);
  });

  h.it('bind sets the voice URL and is repeatable', async () => {
    const n = await numbers();
    const [offer] = (await n.search({ country: 'US', limit: 1 })).offers;
    if (!offer) throw new Error('no offer');
    const bought = await n.buy(offer.offerId, { e164: offer.e164 });
    await n.bind(bought.numberId, { voiceUrl: VOICE_URL, statusUrl: STATUS_URL });
    await n.bind(bought.numberId, { voiceUrl: VOICE_URL, statusUrl: STATUS_URL });
    const listed = (await n.list()).find((o) => o.numberId === bought.numberId);
    h.expect(listed?.boundTo).toBe(VOICE_URL);
  });

  h.it('bind on an unknown number is a named not_found error', async () => {
    const error = await rejection(async () =>
      (await numbers()).bind('PN99999999999999999999999999999999', { voiceUrl: VOICE_URL }),
    );
    h.expect(error).toBeInstanceOf(NumbersError);
    h.expect((error as NumbersError).kind).toBe('not_found');
  });
});
