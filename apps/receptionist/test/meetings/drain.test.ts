// J3.78: a service that is told to stop ends a read that hangs and leaves its meeting in good order; and
// a day has room for so many meetings, however much the organisers are trusted.
import { afterEach, describe, expect, it } from 'vitest';
import { invite } from '../support/calendar-double.js';
import { SLUG } from '../support/fake-providers.js';
import { inviteRig } from './invite-rig.js';
import { type CalendarHome, calendarHome } from './service-rig.js';
import { MINUTE, NOON } from './store-rig.js';

let h: CalendarHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** Far more than the stop needs, far less than the time limit of one read. */
const DRAIN_MS = 20_000;

describe('stopping, and the limit of a day (J3.78)', () => {
  it('stops cleanly, and the daily cap holds', async () => {
    h = await calendarHome();
    await h.set('meetings.listen', 'addressed');
    await h.open();
    h.calendar.events = [invite(h.in(10)), invite(h.in(50), { uid: 'event-0002@example.com' })];
    await h.pass(6 * MINUTE);
    await h.pass(3.5 * MINUTE);
    await expect
      .poll(() => h?.states())
      .toEqual([
        ['scheduled', 'trusted_organiser'],
        ['in_meeting', null],
      ]);
    await expect.poll(() => h?.media().spoken.length).toBe(1);

    h.calendar.stuck = true;
    const reads = h.calendar.reads.length;
    // Until the next reading. The people talk among themselves: a silent meeting is left after a while.
    for (let i = 0; i < 6 && h.calendar.reads.length === reads; i += 1) {
      h.media().hear('The cover comes back this week.');
      await h.pass(MINUTE);
    }
    expect(h.calendar.reads.length).toBe(reads + 1);

    const since = Date.now();
    await h.started.shift()?.close();
    expect(Date.now() - since).toBeLessThan(DRAIN_MS);
    expect(h.calendar.aborted).toBe(1);
    expect(h.media().spoken).toHaveLength(2);
    expect(h.media().spoken[1]).toContain('I am leaving the meeting now. Goodbye.');
    expect(h.link.effectiveLeaves).toBe(1);
    expect(await h.states()).toEqual([
      ['scheduled', 'trusted_organiser'],
      ['ended', 'drain'],
    ]);
    // A stop is not a broken calendar, and the record is written.
    const kept = await h.withStore(async (_meetings, store) => ({
      calls: await store.all('select meeting_id, ended_at is not null as closed from calls'),
      sync: await store.get<{ value: string }>("select value from meta where key = 'calendar_sync'"),
    }));
    expect(kept.calls).toEqual([expect.objectContaining({ closed: 1 })]);
    expect(JSON.parse(kept.sync?.value as string).failing).toBeNull();
    const left = h.clock.pending();
    await h.pass(60 * MINUTE);
    expect(left).toBe(0);
    expect(h.link.joinCalls).toBe(1);
    expect(h.printed()).not.toContain(SLUG.toUpperCase());
  });

  it('a trusted invitation above the limit of its day waits for the operator', async () => {
    const rig = await inviteRig({ meetings: { max_joins_per_day: 2 } });
    const on = (n: number, day = 0) =>
      invite(NOON + (30 + n * 60 + day * 24 * 60) * MINUTE, { uid: `event-${day}-${n}@example.com` });
    rig.calendar.events = [on(0), on(1), on(2), on(0, 1)];
    await rig.read();
    expect(await rig.states()).toEqual([
      ['scheduled', 'trusted_organiser'],
      ['scheduled', 'trusted_organiser'],
      ['held', 'daily_cap'],
      ['scheduled', 'trusted_organiser'],
    ]);
    expect(rig.published()).toContainEqual(['held', 'daily_cap']);
    // One less that day leaves room for it.
    rig.calendar.events = [on(0), { ...on(1), status: 'cancelled', sequence: 1 }, on(2), on(0, 1)];
    await rig.read();
    expect((await rig.states()).map(([state]) => state)).toEqual(['scheduled', 'cancelled', 'scheduled', 'scheduled']);
  });
});
