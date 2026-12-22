// S16.30 to S16.33: a call the receptionist hosts is closed properly. It hears the request in ordinary words, asks
// once, ends it for everybody, and does not wait for recorders after the last person left (D104).
import { afterEach, describe, expect, it } from 'vitest';
import { agreesToEnd, asksToEnd } from '../../src/meetings/behaviour/leave-phrase.js';
import { DESERTED_MS, leaveRule } from '../../src/meetings/behaviour/leave-rules.js';
import { MEETING_END_QUESTION, MEETING_ENDING_LINE } from '../../src/meetings/behaviour/lines.js';
import { type BehaviourHome, behaviourHome, talk } from './behaviour-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});
const ONE = { receptionistName: 'Robin Desk', group: false };
const GROUP = { ...ONE, group: true };

describe('asked to end the call', () => {
  it.each([
    'Well, how about we just cancel this call?',
    'Do you know how to cancel the call?',
    'Can you cut it, kick us all out, say good call.',
    'Robin Desk, end the call for everyone, please.',
    "Let's wrap up this call.",
    'Can you hang up the call now?',
    "I'd like you to end the meeting.",
  ])('hears %s', (said) => {
    expect(asksToEnd(said, ONE)).toBe(true);
  });

  it.each([
    'I have to cancel my gym membership.',
    'We should end the call at noon.',
    "Please don't end the call.",
    'They kicked us out of the building.',
    'When does the meeting end?',
    'I want to cancel the order.',
    'Can you call them back?',
  ])('does not take %s for it', (said) => {
    expect(asksToEnd(said, ONE)).toBe(false);
  });

  it('needs plain words or its name in a group', () => {
    expect(asksToEnd('Okay, wrap it up.', GROUP)).toBe(false);
    expect(asksToEnd('Okay, end the call.', GROUP)).toBe(true);
  });

  it('takes only a clear yes', () => {
    for (const yes of ['Yes, please.', 'Yep.', 'Sure, go ahead.', "No, that's all.", 'Thank you, bye.'])
      expect(agreesToEnd(yes), yes).toBe(true);
    for (const no of [
      'No, one more thing.',
      'Yes, but wait.',
      'Hold on.',
      'What do you mean?',
      'No.',
      'Okay, one more question',
    ])
      expect(agreesToEnd(no), no).toBe(false);
  });
});

describe('closing', () => {
  it('asks once, says goodbye and ends it for everybody as the host', async () => {
    h = await behaviourHome({ decisions: [talk('Hello.')] });
    h.hosting();
    await h.arrive();
    const asked = h.modelRequests().length;
    expect(await h.say('How about we just cancel this call?')).toEqual([MEETING_END_QUESTION]);
    expect(await h.say('Yes, please.')).toEqual([MEETING_ENDING_LINE]);
    expect(await h.over()).toEqual(['ended', 'asked_to_end']);
    expect(h.link.leaveCalls.map(({ reason }) => reason)).toEqual(['asked_to_end']);
    expect(h.modelRequests()).toHaveLength(asked);
  });

  it('goes on when somebody is not done', async () => {
    h = await behaviourHome({ decisions: [talk('Of course, what is it?')] });
    h.hosting();
    await h.arrive();
    await h.say('Please end the call.');
    expect(await h.say('No, one more thing.')).toEqual(['Of course, what is it?']);
    expect(h.link.leaveCalls).toEqual([]);
  });

  it('never offers it in a meeting it does not host', async () => {
    h = await behaviourHome({ decisions: [talk('That is for the host to do.')] });
    await h.arrive();
    expect(await h.say('Please end the call.')).toEqual(['That is for the host to do.']);
    expect(h.link.leaveCalls).toEqual([]);
  });

  it('leaves soon after everybody has gone, but waits for the first to come', () => {
    const facts = { joinedAt: 0, maxMinutes: 60, aloneSince: 0 };
    expect(leaveRule({ ...facts, hadCompany: true }, DESERTED_MS - 1)).toBeUndefined();
    expect(leaveRule({ ...facts, hadCompany: true }, DESERTED_MS)).toBe('silent');
    expect(leaveRule(facts, DESERTED_MS)).toBeUndefined();
  });
});
