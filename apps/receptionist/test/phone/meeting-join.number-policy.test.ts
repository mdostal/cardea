// J3.44: the adapter applies the number policy itself, immediately before money is spent.
import { describe, expect, it } from 'vitest';
import { BRIDGE_NUMBER } from '../support/fake-meeting-dial.js';
import { DIGITS, dialRig, TARGET } from './meeting-rig.js';

const REFUSED = [
  ['+19005550123', 'a premium-rate number'],
  ['+448440001234', 'a shared-cost number'],
  ['+442079460123', 'a country that is not allowed'],
  ['+11115550142', 'a number that exists nowhere'],
] as const;

describe('joining a meeting by phone: the number policy (J3.44)', () => {
  it('the adapter checks the number itself', async () => {
    // The shared-cost number is refused for what it is, not for its country.
    const rig = dialRig({ meetings: { allowedCountries: ['US'] } });
    const british = dialRig({ meetings: { allowedCountries: ['GB'] } });
    for (const [e164, what] of REFUSED) {
      const target = { ...TARGET, dialIn: { e164, digits: DIGITS } };
      expect(rig.channel.canJoin(target), what).toBe(false);
      expect(await rig.join(target).done, what).toEqual({ state: 'refused', reason: 'number_not_allowed' });
    }
    const shared = { ...TARGET, dialIn: { e164: '+448440001234', digits: DIGITS } };
    expect(british.channel.canJoin(shared)).toBe(false);
    expect(await british.join(shared).done).toEqual({ state: 'refused', reason: 'number_not_allowed' });
    expect(british.channel.canJoin({ ...TARGET, dialIn: { e164: '+442079460123', digits: DIGITS } })).toBe(true);
    // No country is allowed: nothing is.
    const none = dialRig({ meetings: { allowedCountries: [] } });
    expect(none.channel.canJoin(TARGET)).toBe(false);
    expect(await none.join().done).toEqual({ state: 'refused', reason: 'number_not_allowed' });

    for (const each of [rig, british, none]) {
      expect(each.twilio.http.requests).toEqual([]);
      await each.stop();
    }
  });

  it('offers itself for a dial-in only', async () => {
    const rig = dialRig();
    expect(rig.channel.canJoin(TARGET)).toBe(true);
    const { dialIn: _gone, ...linkOnly } = { ...TARGET, link: 'https://meet.example.com/j/0000000000' };
    expect(rig.channel.canJoin(linkOnly)).toBe(false);
    expect(await rig.join(linkOnly).done).toEqual({ state: 'failed', reason: 'bad_target' });
    expect(rig.twilio.http.requests).toEqual([]);
    expect(TARGET.dialIn?.e164).toBe(BRIDGE_NUMBER);
    await rig.stop();
  });
});
