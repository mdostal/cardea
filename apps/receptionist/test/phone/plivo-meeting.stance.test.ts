// PANT-4301 on a Plivo line (PANT-4256): listening only, taking part or running a meeting it joined by phone, through
// the real channel and its speech session. Also what that session says by itself: a wait line, a goodbye.
// Scripted bridge, one fake clock, no network.
import { describe, expect, it } from 'vitest';
import { type BehaviourSettings, createMeetingBehaviour } from '../../src/meetings/behaviour/behaviour.js';
import type { DeafNews } from '../../src/meetings/runner.js';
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
const talk = (say: string) => ({ say, action: null, facts: {} }) as never;
const HELPS = 'The plan is on page two.';
const THEN = 'It starts on Monday.';

async function inMeeting(settings: BehaviourSettings, opts: PlivoRigOptions = {}) {
  const deaf: DeafNews[] = [];
  const listens = () => settings.stance === 'notes';
  const rig = plivoRig({
    decisions: [talk(HELPS), talk(THEN)],
    ...opts,
    runner: {
      onlyNotes: listens,
      maxMinutes: () => MAX_MINUTES,
      onDeaf: (news) => void deaf.push(news),
      hearingLostSeconds: 20,
      ...opts.runner,
    },
    behaviour: (clock) =>
      createMeetingBehaviour({
        names: NAMES,
        clock,
        listen: 'conversation',
        ...settings,
        deafNoticeMs: 90_000,
        kept: () => ({ notes: true, audio: false }),
      }),
  });
  const { behaviour } = rig;
  if (behaviour === undefined) throw new Error('no behaviour');
  const run = rig.runner.start({
    meetingId: MEETING_ID,
    source: { eventUid: 'event-0001' },
    target: DIAL_IN,
    behaviour,
    scheduledEnd: rig.clock.now() + 60 * MINUTE,
  });
  const over: { reason?: string } = {};
  void run.done.then(({ reason }) => {
    over.reason = reason;
  });
  await settle();
  await rig.letIn();
  await settle();
  /** What it said to these words. */
  const says = async (text: string): Promise<string[]> => {
    const before = rig.spoken.length;
    await rig.last().says(text);
    await rig.elapse(1_000);
    return rig.spoken.slice(before);
  };
  const cuts = () => rig.last().sent.filter(({ event }) => event === 'clearAudio').length;
  return { rig, run, over, behaviour, deaf, says, cuts };
}

const REMINDER = /notes/i;

describe('listening only, by phone (PANT-4301)', () => {
  it('told not to answer its name: who it is and that it takes notes, once more after five minutes, no other word', async () => {
    const { rig, over, deaf, says } = await inMeeting({ stance: 'notes', answersToName: false });
    expect(rig.spoken).toHaveLength(1);
    expect(rig.spoken[0]).toMatch(REMINDER);
    for (const line of ['Good morning, everybody.', 'Example Desk, can you hear us?', 'Are you a real person?'])
      expect(await says(line), line).toEqual([]);
    await rig.pass(6 * MINUTE);
    expect(rig.spoken).toHaveLength(2);
    expect(rig.spoken[1]).toMatch(REMINDER);
    // Forty silent minutes: no line, no notice to the owner, and the one call it began with.
    await rig.pass(40 * MINUTE);
    expect(rig.spoken).toHaveLength(2);
    expect([deaf, rig.calls.length, over.reason]).toEqual([[], 1, undefined]);
    // Asked to go it goes, and the speech session behind the line says no goodbye of its own.
    await says('Example Desk, please leave the meeting.');
    await rig.pass(MINUTE);
    expect(over.reason).toBe('asked_to_leave');
    expect(rig.spoken).toHaveLength(2);
    await rig.stop();
  });

  it('it answers its name, and nothing that is not said to it', async () => {
    const { rig, says } = await inMeeting({ stance: 'notes', answersToName: true });
    expect(await says('The proofs come back on Friday.')).toEqual([]);
    expect(await says('Example Desk, where is the plan?')).toEqual([HELPS]);
    await rig.stop();
  });
});

for (const stance of ['meeting', 'host'] as const)
  it(`${stance === 'host' ? 'running the meeting' : 'taking part'} by phone, it answers; hearing nobody is no reason to dial again`, async () => {
    const { rig, over, deaf, says } = await inMeeting({ stance, answersToName: true });
    expect(await says('Where is the plan for the week?')).toEqual([HELPS]);
    const before = rig.spoken.length;
    await rig.pass(10 * MINUTE);
    expect(rig.spoken.slice(before).join(' ')).not.toMatch(/audio|hear/i);
    expect([deaf, rig.calls.length, over.reason]).toEqual([[], 1, undefined]);
    await rig.stop();
  });

describe('another choice in the middle, by phone (PANT-4301)', () => {
  it('told to only listen, it stops in the middle of its answer; told to take part, it answers again', async () => {
    const { rig, behaviour, says, cuts } = await inMeeting({ stance: 'meeting', answersToName: true });
    rig.last().holdsPlayback = true;
    expect(await says('Where is the plan for the week?')).toEqual([HELPS]);
    expect(cuts()).toBe(0);
    behaviour.choose({ stance: 'notes', answersToName: false });
    await settle();
    expect(cuts()).toBe(1);
    rig.last().holdsPlayback = false;
    expect(await says('And where is the second one, Example Desk?')).toEqual([]);
    behaviour.choose({ stance: 'meeting', answersToName: true });
    expect(await says('And when does the second one start?')).toEqual([THEN]);
    await rig.stop();
  });

  it('an answer to its name is said to the end while that is still allowed', async () => {
    const { rig, behaviour, says, cuts } = await inMeeting({ stance: 'meeting', answersToName: true });
    rig.last().holdsPlayback = true;
    expect(await says('Example Desk, where is the plan?')).toEqual([HELPS]);
    behaviour.choose({ stance: 'notes', answersToName: true });
    await settle();
    expect(cuts()).toBe(0);
    behaviour.choose({ stance: 'notes', answersToName: false });
    await settle();
    expect(cuts()).toBe(1);
    await rig.stop();
  });

  it('the opening is never cut; an answer that waits behind it is not said', async () => {
    const { rig, behaviour, cuts } = await inMeeting({ stance: 'meeting', answersToName: true });
    // The line drops and it comes back in: this opening is still being said when the choice changes.
    await rig.last().over();
    await rig.elapse(1_000);
    const call = rig.last();
    call.holdsPlayback = true;
    await rig.letIn();
    const opening = rig.spoken.at(-1) ?? '';
    expect(opening).toMatch(REMINDER);
    await call.says('Where is the plan for the week?');
    await settle();
    behaviour.choose({ stance: 'notes', answersToName: false });
    await settle();
    expect(cuts()).toBe(0);
    const audio = () => call.sent.filter(({ event }) => event === 'playAudio').length;
    const before = audio();
    await call.heardAll();
    await rig.elapse(1_000);
    expect(audio()).toBe(before);
    await rig.stop();
  });

  it('asked to leave, then told to only listen: it hangs up all the same', async () => {
    const { rig, behaviour, over, says } = await inMeeting({ stance: 'meeting', answersToName: true });
    expect((await says('Example Desk, please leave the meeting.')).join(' ')).toContain('Goodbye');
    behaviour.choose({ stance: 'notes', answersToName: false });
    await rig.pass(MINUTE);
    expect([over.reason, rig.last().ended, rig.calls.length]).toEqual(['asked_to_leave', true, 1]);
    await rig.stop();
  });

  for (const behind of ['opening', 'answer'] as const)
    it(`the owner's own line, waiting behind ${behind === 'opening' ? 'the opening' : 'an answer'}, is still heard; the answer is not`, async () => {
      const { rig, run, behaviour, cuts } = await inMeeting({ stance: 'meeting', answersToName: true });
      if (behind === 'opening') {
        await rig.last().over();
        await rig.elapse(1_000);
      }
      const call = rig.last();
      call.holdsPlayback = true;
      if (behind === 'opening') await rig.letIn();
      await call.says('Where is the plan for the week?');
      const own = run.output.speak('front-desk', 'This is the owner speaking.');
      await settle();
      const audio = () => call.sent.filter(({ event }) => event === 'playAudio').length;
      const before = audio();
      behaviour.choose({ stance: 'notes', answersToName: false });
      await settle();
      // The answer is cut at once; an opening goes on.
      expect(cuts()).toBe(behind === 'answer' ? 1 : 0);
      await call.heardAll();
      await rig.elapse(1_000);
      await own;
      // One line more was heard, and it was not the answer.
      expect(audio()).toBe(before + 1);
      expect(rig.spoken).toContain('This is the owner speaking.');
      await rig.stop();
    });

  it('the line drops after it: it opens as one that only listens, reminds once and stays silent', async () => {
    const { rig, behaviour, over, says } = await inMeeting({ stance: 'host', answersToName: true });
    behaviour.choose({ stance: 'notes', answersToName: false });
    await rig.last().over();
    await rig.elapse(1_000);
    const before = rig.spoken.length;
    await rig.letIn();
    expect(rig.spoken.slice(before)).toHaveLength(1);
    expect(rig.spoken.at(-1)).toMatch(REMINDER);
    expect(await says('Example Desk, are you back?')).toEqual([]);
    await rig.pass(12 * MINUTE);
    expect(rig.spoken.slice(before)).toHaveLength(2);
    expect(over.reason).toBeUndefined();
    await rig.stop();
  });
});
