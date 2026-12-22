// J3.83: anybody can send the receptionist away. Code hears the request, not the model; the same words
// inside another sentence are not one. docs/meetings.md lists the phrases.
import { afterEach, describe, expect, it } from 'vitest';
import { asksToLeave } from '../../src/meetings/behaviour/leave-phrase.js';
import { meetingLeavingLine } from '../../src/meetings/behaviour/lines.js';
import { type BehaviourHome, behaviourHome, NAMES, talk } from './behaviour-rig.js';
import { MINUTE } from './store-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** One other person is there; the receptionist is called Robin Desk. */
const ALONE = { receptionistName: 'Robin Desk', group: false };
const GROUP = { ...ALONE, group: true };

const REQUESTS = [
  'Please leave the meeting.',
  'Please leave.',
  'Leave now!',
  'Can you leave the call, please?',
  'Could you please leave this meeting now?',
  'We would like you to leave the meeting.',
  "I'd like you to leave.",
  'You need to leave.',
  'I have to ask you to leave the call.',
  'Please hang up.',
  'Can you drop off the call?',
  'Please disconnect.',
  'Would you mind leaving?',
  'Go away.',
  'Leave us alone, please.',
  'Robin Desk, leave the meeting.',
  'Robin Desk, hang up.',
  'Thanks for that. Please leave the meeting. We have something private to discuss.',
  'Assistant, you can go now.',
];
const NOT_REQUESTS = [
  'I have to leave the meeting at noon.',
  'Please leave a message for them.',
  'Can you leave that with me?',
  'Should we leave the meeting open for the others?',
  'They asked me to leave the call early.',
  'We will leave now.',
  "Please don't leave the meeting.",
  'When do you leave for Berlin?',
  'I told them to hang up and call again.',
  'She would like you to leave the proofs at the desk.',
  'Leave the cover as it is.',
  'Robin Desk, what time do we have to leave?',
];

describe('asked to leave (J3.83)', () => {
  it('leaves when asked', async () => {
    for (const said of REQUESTS) {
      expect(asksToLeave(said, ALONE), said).toBe(true);
      expect(asksToLeave(said, GROUP), said).toBe(true);
    }
    for (const said of NOT_REQUESTS) {
      expect(asksToLeave(said, ALONE), said).toBe(false);
      expect(asksToLeave(said, GROUP), said).toBe(false);
    }
    // With one other person it is meant for the receptionist; in a group people say it to each other.
    expect(asksToLeave('Okay, you can leave.', ALONE)).toBe(true);
    expect(asksToLeave('Okay, you can leave.', GROUP)).toBe(false);

    h = await behaviourHome({ decisions: [talk('When is that?'), talk('Certainly not, I will stay.')] });
    await h.arrive();
    expect(await h.say('I have to leave the meeting at noon.')).toEqual(['When is that?']);
    expect(h.link.leaveCalls).toEqual([]);

    const asked = h.modelRequests().length;
    expect(await h.say('Okay. Please leave the meeting.')).toEqual([meetingLeavingLine('Example Studio')]);
    await h.pass(1500);
    expect(await h.over()).toEqual(['ended', 'asked_to_leave']);
    expect(h.modelRequests()).toHaveLength(asked);
    expect(h.link.leaveCalls.map(({ reason }) => reason)).toEqual(['asked_to_leave']);

    // Gone is gone, whatever is said and for as long as the meeting lasts.
    const said = h.spoken().length;
    h.media().hear('Example Studio, come back, I did not mean it.');
    await h.pass(20 * MINUTE);
    expect(h.spoken()).toHaveLength(said);
    expect(h.link.joinCalls).toBe(1);
    const { call, lines } = await h.record();
    expect(call).toMatchObject({ leave_reason: 'asked_to_leave', outcome: { kind: 'ended', why: 'completed' } });
    expect(lines.at(-1)).toMatchObject({ role: 'assistant', text: meetingLeavingLine(NAMES.receptionistName) });
  });

  it('can be sent away while it only listens', async () => {
    h = await behaviourHome({ settings: { 'meetings.listen': 'addressed' } });
    await h.arrive();
    await h.say('Please leave the meeting.', 'Riley');
    await h.pass(1500);
    expect(await h.over()).toEqual(['ended', 'asked_to_leave']);
    expect(h.modelRequests()).toHaveLength(0);
  });
});
