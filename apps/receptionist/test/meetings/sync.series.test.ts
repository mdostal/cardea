// J3.138: a series is as many meetings as it has occurrences, each with its own start, state and decision.
import { describe, expect, it } from 'vitest';
import { HOST, invite, moved, STRANGER } from '../support/calendar-double.js';
import { inviteRig } from './invite-rig.js';
import { MINUTE, NOON } from './store-rig.js';

const DAY = 24 * 60;

describe('a daily series (J3.138)', () => {
  it('a series is many meetings', async () => {
    const rig = await inviteRig();
    const on = (day: number, change = {}) => invite(NOON + (day * DAY + 30) * MINUTE, change);
    // Monday's is moved by an hour, Tuesday's is off, Wednesday's comes from somebody else, so it waits.
    const series = [
      on(0),
      moved(on(1), NOON + (DAY + 90) * MINUTE),
      on(2, { status: 'cancelled' }),
      on(3, { organiser: { address: STRANGER } }),
      on(4),
    ];
    rig.calendar.events = [on(0), on(1), on(2), on(3, { organiser: { address: STRANGER } }), on(4)];
    await rig.read();
    const states = async () => (await rig.states()).map(([state]) => state);
    expect(await states()).toEqual(['scheduled', 'scheduled', 'scheduled', 'held', 'scheduled']);
    rig.calendar.events = series;
    await rig.read();
    expect(await states()).toEqual(['scheduled', 'scheduled', 'cancelled', 'held', 'scheduled']);
    const [, , , held] = await rig.all();
    await rig.store.move(held?.id as string, 'scheduled', { reason: 'operator' });

    /** When each was joined, in minutes after the rig's noon. */
    const joined: number[] = [];
    for (let minutes = 1; minutes < 4 * DAY; minutes += 1) {
      const time = minutes % DAY;
      if (time > 100) continue;
      rig.at(minutes);
      if (time % 10 === 0) await rig.read();
      const before = rig.joins.length;
      await rig.look();
      if (rig.joins.length === before) continue;
      joined.push(minutes);
      const id = rig.joins.at(-1)?.id as string;
      await rig.store.move(id, 'in_meeting', { joinerId: 'channel.test-meet' });
      await rig.store.move(id, 'ended', { reason: 'outcome' });
    }
    expect(joined).toEqual([30, DAY + 90, 3 * DAY + 30]);
    expect(await states()).toEqual(['ended', 'ended', 'cancelled', 'ended', 'scheduled']);
    const rows = await rig.all();
    expect(new Set(rows.map(({ eventUid }) => eventUid)).size).toBe(1);
    expect(rows.map(({ organiser }) => organiser)).toEqual([HOST, HOST, HOST, STRANGER, HOST]);
    expect(new Set(rig.joins.map(({ id }) => id)).size).toBe(3);
  });
});
