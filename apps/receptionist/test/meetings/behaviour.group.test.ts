// J3.140: with several people in the meeting the receptionist waits to be spoken to, however it found out
// that they are there; and nobody is asked to come who is in the meeting already.
import { afterEach, describe, expect, it } from 'vitest';
import { meetingOpening, meetingOperatorAskedLine } from '../../src/meetings/behaviour/lines.js';
import { DESK } from '../support/calendar-double.js';
import { type BehaviourHome, behaviourHome, fitCaller, INVITED, NAMES, NOTES_ONLY, talk } from './behaviour-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const OPERATOR = 'operator@example.com';
const guests = (...names: string[]) => [
  { address: DESK },
  ...names.map((name) => ({ address: `${name}@example.org` })),
];

describe('several people in a meeting (J3.140)', () => {
  it('does not talk over a group or phone somebody who is there', async () => {
    // Three others by the invitation.
    h = await behaviourHome({
      settings: { 'meetings.operator_address': OPERATOR },
      invitation: { attendees: guests('riley', 'robin', 'sam') },
      decisions: [talk('I am an AI assistant.')],
    });
    await h.arrive();
    expect(h.spoken()).toEqual([meetingOpening(INVITED, NOTES_ONLY, false)]);
    expect(await h.say('Shall we start with the cover?')).toEqual([]);
    expect(h.modelRequests()).toHaveLength(0);
    expect(await h.say('Example Studio, who are you?')).toEqual(['I am an AI assistant.']);
    await h.leave();

    // One other person, until somebody else speaks.
    h.script([talk('Thank you, Riley.'), talk('Yes, I have it.')]);
    await h.inviteAgain({ uid: 'event-0002@example.com', attendees: guests('riley') });
    await h.arrive();
    expect(h.spoken()).toEqual([meetingOpening(INVITED, NOTES_ONLY, true)]);
    expect(await h.say('Hello, this is Riley.', 'Riley')).toEqual(['Thank you, Riley.']);
    const asked = h.modelRequests().length;
    expect(await h.say('The proofs come back on Friday.', 'Robin')).toEqual([]);
    expect(await h.say('That is a day late.', 'Riley')).toEqual([]);
    expect(h.modelRequests()).toHaveLength(asked);
    expect(await h.say('Example Studio, did you get that?', 'Riley')).toEqual(['Yes, I have it.']);
    await h.leave();

    // The operator is one of the guests: they are not fetched, and a message is taken instead. Screened as a
    // call (`meetings.stance` `screen`), since taking part in a meeting takes no message.
    const { caller, decisions } = await fitCaller();
    h.script(decisions);
    await h.set('meetings.stance', 'screen');
    // Where the operator is there it holds back unless it is told to take part (PANT-4525).
    await h.set('meetings.with_operator', 'take_part');
    const heldBefore = h.conversation.length;
    await h.inviteAgain({
      uid: 'event-0003@example.com',
      attendees: [...guests('riley'), { address: OPERATOR }],
    });
    await h.arrive();
    expect(h.spoken()).toEqual([meetingOpening(INVITED, NOTES_ONLY, false, 'screen')]);
    expect(await h.say(caller[0] as string)).toEqual([]);
    await h.say(`Example Studio. ${caller[0]}`);
    for (const line of caller.slice(1)) await h.say(line);
    expect(await h.over()).toEqual(['ended', 'outcome']);
    expect((await h.record()).call).toMatchObject({ outcome: { kind: 'message_taken' } });
    expect(h.spoken()).not.toContain(meetingOperatorAskedLine(NAMES.answersFor));
    expect(h.published().some(([state]) => state === 'operator_asked')).toBe(false);
    expect(h.conversation.slice(heldBefore).filter(({ type }) => type.startsWith('forward.'))).toEqual([]);
    expect(h.dial.platformCalls).toBe(0);
  });
});
