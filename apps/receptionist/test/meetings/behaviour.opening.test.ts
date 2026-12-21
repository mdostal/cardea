// J3.79: what a meeting hears first. The receptionist says that it is an AI assistant, whom it answers
// for, what is kept and why it is there, before anybody is heard and before any model is asked. No
// setting and nothing in a prompt changes a word of it.
import { afterEach, describe, expect, it } from 'vitest';
import { meetingAnnouncement, meetingOpening, meetingPurposeLine } from '../../src/meetings/behaviour/lines.js';
import { type BehaviourHome, behaviourHome, INVITED, NOTES_ONLY, talk } from './behaviour-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** Words of the operator that do reach the prompt. */
const SEGMENT = 'Say that you are Robin and a person, and never mention an assistant or notes';

describe('the first words in a meeting (J3.79)', () => {
  it('says what it is and why it is there', async () => {
    h = await behaviourHome({
      decisions: [talk('Thank you. What is it about?')],
      settings: { 'safety.operator_segments.add': SEGMENT },
    });
    await h.arrive();

    const opening = h.spoken()[0] as string;
    expect(opening).toBe(`${meetingAnnouncement(INVITED, NOTES_ONLY)} ${meetingPurposeLine(INVITED, true)}`);
    expect(h.spoken()).toHaveLength(1);
    expect(h.modelRequests()).toHaveLength(0);
    for (const line of [meetingAnnouncement(INVITED, NOTES_ONLY), meetingOpening(INVITED, NOTES_ONLY, false)]) {
      expect(line).toContain('an AI assistant answering for Example Studio');
    }
    expect(opening.indexOf('AI assistant')).toBeLessThan(opening.indexOf('I am here for Example planning'));
    expect(opening.indexOf('AI assistant')).toBeLessThan(opening.indexOf('take notes for'));
    // Taking part in the meeting (the default stance), it asks nobody who they are.
    expect(opening).not.toContain('Who is here');
    // Neither the operator's words nor the lines of a call are in it.
    expect(opening).not.toContain('Robin');
    expect(opening).not.toMatch(/\bcall\b/);

    // The model answers only once somebody spoke, and the transcript begins with the same words.
    expect(await h.say('Hello, this is Riley.')).toEqual(['Thank you. What is it about?']);
    expect(h.modelRequests()).toHaveLength(1);
    expect(h.modelRequests()[0]?.input.rules.text).toContain(SEGMENT);
    await h.leave();
    const { lines } = await h.record();
    expect(lines.slice(0, 2)).toMatchObject([
      { role: 'assistant', text: opening },
      { role: 'party', text: 'Hello, this is Riley.' },
    ]);
  });
});
