// PANT-4256: in a meeting over a Plivo line: it says who it is and what it keeps before anybody can talk over it, hears
// people and not the bridge, stays when it is quiet, dials again when the line drops, and hands its sound over here.
// Scripted bridge, one fake clock, no network.
import { describe, expect, it } from 'vitest';
import { createMeetingBehaviour } from '../../src/meetings/behaviour/behaviour.js';
import {
  DIAL_IN,
  MAX_MINUTES,
  MEETING_ID,
  MINUTE,
  type PlivoRigOptions,
  plivoRig,
  settle,
} from './plivo-meeting-rig.js';

const NAMES = { receptionistName: 'Example Desk', answersFor: 'Example Studio' };
const HELLO = { say: 'Hello. I take notes here.', action: null, facts: {} } as never;

/** In a meeting that only takes notes, planned for `minutes` from now unless nobody knows. */
async function inMeeting(opts: PlivoRigOptions & { minutes?: number; audio?: boolean } = {}) {
  const announced: string[] = [];
  const rig = plivoRig({
    ...opts,
    runner: {
      onlyNotes: () => true,
      maxMinutes: () => MAX_MINUTES,
      onAnnounced: (id) => void announced.push(id),
      ...opts.runner,
    },
    behaviour: (clock) =>
      createMeetingBehaviour({
        names: NAMES,
        clock,
        listen: 'addressed',
        stance: 'notes',
        kept: () => ({ notes: true, audio: opts.audio === true }),
      }),
  });
  const run = rig.runner.start({
    meetingId: MEETING_ID,
    source: { eventUid: 'event-0001' },
    target: DIAL_IN,
    ...(rig.behaviour === undefined ? {} : { behaviour: rig.behaviour }),
    ...(opts.minutes === undefined ? {} : { scheduledEnd: rig.clock.now() + opts.minutes * MINUTE }),
  });
  const over: { reason?: string } = {};
  void run.done.then(({ reason }) => {
    over.reason = reason;
  });
  await settle();
  await rig.letIn();
  await settle();
  return { rig, run, over, announced };
}

describe('in a meeting over a Plivo line (PANT-4256)', () => {
  it('says who it is, that it takes notes and that sound is kept, whole, and only then counts as said', async () => {
    const { rig, announced, over } = await inMeeting({ audio: true });
    const opening = rig.spoken.join(' ');
    expect(opening).toContain('Example Desk');
    expect(opening).toMatch(/notes/i);
    expect(opening).toMatch(/audio of this meeting is being recorded/i);
    expect(announced).toEqual([MEETING_ID]);
    expect(over.reason).toBeUndefined();
    await rig.stop();
  });

  it('nobody talks over its opening, and until it was heard nothing counts as said', async () => {
    const announced: string[] = [];
    const rig = plivoRig({ runner: { onAnnounced: (id) => void announced.push(id) } });
    rig.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'e' }, target: DIAL_IN });
    await settle();
    const call = rig.last();
    await call.pickUp();
    call.holdsPlayback = true;
    await rig.elapse(8_500);
    expect(rig.spoken.length).toBeGreaterThan(0);
    await call.says('Hello everybody, shall we start with the plan for today?');
    expect(call.sent.map(({ event }) => event)).not.toContain('clearAudio');
    expect(announced).toEqual([]);
    await call.heardAll();
    await settle();
    expect(announced).toEqual([MEETING_ID]);
    await rig.stop();
  });

  it('answers its name, and takes the bridge for a machine', async () => {
    const { rig } = await inMeeting({ decisions: [HELLO], minutes: 30 });
    const said = rig.spoken.length;
    await rig.last().says('Riley Example has joined the meeting.');
    await rig.last().says('So, the example plan first.');
    expect(rig.spoken).toHaveLength(said);
    await rig.last().says('Example Desk, are you there?');
    await rig.elapse(2_000);
    expect(rig.spoken.slice(said).join(' ')).toMatch(/(^|stop\. )I take notes here\.$/);
    // The bridge tells it how to be heard, and it does that once.
    await rig.last().says('You are muted. To unmute yourself press star 6.');
    await rig.last().says('You are muted. To unmute yourself press star 6.');
    expect(rig.last().pressed).toEqual(['*6']);
    await rig.stop();
  });

  it('silence before the planned end does not end it; after it, five silent minutes do', async () => {
    const { rig, over } = await inMeeting({ minutes: 60 });
    await rig.pass(58 * MINUTE);
    expect(over.reason).toBeUndefined();
    await rig.last().says('One more thing about the example plan before we stop.');
    await rig.pass(4 * MINUTE);
    expect(over.reason).toBeUndefined();
    await rig.last().says('And another one.');
    await rig.pass(4.5 * MINUTE);
    expect(over.reason).toBeUndefined();
    await rig.pass(MINUTE);
    expect(over.reason).toBe('scheduled_end');
    expect(rig.last().ended).toBe(true);
    await rig.stop();
  });

  it('at four hours it always leaves, however often the line dropped', async () => {
    const { rig, over } = await inMeeting({ minutes: 600 });
    await rig.pass(100 * MINUTE, 30_000);
    await rig.last().over();
    await rig.letIn();
    for (let i = 0; i < 27; i += 1) {
      await rig.last().says('The example plan goes on.');
      await rig.pass(5 * MINUTE, 30_000);
    }
    expect(rig.calls).toHaveLength(2);
    expect(over.reason).toBeUndefined();
    await rig.pass(6 * MINUTE);
    expect(over.reason).toBe('max_minutes');
    await rig.stop();
  });

  it('says what it keeps once more after five minutes, in a pause, and never again', async () => {
    const { rig } = await inMeeting({ minutes: 60, audio: true });
    const said = rig.spoken.length;
    await rig.pass(4.9 * MINUTE, 5_000);
    expect(rig.spoken).toHaveLength(said);
    for (let i = 0; i < 10; i += 1) {
      await rig.last().says('The example plan has a second part.');
      await rig.elapse(2_000);
    }
    expect(rig.spoken).toHaveLength(said);
    await rig.elapse(2_000);
    const again = rig.spoken.slice(said).join(' ');
    expect(again).toMatch(/notes/i);
    expect(again).toMatch(/audio/i);
    const twice = rig.spoken.length;
    await rig.pass(40 * MINUTE);
    expect(rig.spoken).toHaveLength(twice);
    await rig.stop();
  });

  it('the line drops: it dials again, three times at the most', async () => {
    const { rig, over } = await inMeeting({ minutes: 60 });
    for (const wait of [0, 10_000, 30_000]) {
      await rig.last().over('NETWORK_ERROR');
      await settle(90);
      const placed = rig.calls.length;
      if (wait > 0) {
        await rig.elapse(wait - 1_000);
        expect(rig.calls).toHaveLength(placed);
        await rig.elapse(1_000);
        expect(rig.calls).toHaveLength(placed + 1);
      }
      expect(rig.calls.filter(({ ended }) => !ended)).toHaveLength(1);
      await rig.letIn();
      expect(over.reason).toBeUndefined();
    }
    await rig.last().over('NETWORK_ERROR');
    await rig.pass(MINUTE);
    expect(rig.calls).toHaveLength(4);
    expect(over.reason).toBe('lost');
    await rig.stop();
  });

  it('a go that nobody answers is one of the three', async () => {
    const { rig, over } = await inMeeting({ minutes: 60 });
    await rig.last().over();
    await rig.pass(4 * MINUTE, 5_000);
    expect(rig.calls).toHaveLength(4);
    expect(over.reason).toBe('lost');
    await rig.stop();
  });

  it('a line that drops while they run over is dialled again; when that is used up, it was lost', async () => {
    const { rig, over } = await inMeeting({ minutes: 10 });
    for (let i = 0; i < 12; i += 1) {
      await rig.last().says('The example plan goes on.');
      await rig.pass(MINUTE);
    }
    for (let placed = 2; placed <= 4; placed += 1) {
      await rig.last().over();
      await rig.pass(31_000, 1_000);
      expect(rig.calls).toHaveLength(placed);
      expect(over.reason).toBeUndefined();
      await rig.letIn();
      await rig.last().says('We were at the example plan.');
    }
    await rig.last().over();
    await rig.pass(MINUTE);
    // The operator reads that the line was lost, not that the meeting ended.
    expect(over.reason).toBe('lost');
    expect(rig.calls).toHaveLength(4);
    await rig.stop();
  });

  it('called again into a room where nobody is heard, it leaves after three minutes', async () => {
    const { rig, over } = await inMeeting({ minutes: 60 });
    await rig.last().says('That was all, goodbye everybody.');
    await rig.last().over();
    await settle(90);
    await rig.letIn();
    expect(rig.calls).toHaveLength(2);
    // What the bridge says is nobody.
    await rig.last().says('You are the only participant in this meeting.');
    await rig.pass(2.5 * MINUTE, 10_000);
    expect(over.reason).toBeUndefined();
    await rig.pass(MINUTE, 10_000);
    expect(over.reason).toBe('silent');
    expect(rig.last().ended).toBe(true);
    await rig.stop();
  });

  it('called again into a meeting that goes on, it stays through the quiet as before', async () => {
    const { rig, over } = await inMeeting({ minutes: 60 });
    await rig.last().over();
    await settle(90);
    await rig.letIn();
    await rig.last().says('Where were we with the example plan?');
    await rig.pass(20 * MINUTE);
    expect(over.reason).toBeUndefined();
    await rig.stop();
  });

  it('it takes the last call to go back in, for it held one a moment ago', async () => {
    const asked: boolean[] = [];
    const { rig } = await inMeeting({
      minutes: 60,
      lineFree: async (lastCall) => {
        asked.push(lastCall);
        return true;
      },
    });
    await rig.last().over();
    await settle(90);
    expect(asked).toEqual([false, true]);
    await rig.stop();
  });

  it('the bridge says that it is over and keeps the line: it leaves after a few quiet seconds', async () => {
    for (const said of [
      'The host has ended this meeting.',
      'This meeting has been ended by the host. Goodbye.',
      'Bye. The host has ended this meeting.',
      'This meeting has ended. Please hang up.',
    ]) {
      const { rig, over } = await inMeeting({ minutes: 60 });
      await rig.last().says('Thank you all, that was the example plan.');
      await rig.last().says(said);
      await rig.pass(5_000, 1_000);
      expect(over.reason).toBeUndefined();
      // Saying it again, or goodbye, puts nothing off.
      await rig.last().says(said);
      await rig.last().says('Goodbye.');
      await rig.pass(7_000, 1_000);
      expect(over.reason, said).toBe('ended');
      expect(rig.last().ended).toBe(true);
      expect(rig.calls).toHaveLength(1);
      await rig.stop();
    }
  });

  it('somebody who says such a sentence, or goes on talking after it, does not throw it out', async () => {
    const { rig, over } = await inMeeting({ minutes: 60 });
    for (const said of [
      'I heard that the host has ended this meeting last week.',
      'Okay, the meeting is over.',
      'The meeting is over.',
    ]) {
      await rig.last().says(said);
      await rig.pass(MINUTE, 5_000);
      expect(over.reason, said).toBeUndefined();
    }
    await rig.last().says('The host has ended this meeting.');
    await rig.pass(5_000, 1_000);
    await rig.last().says('No, we are still here, let us go on with the shelves.');
    await rig.pass(2 * MINUTE, 5_000);
    expect(over.reason).toBeUndefined();
    // And the line dropping after that is a line that dropped.
    await rig.last().over('NETWORK_ERROR');
    await settle(90);
    expect(rig.calls).toHaveLength(2);
    await rig.stop();
  });

  it('a remark that the meeting is over, with the talk going on, does not stop a later redial', async () => {
    const { rig } = await inMeeting({ minutes: 60 });
    await rig.last().says('I think the meeting is over.');
    await rig.last().says('No, we still have the shelves to talk about.');
    await rig.pass(2 * MINUTE, 5_000);
    await rig.last().over('NETWORK_ERROR');
    await settle(90);
    expect(rig.calls).toHaveLength(2);
    await rig.stop();
  });

  it('a line that goes once the bridge said that it is over is the end', async () => {
    const told = await inMeeting({ minutes: 60 });
    await told.rig.last().says('The host has ended this meeting. Goodbye.');
    await told.rig.last().over();
    await told.rig.pass(MINUTE);
    expect(told.over.reason).toBe('ended');
    expect(told.rig.calls).toHaveLength(1);
    await told.rig.stop();
  });

  it('a settings change during the meeting: the new line passes its posts on, and the call goes on', async () => {
    const { rig, over } = await inMeeting({ minutes: 60, decisions: [HELLO] });
    const call = rig.last();
    const next = rig.build();
    const gone = rig.release();
    await settle();
    expect(over.reason).toBeUndefined();
    expect(call.streaming).toBe(true);
    await call.says('Example Desk, are you there?');
    await rig.elapse(2_000);
    expect(rig.spoken.join(' ')).toMatch(/(^|stop\. )I take notes here\.$/);
    // The end is posted to the new line, which hands it to the old one.
    await call.says('The host has ended this meeting.');
    await call.over();
    await gone;
    expect(over.reason).toBe('ended');
    await next.stop();
  });

  it('a settings change during the meeting takes no redial away: the line set up now places it', async () => {
    const { rig, over } = await inMeeting({ minutes: 60 });
    const next = rig.build();
    const gone = rig.release();
    await settle();
    await rig.last().over('NETWORK_ERROR');
    await settle(90);
    expect(rig.calls).toHaveLength(2);
    await rig.letIn();
    await rig.last().says('There you are again.');
    await rig.pass(10 * MINUTE);
    expect(over.reason).toBeUndefined();
    await gone;
    await next.stop();
  });

  it('hands over what the line brings and what it says, as one sound, until it is closed', async () => {
    const { rig } = await inMeeting({ minutes: 60, decisions: [HELLO] });
    const heard: Int16Array[] = [];
    const sound = rig.joiner.sound;
    expect(sound?.possible(DIAL_IN as never)).toBe(true);
    const close = await sound?.open(MEETING_ID, (samples) => void heard.push(samples));
    const loud = new Int16Array(800).fill(8_000);
    for (let i = 0; i < 10; i += 1) {
      rig.last().sound(loud);
      await rig.elapse(100);
    }
    const all = heard.flatMap((part) => [...part]);
    // One second at 24 kHz, and it is what was said.
    expect(all).toHaveLength(24_000);
    expect(Math.max(...all)).toBeGreaterThan(7_000);
    // A quiet line is silence and no gap.
    heard.length = 0;
    await rig.elapse(1_000);
    expect(heard.flatMap((part) => [...part])).toHaveLength(24_000);
    close?.();
    heard.length = 0;
    rig.last().sound(loud);
    await rig.elapse(500);
    expect(heard).toEqual([]);
    await rig.stop();
  });
});
