// J3.72: Cardea was not running when meetings began: one is still worth joining, one is not.
import { describe, expect, it } from 'vitest';
import { invite } from '../support/calendar-double.js';
import { inviteRig } from './invite-rig.js';
import { MINUTE, NOON } from './store-rig.js';

describe('after a pause (J3.72)', () => {
  it('late join within the limit', async () => {
    const rig = await inviteRig();
    rig.calendar.events = [
      invite(NOON + 30 * MINUTE, { uid: 'early@example.com' }),
      invite(NOON + 87 * MINUTE, { uid: 'late@example.com' }),
    ];
    await rig.read();
    rig.at(90);
    await rig.look();
    expect(rig.joins.map(({ eventUid }) => eventUid)).toEqual(['late@example.com']);
    expect(await rig.states()).toEqual([
      ['missed', 'too_late'],
      ['joining', null],
    ]);
    expect(rig.published().at(-1)).toEqual(['missed', 'too_late']);
  });

  it('with no time to be late it is still joined at its start', async () => {
    const rig = await inviteRig({ meetings: { join_before_seconds: 0, late_join_minutes: 0 } });
    rig.calendar.events = [invite(NOON + 30 * MINUTE)];
    await rig.read();
    rig.at(30 + 4 / 60);
    await rig.look();
    expect(rig.joins).toHaveLength(1);
  });

  it('the limits are asked again at the door', async () => {
    const rig = await inviteRig();
    const on = (n: number) => invite(NOON + (30 + n * 40) * MINUTE, { uid: `event-${n}@example.com` });
    rig.calendar.events = [on(0), on(1), on(2)];
    await rig.read();
    rig.at(30);
    await rig.look();
    await rig.store.move(rig.joins[0]?.id as string, 'ended', { reason: 'outcome' });
    // Changed while the calendar does not answer, so no read decides about it before the start.
    rig.set({ max_joins_per_day: 1 });
    rig.at(70);
    await rig.look();
    rig.set({ max_joins_per_day: 8, joiners: [] });
    rig.at(110);
    await rig.look();
    expect(rig.joins).toHaveLength(1);
    expect(await rig.states()).toEqual([
      ['ended', 'outcome'],
      ['missed', 'daily_cap'],
      ['skipped', 'no_way_in'],
    ]);
  });
});
