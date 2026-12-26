// S1.80: a purchase needs the typed number; refusals make no create call.
import { describe, expect, it } from 'vitest';
import { NumbersError } from '../../../src/contracts/numbers.js';
import { twilioOverFake } from './helpers.js';

describe('numbers.twilio buy', () => {
  it('purchase needs the typed number', async () => {
    const { http, numbers } = twilioOverFake();
    const [offer] = (await numbers.search({ country: 'US', limit: 1 })).offers;
    if (!offer) throw new Error('no offer');
    const wrong = offer.e164.replace(/\d$/, (d) => String((Number(d) + 1) % 10));

    await expect(numbers.buy(offer.offerId, { e164: wrong })).rejects.toMatchObject({ kind: 'confirmation' });
    await expect(numbers.buy(offer.offerId, undefined as never)).rejects.toBeInstanceOf(NumbersError);
    expect(http.calls('incoming.create')).toHaveLength(0);

    const bought = await numbers.buy(offer.offerId, { e164: offer.e164 });
    expect(http.calls('incoming.create')).toHaveLength(1);
    expect(http.calls('incoming.create')[0]?.data).toEqual({ PhoneNumber: offer.e164 });
    expect(bought.e164).toBe(offer.e164);
    expect(bought.numberId).toMatch(/^PN/);
    expect(await numbers.list()).toEqual([{ numberId: bought.numberId, e164: offer.e164 }]);
  });
});
