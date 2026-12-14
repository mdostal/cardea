// J3.76: a calendar that cannot be read takes nothing away. What was known is still joined, the retries
// wait longer and longer up to a cap, and the operator is told until a read works again.
import { afterEach, describe, expect, it } from 'vitest';
import { SYNC_RETRY_CAP_MS } from '../../src/meetings/sync.js';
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

describe('a calendar that fails (J3.76)', () => {
  it('a broken calendar cancels nothing', async () => {
    h = await calendarHome();
    await h.set('meetings.listen', 'addressed');
    h.calendar.events = [invite(h.in(50))];
    const service = await h.open();
    expect(await h.states()).toEqual([['scheduled', 'trusted_organiser']]);
    const good = h.calendar.reads.length;

    h.calendar.failure = 'unreachable';
    h.calendar.events = [];
    await h.pass(6 * MINUTE);
    const read = async () => {
      const status = (await service.call('status.get', {})).body.data.receptionists;
      const doctor = JSON.stringify((await service.call('doctor.run', {})).body.data);
      return { status: status.find((row: { slug: string }) => row.slug === SLUG), doctor };
    };
    const failing = await read();
    expect(failing.status.calendar).toMatchObject({ state: 'failing', reason: 'unreachable' });
    expect(failing.doctor).toContain(`${SLUG}: calendar: not read since ${failing.status.calendar.since}`);
    const asked = await service.call('meetings.sync', { slug: SLUG });
    expect(asked.status).toBe(400);
    expect(asked.body.error.message).toContain('The meetings it already knows are kept (unreachable)');
    expect(await h.states()).toEqual([['scheduled', 'trusted_organiser']]);

    // An hour of it: the meeting is joined on time from the last good read.
    for (let i = 0; i < 43; i += 1) await h.pass(MINUTE);
    expect(h.link.joinCalls).toBe(0);
    await h.pass(30_000);
    await expect.poll(() => h?.states()).toEqual([['in_meeting', null]]);
    /** The people in the meeting go on talking among themselves. */
    const talk = async (minutes: number) => {
      for (let i = 0; i < minutes; i += 1) {
        h?.media().hear('The proofs come back on Friday.');
        await h?.pass(MINUTE);
      }
    };
    await talk(10);
    const tries = h.calendar.reads.slice(good).map(({ from }) => Date.parse(from));
    expect(tries.length).toBeLessThan(14);
    expect((await read()).status.calendar.since).toBe(failing.status.calendar.since);

    h.calendar.failure = undefined;
    await talk(SYNC_RETRY_CAP_MS / MINUTE);
    const recovered = await read();
    expect(recovered.status.calendar).toBeUndefined();
    expect(recovered.doctor).not.toContain('calendar: not read');
    expect(await h.states()).toEqual([['in_meeting', null]]);
  });

  it('retries grow to the cap and no further, and one good read starts them over', async () => {
    const rig = await inviteRig();
    await rig.read();
    rig.calendar.failure = 'timeout';
    const tries: number[] = [];
    const every = 5 * MINUTE;
    const watch = async (from: number, until: number) => {
      for (let minutes = from; minutes < until; minutes += 1 / 12) {
        rig.at(minutes);
        if (!rig.sync.due(every)) continue;
        tries.push(rig.now());
        await rig.sync.run();
      }
    };
    await watch(1, 100);
    const waits = tries.slice(1).map((time, index) => Math.round((time - (tries[index] as number)) / 1000));
    expect(waits.slice(0, 8)).toEqual([30, 60, 120, 240, 480, 900, 900, 900]);
    expect(Math.max(...waits)).toBe(SYNC_RETRY_CAP_MS / 1000);
    expect(await rig.syncState()).toMatchObject({ failing: { reason: 'timeout' } });

    rig.calendar.failure = undefined;
    await watch(100, 120);
    const good = await rig.syncState();
    expect(good?.failing).toBeNull();
    expect(Date.parse(good?.readAt as string)).toBeGreaterThan(NOON + 100 * MINUTE);
    expect(rig.sync.due(every)).toBe(false);
  });

  it('an answer that is not a calendar counts as a failed read', async () => {
    const rig = await inviteRig();
    const event = invite(NOON + 30 * MINUTE);
    rig.calendar.events = [event];
    await rig.read();
    rig.calendar.events = [{ ...event, start: '' }];
    expect(await rig.read()).toEqual({ ok: false, reason: 'invalid_calendar' });
    expect(await rig.states()).toEqual([['scheduled', 'trusted_organiser']]);
  });
});
