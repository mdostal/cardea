// J3.14 (j3-invite-parser): only ordinary numbers in allowed countries are called.
import { describe, expect, it } from 'vitest';
import { allowed, NUMBER_REFUSALS } from '../../../src/meetings/invite/number-policy.js';

describe('J3.14 number policy', () => {
  it('only ordinary numbers in allowed countries', () => {
    const countries = ['US'];
    // A US geographic number in the fictional range.
    expect(allowed('+16465550100', countries)).toEqual({ allowed: true, country: 'US' });

    const refusals: Array<[string, string]> = [
      ['+19005550123', 'premium_rate'], // US premium rate (900)
      ['+33810123456', 'shared_cost'], // shared cost (FR 0810)
      ['+442079460000', 'country_not_allowed'], // GB geographic, fictional range
      ['not a number', 'not_a_number'],
      ['', 'not_a_number'],
      ['+1 646 555 0100', 'not_a_number'], // not E.164 as written
      ['+1646555010099999', 'not_a_number'],
      ['+10005550100', 'not_a_number'],
    ];
    for (const [e164, reason] of refusals) {
      const decision = allowed(e164, countries);
      expect(decision, e164).toEqual({ allowed: false, reason });
      if (!decision.allowed) expect(NUMBER_REFUSALS).toContain(decision.reason);
    }
    // An empty list allows nothing; a premium number stays refused in its own country's list.
    expect(allowed('+16465550100', [])).toEqual({ allowed: false, reason: 'country_not_allowed' });
    expect(allowed('+19005550123', ['US'])).toEqual({ allowed: false, reason: 'premium_rate' });
    expect(allowed('+33810123456', ['FR'])).toEqual({ allowed: false, reason: 'shared_cost' });
  });
});
