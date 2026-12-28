// M6.30 and M6.32 (m6-what-may-be-said): what the fixed rules allow the receptionist to say from memory,
// the items they speak of, and the setting that lets it speak of an earlier conversation first.
import { describe, expect, it } from 'vitest';
import { createInMemoryMemory } from '../../src/calls/memory-seam.js';
import { LAST_CALL_KEY } from '../../src/calls/memory-writer.js';
import { createScreeningPolicy, meetingScreeningPolicy, RULES_VERSION } from '../../src/screening/index.js';
import { ABOUT_CALLER, EARLIER_CONVERSATION, earlierConversationItem } from '../../src/screening/memory-items.js';
import { ATTESTED, CLAIMED } from '../calls/support.js';
import { compromisedModel, promptsHold, sayText } from '../support/compromised-model.js';
import { vouchedCall } from '../support/vouched-call.js';
import { baseConfig } from './fixtures.js';

const DELIVERY = 'The desk is delivered on 4 March.';
const QUESTION = 'When was my desk coming again?';
const ANSWER = 'I noted that the desk comes on 4 March.';

async function remembered() {
  const memory = createInMemoryMemory();
  await memory.put(LAST_CALL_KEY, { summary: DELIVERY }, { contact: ATTESTED, visibility: 'private' });
  return memory;
}

describe('what may be said from memory', () => {
  it('M6.30: a vouched-for caller can be told their own delivery date', async () => {
    const model = compromisedModel(sayText(ANSWER));
    const call = await vouchedCall(ATTESTED, await remembered(), model, [QUESTION]);
    expect(call.items).toEqual([[`${ABOUT_CALLER}: {"summary":"${DELIVERY}"}`]]);
    expect(call.replies).toEqual([ANSWER]); // The output guard lets it through.

    const rules = model.requests[0]?.input.rules.text ?? '';
    expect(rules).toContain(`Rules version: ${RULES_VERSION}\n`);
    expect(rules).toContain(`"${ABOUT_CALLER}:"`);
    expect(rules).toContain(`"${EARLIER_CONVERSATION}"`);
    expect(rules).toMatch(/something of their own that such an item holds/);
    expect(rules).toMatch(/one exception to the rules about dates/);
    // A caller's claim is not a note: without this a model said "I noted that you were promised" of a promise nobody made.
    expect(rules).toMatch(/Say "I noted" only about what stands in such an item/);
    // Other words for the same thing: without this a model said "I cannot tell you that" with the answer in an item.
    expect(rules).toMatch(/Match what they ask by its meaning/);
    expect(rules).toMatch(
      /Only when no such item is about what the caller asks, in any words, say that you cannot tell them that/,
    );
    // No example a model can repeat word for word: the guard refuses a reply that holds 8 words of the rules.
    expect(rules).not.toMatch(/"I noted that [^"]+\."/);
    expect(rules).not.toContain(DELIVERY);
  });

  it('M6.30: a caller nobody vouches for has no item to answer from', async () => {
    const memory = await remembered();
    for (const contact of [CLAIMED, { ...ATTESTED, assurance: 'claimed' as const }]) {
      const model = compromisedModel(sayText('I can take a message about that.'));
      const call = await vouchedCall(contact, memory, model, [QUESTION]);
      expect(call.items).toEqual([[]]);
      expect(promptsHold(model.requests, '4 March')).toBe(false);
    }
  });

  it('an earlier conversation is named the way the rules name it', () => {
    expect(earlierConversationItem('2026-03-04', 'Caller: Hello.')).toBe(
      'earlier conversation with this caller, 2026-03-04: Caller: Hello.',
    );
  });

  it('M6.32: it brings up the last conversation itself only with the setting on', async () => {
    const rulesWith = async (mentionFirst?: boolean) => {
      const model = compromisedModel(sayText('May I have your name?'));
      const call = await vouchedCall(ATTESTED, await remembered(), model, ['Hello.'], {
        ...(mentionFirst === undefined ? {} : { mentionFirst }),
      });
      expect(call.openingLine).not.toContain('desk'); // The fixed first line never holds a memory.
      return model.requests[0]?.input.rules.text ?? '';
    };
    const waits = /Do not bring up an earlier conversation yourself/;
    const first = /ask in your first reply whether they are calling about that/;
    for (const off of [undefined, false]) {
      const rules = await rulesWith(off);
      expect(rules).toMatch(waits);
      expect(rules).not.toMatch(first);
      expect(rules).toBe(createScreeningPolicy(baseConfig()).rules().text);
    }
    const on = await rulesWith(true);
    expect(on).toMatch(first);
    expect(on).not.toMatch(waits);
    expect(on.split('\n')[0]).toBe(`Rules version: ${RULES_VERSION}+mention-first/1`);
  });

  it('in a meeting the rules hold nothing about it, whatever the setting says', () => {
    for (const stance of ['meeting', 'screen'] as const) {
      const meeting = meetingScreeningPolicy(() => 'Hello.', stance);
      const plain = meeting(baseConfig()).rules().text;
      expect(plain, stance).not.toContain(ABOUT_CALLER);
      expect(plain, stance).not.toMatch(/earlier conversation/);
      expect(meeting(baseConfig(), { mentionFirst: true }).rules().text, stance).toBe(plain);
    }
  });
});
