// J3.32: the limits are checked before trust, whatever `auto_join` says.
import { describe, expect, it } from 'vitest';
import { decide, type PolicyDay, type PolicyInvitation, wayInOf } from '../../src/meetings/policy.js';
import { AUTO_JOIN, meetingsOf } from '../../src/settings/schema.js';
import { EMPTY_DAY, invitation, MINUTE, NOON, TRUSTED } from './store-rig.js';

const settings = { ...meetingsOf({}), trusted_organisers: [TRUSTED] };
const at = (from: number, until: number): PolicyDay => ({
  joins: 1,
  taken: [{ startsAt: NOON + from * MINUTE, endsAt: NOON + until * MINUTE }],
});

describe('limits (J3.32)', () => {
  it('limits win over trust', () => {
    const full: PolicyDay = { joins: settings.max_joins_per_day, taken: [] };
    const cases: [Partial<PolicyInvitation>, PolicyDay, number, 'skip' | 'hold', string][] = [
      [{ wayIn: 'no_way_in' }, EMPTY_DAY, NOON, 'skip', 'no_way_in'],
      [{ wayIn: 'number_not_allowed' }, EMPTY_DAY, NOON, 'skip', 'number_not_allowed'],
      [{}, at(0, 31), NOON, 'skip', 'busy'],
      [{}, at(59, 90), NOON, 'skip', 'busy'],
      [{}, at(40, 50), NOON, 'skip', 'busy'],
      [{}, EMPTY_DAY, NOON + (30 + settings.late_join_minutes) * MINUTE + 1, 'skip', 'too_late'],
      [{ cancelled: true }, EMPTY_DAY, NOON, 'skip', 'cancelled'],
      [{}, full, NOON, 'hold', 'daily_cap'],
      // What can never be joined is named before a day that is full.
      [{ wayIn: 'no_way_in' }, full, NOON, 'skip', 'no_way_in'],
    ];
    for (const [change, day, now, act, reason] of cases) {
      for (const auto_join of AUTO_JOIN) {
        expect(decide(invitation(change), { ...settings, auto_join }, day, now), reason).toEqual({ act, reason });
      }
    }
  });

  it('the edges still join', () => {
    const late = NOON + (30 + settings.late_join_minutes) * MINUTE;
    expect(decide(invitation(), settings, EMPTY_DAY, late).act).toBe('join');
    // Back to back is not an overlap.
    expect(decide(invitation(), settings, at(0, 30), NOON).act).toBe('join');
    expect(decide(invitation(), settings, at(60, 90), NOON).act).toBe('join');
    const almost = { joins: settings.max_joins_per_day - 1, taken: [] };
    expect(decide(invitation(), settings, almost, NOON).act).toBe('join');
    // A meeting shorter than the late limit is over before the limit is.
    const short = invitation({ endsAt: NOON + 33 * MINUTE });
    expect(decide(short, settings, EMPTY_DAY, NOON + 33 * MINUTE)).toEqual({ act: 'skip', reason: 'too_late' });
  });

  it('a way in counts only when this receptionist has a joiner for it', () => {
    const link = { link: {} };
    const refused = { reason: 'number_not_allowed' as const };
    expect(wayInOf(link, { link: true, dialIn: false })).toBe('usable');
    expect(wayInOf(link, { link: false, dialIn: true })).toBe('no_way_in');
    expect(wayInOf({ ...link, dialIn: {} }, { link: false, dialIn: true })).toBe('usable');
    expect(wayInOf(refused, { link: false, dialIn: true })).toBe('number_not_allowed');
    // A refused number beside a link: the link is used when there is a joiner for it.
    expect(wayInOf({ ...link, ...refused }, { link: true, dialIn: true })).toBe('usable');
    expect(wayInOf({ ...link, ...refused }, { link: false, dialIn: true })).toBe('number_not_allowed');
  });
});
