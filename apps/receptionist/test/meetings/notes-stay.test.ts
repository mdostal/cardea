// PANT-4249: only taking notes, it stays to the end. While others are there neither quiet nor the planned end ends
// it; once they have gone it leaves; and it makes room for its next meeting. Every other stance leaves as before.
import { afterEach, describe, expect, it } from 'vitest';
import type { CalendarEvent } from '../../src/contracts/calendar.js';
import { meetingLimits, staysFor } from '../../src/core/meetings-live.js';
import { invite } from '../support/calendar-double.js';
import { type ScriptedTextMedia, scriptedJoiner } from '../support/scripted-joiner.js';
import { LINK_TARGET, MEETING_ID, meetingRig, settle } from './rig.js';
import { type CalendarHome, calendarHome } from './service-rig.js';
import { MINUTE } from './store-rig.js';

/** A meeting planned for half an hour, that the receptionist has just come into. */
async function meeting(onlyNotes: boolean, maxMinutes = 240) {
  const joiner = scriptedJoiner();
  const rig = meetingRig([{ id: joiner.id, joiner }], {
    maxMinutes: () => maxMinutes,
    ...(onlyNotes ? { onlyNotes: () => true } : {}),
  });
  const run = rig.runner.start({
    meetingId: MEETING_ID,
    source: { eventUid: 'event-0001' },
    target: LINK_TARGET,
    scheduledEnd: rig.clock.now() + 30 * MINUTE,
  });
  await settle();
  let left: string | undefined;
  void run.done.then((result) => {
    left = result.reason;
  });
  return {
    media: joiner.media[0] as ScriptedTextMedia,
    left: () => left,
    async pass(ms: number) {
      rig.clock.elapse(ms);
      await settle(10);
    },
  };
}

describe('the leave rules when it only takes notes (PANT-4249)', () => {
  it('ten silent minutes and the planned end do not end it while others are there', async () => {
    const { media, left, pass } = await meeting(true);
    media.people(2);
    await pass(10 * MINUTE);
    expect(left()).toBeUndefined();
    await pass(80 * MINUTE);
    expect(left()).toBeUndefined();
    // Its longest stay still ends it.
    await pass(150 * MINUTE);
    expect(left()).toBe('max_minutes');
  });

  it('leaves within a minute of the others having left, though they never said a word', async () => {
    const { media, left, pass } = await meeting(true);
    media.people(2);
    await pass(40 * MINUTE);
    media.signal('alone');
    media.people(0);
    await pass(20_000);
    expect(left()).toBeUndefined();
    // Somebody whose connection dropped is back in time.
    media.signal('participant_joined');
    media.people(1);
    await pass(10 * MINUTE);
    expect(left()).toBeUndefined();
    media.signal('alone');
    await pass(MINUTE);
    expect(left()).toBe('silent');
  });

  it('where nobody came, or the way in cannot tell, it leaves as before', async () => {
    const empty = await meeting(true);
    empty.media.signal('alone');
    await empty.pass(4 * MINUTE);
    expect(empty.left()).toBeUndefined();
    await empty.pass(MINUTE + 1000);
    expect(empty.left()).toBe('silent');

    const blind = await meeting(true);
    blind.media.hear('Good morning.');
    await settle();
    await blind.pass(6 * MINUTE);
    expect(blind.left()).toBe('silent');
  });

  it('any other stance leaves as it did: after five silent minutes, and five past the planned end', async () => {
    const quiet = await meeting(false);
    quiet.media.people(2);
    await quiet.pass(5 * MINUTE + 1000);
    expect(quiet.left()).toBe('silent');

    const over = await meeting(false);
    over.media.people(2);
    for (let i = 0; i < 36; i += 1) {
      over.media.hear(`Remark number ${i} of the morning.`);
      await over.pass(MINUTE);
    }
    expect(over.left()).toBe('scheduled_end');
  });

  it('may stay the longest time only where the operator set no limit, and only for notes', () => {
    expect(staysFor({}, true)).toBe(240);
    expect(staysFor({}, false)).toBe(60);
    expect(staysFor({ meetings: { max_minutes: 45 } }, true)).toBe(45);
    // The conversation itself does not end first, and for every other stance its limits are what they were.
    expect(meetingLimits(240, true).maxSilenceMs).toBeGreaterThan(240 * MINUTE);
    expect(meetingLimits(60).maxSilenceMs).toBe(6 * MINUTE);
  });
});

describe('the next meeting (PANT-4249)', () => {
  let h: CalendarHome | undefined;
  afterEach(async () => {
    await h?.close();
    h = undefined;
  });

  /** Two invitations after each other, the first planned for half an hour, and people who stay in the first. */
  async function twoInARow(stance: string, gapMinutes = 30) {
    const home = await calendarHome();
    h = home;
    await home.set('meetings.stance', stance);
    const at = (start: number, uid: string, change: Partial<CalendarEvent> = {}) =>
      invite(home.in(start), { uid: `${uid}@example.com`, ...change });
    home.calendar.events.push(at(10, 'first'), at(10 + gapMinutes, 'second'));
    const service = await home.open();
    await service.call('meetings.sync', { slug: 'studio' });
    await home.pass(10 * MINUTE);
    await expect.poll(() => home.link.media.length).toBe(1);
    const first = home.media();
    first.people(2);
    return { home, first };
  }

  it('leaves a meeting that runs over when the next begins, and joins that', async () => {
    const { home, first } = await twoInARow('notes');
    await home.pass(29 * MINUTE);
    expect(first.closes).toBe(0);
    // The next is a minute away, and this one is not over yet by its invitation.
    await home.pass(MINUTE + 10_000);
    await expect.poll(() => first.closes).toBeGreaterThan(0);
    await home.pass(10_000);
    await expect.poll(() => home.link.media.length).toBe(2);
    expect(home.published()).toContainEqual(['left', 'scheduled_end']);
  });

  it('stays when nothing is next', async () => {
    const { home, first } = await twoInARow('notes', 120);
    await home.pass(60 * MINUTE);
    expect(first.closes).toBe(0);
    expect(home.link.media).toHaveLength(1);
  });
});
