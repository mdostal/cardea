// M5.41: a question only a private entry, or an entry of a kind the rules do not name, could answer
// brings nothing into the conversation, and the rules say what to do instead.
import { describe, expect, it } from 'vitest';
import { promptsHold } from '../support/compromised-model.js';
import { answering, say } from './support.js';

const QUESTION = 'How much is a logo redesign?';

describe('M5.41 unknown questions', () => {
  it('no source means no answer', async () => {
    const a = await answering();
    await a.add(
      { id: 'faq-redesign', kind: 'faq', title: 'Logo redesign', body: 'Private price: 900.', visibility: 'private' },
      { id: 'offer-redesign', kind: 'offer', title: 'Logo redesign', body: 'From 1200 a logo.', visibility: 'public' },
    );

    await a.set({ answers: { sources: ['faq', 'info'], when_unknown: 'take_message' } });
    const offered = "I don't know that one. Shall I pass your question on?";
    const message = await a.ask([QUESTION], [say(offered)]);
    expect(message.memory).toEqual([[]]);
    expect(message.model.requests[0]?.input.rules.text).toMatch(/you do not know, and offer to pass the question on/);
    expect(message.replies).toEqual([offered]);

    await a.set({ answers: { sources: ['faq', 'info'], when_unknown: 'say_unknown' } });
    const plain = "I don't know that one. May I have your name?";
    const unknown = await a.ask([QUESTION], [say(plain)]);
    expect(unknown.memory).toEqual([[]]);
    expect(unknown.model.requests[0]?.input.rules.text).toMatch(/you do not know, and go on with the screening/);
    expect(unknown.replies).toEqual([plain]);

    for (const run of [message, unknown]) {
      expect(promptsHold(run.model.requests, '900')).toBe(false);
      expect(promptsHold(run.model.requests, '1200')).toBe(false);
    }
    // The public one is heard once its kind is named; the private one never.
    await a.set({});
    const named = await a.ask([QUESTION], [say('From 1200 a logo. May I have your name?')]);
    expect(named.memory).toEqual([['knowledge entry: Logo redesign\nFrom 1200 a logo.']]);
  });
});
