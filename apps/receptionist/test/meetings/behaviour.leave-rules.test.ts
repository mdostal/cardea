// J3.84: the receptionist never stays past its limits, whatever is being said. Each limit is code and a
// clock, with its own reason in the record, and it says that it leaves wherever it still can.
import { describe, expect, it } from 'vitest';
import { DESERTED_MS, leaveRule, OVERTIME_MS, SILENT_MS } from '../../src/meetings/behaviour/leave-rules.js';
import { meetingLeavingLine } from '../../src/meetings/behaviour/lines.js';
import { LAST_LINE_MS } from '../../src/meetings/text-session.js';
import { type ScriptedJoiner, type ScriptedTextMedia, scriptedJoiner } from '../support/scripted-joiner.js';
import { LINK_TARGET, MEETING_ID, meetingRig, NAME, settle } from './rig.js';
import { MINUTE } from './store-rig.js';

const LEAVING = meetingLeavingLine(NAME);

/** A meeting that began now: half an hour by its invitation, and at most an hour of the receptionist's time. */
async function meeting({
  scheduledMinutes,
  maxMinutes = 60,
  rejoinSeconds,
}: {
  scheduledMinutes?: number;
  maxMinutes?: number;
  rejoinSeconds?: number;
}) {
  const joiner: ScriptedJoiner = scriptedJoiner();
  const rig = meetingRig(
    [{ id: joiner.id, joiner }],
    rejoinSeconds === undefined ? { maxMinutes: () => maxMinutes } : { maxMinutes: () => maxMinutes, rejoinSeconds },
  );
  const run = rig.runner.start({
    meetingId: MEETING_ID,
    source: { eventUid: 'event-0001' },
    target: LINK_TARGET,
    ...(scheduledMinutes === undefined ? {} : { scheduledEnd: rig.clock.now() + scheduledMinutes * MINUTE }),
  });
  await settle();
  const media = joiner.media[0] as ScriptedTextMedia;
  let left: string | undefined;
  void run.done.then((result) => {
    left = result.reason;
  });
  return {
    ...rig,
    joiner,
    run,
    media,
    left: () => left,
    async pass(ms: number) {
      rig.clock.elapse(ms);
      await settle(10);
    },
    /** Somebody says something every minute. */
    async talk(minutes: number) {
      for (let i = 0; i < minutes && left === undefined; i += 1) {
        media.hear(`This is remark number ${i + 1} of the morning.`);
        await settle(10);
        rig.clock.elapse(MINUTE);
        await settle(10);
      }
    },
  };
}

describe('the leave rules (J3.84)', () => {
  it('never stays past its limits', async () => {
    const scheduled = await meeting({ scheduledMinutes: 30 });
    await scheduled.talk(34);
    expect(scheduled.left()).toBeUndefined();
    await scheduled.talk(1);
    expect(scheduled.left()).toBe('scheduled_end');
    expect(scheduled.media.spoken.at(-1)).toBe(LEAVING);

    // The operator's limit holds even when the invitation says the meeting is longer.
    const long = await meeting({ scheduledMinutes: 180, maxMinutes: 45 });
    await long.talk(44);
    expect(long.left()).toBeUndefined();
    await long.talk(1);
    expect(long.left()).toBe('max_minutes');
    expect(long.media.spoken.at(-1)).toBe(LEAVING);

    const silent = await meeting({});
    await silent.talk(10);
    await silent.pass(SILENT_MS - MINUTE - 2000);
    expect(silent.left()).toBeUndefined();
    await silent.pass(2000);
    expect(silent.left()).toBe('silent');
    expect(silent.media.spoken.at(-1)).toBe(LEAVING);

    // Alone: the joiner says so. Somebody who comes back in time keeps it there.
    const alone = await meeting({});
    alone.media.signal('alone');
    await alone.pass(4 * MINUTE);
    alone.media.signal('participant_joined');
    await alone.talk(4);
    // Once there was company, an empty room is over: it does not sit there for minutes.
    alone.media.signal('alone');
    await alone.pass(DESERTED_MS - 2000);
    expect(alone.left()).toBeUndefined();
    await alone.pass(2000);
    expect(alone.left()).toBe('silent');

    // Put out, or the line went: nothing more can be said, and nothing is. A dropped line is rejoined
    // once by default (PANT-2764, runner.rejoin.test.ts); with the rejoin off it leaves like the others.
    for (const signal of ['removed', 'ended', 'lost'] as const) {
      const gone = await meeting({ rejoinSeconds: 0 });
      await gone.talk(1);
      const said = gone.media.spoken.length;
      gone.media.signal(signal);
      await settle();
      expect(gone.left()).toBe(signal);
      expect(gone.media.spoken).toHaveLength(said);
      expect(gone.fake.conversations[0]?.finished).toEqual([{ by: 'caller_hung_up' }]);
    }

    for (const { joiner, clock, fake } of [scheduled, long, silent, alone]) {
      expect(joiner.effectiveLeaves).toBe(1);
      expect(clock.pending()).toBe(0);
      expect(fake.conversations[0]?.finished).toEqual([{ by: 'engine' }]);
    }
  });

  it('a line that is never finished does not keep it there', async () => {
    const stuck = await meeting({ scheduledMinutes: 10 });
    stuck.media.holdSpeech = true;
    stuck.media.hear('Hello, can you hear me?');
    await settle();
    await stuck.pass(SILENT_MS);
    expect(stuck.media.interrupts).toBeGreaterThan(0);
    expect(stuck.media.spoken.at(-1)).toBe(LEAVING);
    expect(stuck.left()).toBeUndefined();
    await stuck.pass(LAST_LINE_MS);
    expect(stuck.left()).toBe('silent');
    expect(stuck.clock.pending()).toBe(0);
  });

  it('each rule at its moment', () => {
    const facts = { joinedAt: 0, maxMinutes: 60 };
    expect(leaveRule(facts, 60 * MINUTE - 1)).toBeUndefined();
    expect(leaveRule(facts, 60 * MINUTE)).toBe('max_minutes');
    expect(leaveRule({ ...facts, scheduledEnd: MINUTE }, MINUTE + OVERTIME_MS - 1)).toBeUndefined();
    expect(leaveRule({ ...facts, scheduledEnd: MINUTE }, MINUTE + OVERTIME_MS)).toBe('scheduled_end');
    expect(leaveRule({ ...facts, quietSince: 0 }, SILENT_MS - 1)).toBeUndefined();
    expect(leaveRule({ ...facts, quietSince: 0 }, SILENT_MS)).toBe('silent');
    expect(leaveRule({ ...facts, quietSince: SILENT_MS, aloneSince: 0 }, SILENT_MS)).toBe('silent');
  });

  it('a host waits for the first person: until the booked end, the set time or its longest stay (PANT-4933)', () => {
    const waiting = { joinedAt: 0, maxMinutes: 60, quietSince: 0, aloneSince: 0, waitsForGuest: true };
    // Nobody but a note-taker: five quiet minutes are no reason to go.
    expect(leaveRule(waiting, SILENT_MS)).toBeUndefined();
    expect(leaveRule({ ...waiting, scheduledEnd: 30 * MINUTE }, 30 * MINUTE - 1)).toBeUndefined();
    expect(leaveRule({ ...waiting, scheduledEnd: 30 * MINUTE }, 30 * MINUTE)).toBe('no_show');
    expect(leaveRule({ ...waiting, scheduledEnd: 30 * MINUTE, guestWaitUntil: 10 * MINUTE }, 10 * MINUTE)).toBe(
      'no_show',
    );
    expect(leaveRule(waiting, 60 * MINUTE - 1)).toBeUndefined();
    expect(leaveRule(waiting, 60 * MINUTE)).toBe('no_show');
    // Once somebody came, the usual rules are back.
    expect(leaveRule({ ...waiting, waitsForGuest: false }, SILENT_MS)).toBe('silent');
  });
});
