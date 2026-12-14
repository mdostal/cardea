// J3.69: the calendar moves, cancels and drops meetings, and the store follows; a read that says it left
// something out cancels nothing.
import { describe, expect, it } from 'vitest';
import { invite, moved } from '../support/calendar-double.js';
import { inviteRig } from './invite-rig.js';
import { MINUTE, NOON } from './store-rig.js';

const DAY = 24 * 60;
const START = NOON + 30 * MINUTE;

describe('what the calendar changes (J3.69)', () => {
  it('moved, cancelled and vanished meetings', async () => {
    const rig = await inviteRig();
    const one = (n: number) => invite(START + n * 60 * MINUTE, { uid: `event-${n}@example.com` });
    const [stays, later, off, gone] = [one(0), one(1), one(2), one(3)] as const;
    rig.calendar.events = [stays, later, off, gone];
    await rig.read();
    expect(await rig.states()).toEqual(Array(4).fill(['scheduled', 'trusted_organiser']));
    rig.events.length = 0;

    // A read that left something out concludes nothing from what is missing.
    rig.calendar.complete = false;
    rig.calendar.events = [stays, moved(later, START + 75 * MINUTE), { ...off, status: 'cancelled', sequence: 1 }];
    expect(await rig.read()).toMatchObject({ complete: false, changed: 2, counts: { scheduled: 2, cancelled: 1 } });
    expect(await rig.states()).toEqual([
      ['scheduled', 'trusted_organiser'],
      ['scheduled', 'trusted_organiser'],
      ['cancelled', 'cancelled'],
      ['scheduled', 'trusted_organiser'],
    ]);
    rig.calendar.complete = true;
    expect(await rig.read()).toMatchObject({ changed: 1, counts: { scheduled: 2, cancelled: 2 } });
    expect((await rig.states()).map(([state]) => state)).toEqual(['scheduled', 'scheduled', 'cancelled', 'cancelled']);
    expect(rig.published()).toEqual([
      ['scheduled', 'trusted_organiser'],
      ['cancelled', 'cancelled'],
      ['cancelled', 'cancelled'],
    ]);

    // The moved one is joined at its new time, and not at the old one.
    for (const minutes of [30, 90, 150, 210]) {
      rig.at(minutes);
      await rig.look();
      if (minutes === 90) expect(rig.joins.map(({ eventUid }) => eventUid)).toEqual([stays.uid]);
      for (const { id } of rig.joins) {
        if ((await rig.store.get(id))?.state === 'joining') await rig.store.move(id, 'ended', { reason: 'outcome' });
      }
      if (minutes !== 90) continue;
      rig.at(105);
      await rig.look();
    }
    expect(rig.joins.map(({ eventUid }) => eventUid)).toEqual([stays.uid, later.uid]);
  });

  it('a meeting in progress is not cut off by the calendar', async () => {
    const rig = await inviteRig();
    const event = invite(START);
    rig.calendar.events = [event];
    await rig.read();
    rig.at(30);
    await rig.look();
    const id = rig.joins[0]?.id as string;
    await rig.store.move(id, 'in_meeting', { joinerId: 'channel.test-meet' });
    rig.calendar.events = [{ ...event, status: 'cancelled', sequence: 1 }];
    await rig.read();
    expect(await rig.states()).toEqual([['in_meeting', null]]);
    rig.calendar.events = [];
    await rig.read();
    expect(await rig.states()).toEqual([['in_meeting', null]]);
  });

  it('a cancelled meeting that is back, and a missed one that was moved, are decided as new', async () => {
    const rig = await inviteRig();
    const event = invite(START);
    rig.calendar.events = [event];
    await rig.read();
    // Moved beyond the window: gone from here, and back when its day comes near.
    rig.calendar.events = [moved(event, START + 20 * DAY * MINUTE)];
    await rig.read();
    expect(await rig.states()).toEqual([['cancelled', 'cancelled']]);
    expect(await rig.store.target((await rig.all())[0]?.id as string)).toBeUndefined();
    rig.at(15 * DAY);
    await rig.read();
    expect(await rig.states()).toEqual([['scheduled', 'trusted_organiser']]);
    expect(await rig.store.target((await rig.all())[0]?.id as string)).toBeDefined();

    // Cardea was off when it began; the organiser then moves it to the afternoon.
    rig.at(20 * DAY + 90);
    await rig.look();
    expect(await rig.states()).toEqual([['missed', 'too_late']]);
    rig.calendar.events = [{ ...moved(event, START + (20 * DAY + 120) * MINUTE), sequence: 2 }];
    await rig.read();
    expect(await rig.states()).toEqual([['scheduled', 'trusted_organiser']]);
    expect(rig.joins).toEqual([]);
  });
});
