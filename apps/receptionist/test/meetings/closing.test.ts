// S16.30 to S16.33: a call the receptionist hosts is closed properly. It hears the request in ordinary words, sums
// it up, says that it ends it now unless there is something else, ends it for everybody, and does not wait for recorders after the last person left (D104).
import { afterEach, describe, expect, it } from 'vitest';
import { CLOSING_QUIET_MS } from '../../src/meetings/behaviour/behaviour.js';
import { agreesToEnd, asksToEnd } from '../../src/meetings/behaviour/leave-phrase.js';
import { DESERTED_MS, leaveRule } from '../../src/meetings/behaviour/leave-rules.js';
import { MEETING_CLOSING_LINE, MEETING_ENDING_LINE, MEETING_RECAP_LINE } from '../../src/meetings/behaviour/lines.js';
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

const RECAP = 'We talked about the cover. The studio sends a quote on Friday.';
describe('closing', () => {
  const closing = async (...more: ReturnType<typeof talk>[]) => {
    h = await behaviourHome({ decisions: [talk(`${RECAP} Anything else you need? Goodbye!`), ...more] });
    h.hosting();
    await h.arrive();
    expect(await h.say('How about we just cancel this call?')).toEqual([`${RECAP} ${MEETING_CLOSING_LINE}`]);
    expect(h.link.leaveCalls).toEqual([]);
    // The model is told that this is the wrap-up, with this turn only.
    expect(JSON.stringify(h.modelRequests().at(-1)?.input.context)).toContain('Give the wrap-up');
    return h;
  };

  it('sums up, says goodbye, and ends it for everybody when nobody has anything else', async () => {
    const home = await closing();
    const before = home.spoken().length;
    await home.pass(CLOSING_QUIET_MS + 2_000);
    expect(await home.over()).toEqual(['ended', 'asked_to_end']);
    expect(home.link.leaveCalls.map(({ reason }) => reason)).toEqual(['asked_to_end']);
    expect(home.spoken()).toHaveLength(before);
  });

  it('ends it at once after "okay"', async () => {
    const home = await closing();
    expect(await home.say('Okay, bye.')).toEqual([MEETING_ENDING_LINE]);
    expect(await home.over()).toEqual(['ended', 'asked_to_end']);
  });

  it('goes on when somebody has something else', async () => {
    const home = await closing(talk('Of course, what is it?'));
    expect(await home.say("Hold on a second, I'd like to chat about something.")).toEqual(['Of course, what is it?']);
    await home.pass(20_000);
    expect(home.link.leaveCalls).toEqual([]);
  });

  it('closes with its own words when the model has no recap', async () => {
    h = await behaviourHome({ decisions: [talk('Is there anything else?')] });
    h.hosting();
    await h.arrive();
    expect(await h.say('Please end the call.')).toEqual([`${MEETING_RECAP_LINE} ${MEETING_CLOSING_LINE}`]);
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
