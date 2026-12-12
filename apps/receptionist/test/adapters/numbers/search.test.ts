// S1.79: offers are mapped to NumberOffer, capped at 10, and searched with the voice filter.
import { describe, expect, it } from 'vitest';
import { fictionalNumbers } from '../../support/fake-twilio-http.js';
import { twilioOverFake } from './helpers.js';

describe('numbers.twilio search', () => {
  it('offers are mapped and capped', async () => {
    const available = fictionalNumbers(20, '415');
    const { http, numbers } = twilioOverFake({ available, localPrice: '1.15' });
    const offers = await numbers.search({ country: 'US', areaCode: '415', limit: 50 });

    expect(offers).toHaveLength(10);
    expect(offers[0]).toEqual({
      offerId: available[0],
      e164: available[0],
      locality: 'Example City',
      monthlyPrice: { amount: '1.15', currency: 'USD' },
      capabilities: { voice: true },
    });
    const [request] = http.calls('available');
    expect(request?.path).toMatch(/\/AvailablePhoneNumbers\/US\/Local\.json$/);
    expect(request?.params).toMatchObject({ VoiceEnabled: 'true', AreaCode: 415 });
    expect(Number(request?.params.PageSize)).toBeLessThanOrEqual(10);
  });

  it('drops numbers without voice and omits the price when the carrier gives none', async () => {
    const available = fictionalNumbers(3);
    const { numbers } = twilioOverFake({ available, noVoice: [available[1] as string], localPrice: null });
    const offers = await numbers.search({ country: 'us', limit: 5 });
    expect(offers.map((o) => o.e164)).toEqual([available[0], available[2]]);
    for (const offer of offers) expect(offer.monthlyPrice).toBeUndefined();
  });
});
