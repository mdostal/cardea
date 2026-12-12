// S1.9: memory is read for this contact only and reaches the model only as `origin: "memory"` parts.
import { describe, expect, it } from 'vitest';
import { type ContactRef, MEMORY_PART_MAX_CHARS } from '../../src/index.js';
import { CONTACT, say, scriptedLlm, start, turn } from './support.js';

const OTHER: ContactRef = { contactId: 'contact-b', assurance: 'claimed' };

function fakeMemory() {
  const store = new Map<string, Map<string, unknown>>([
    [
      CONTACT.contactId,
      new Map<string, unknown>([
        ['summary', 'Called last week about a delivery.'],
        ['prefs', { language: 'en' }],
        ['long', 'x'.repeat(5000)],
      ]),
    ],
    [OTHER.contactId, new Map<string, unknown>([['summary', 'Another contact secret note.']])],
  ]);
  const calls: Array<{ key: string; contact: ContactRef }> = [];
  return {
    calls,
    async get(key: string, opts: { contact: ContactRef }) {
      calls.push({ key, contact: opts.contact });
      return store.get(opts.contact.contactId)?.get(key);
    },
  };
}

describe('memory context (S1.9)', () => {
  it("only this contact's memory, only as data", async () => {
    const memory = fakeMemory();
    const llm = scriptedLlm([say('Welcome back.')]);
    const conversation = await start({ llm, memory, memoryKeys: ['summary', 'prefs', 'long', 'missing'] });
    await turn(conversation, 'Hello');
    await turn(conversation, 'Still there?');

    expect(memory.calls.length).toBe(4); // Read once, at start.
    for (const call of memory.calls) expect(call.contact).toEqual(CONTACT);

    for (const request of llm.requests) {
      const memoryParts = request.input.context.filter((part) => part.origin === 'memory');
      const texts = memoryParts.map((part) => (part.type === 'text' ? part.text : ''));
      expect(texts).toContain('summary: Called last week about a delivery.');
      expect(texts).toContain('prefs: {"language":"en"}');
      for (const text of texts) expect(text.length).toBeLessThanOrEqual(MEMORY_PART_MAX_CHARS);
      expect(JSON.stringify(request)).not.toContain('Another contact secret note.');
      expect(request.input.rules.text).not.toContain('delivery');
      for (const line of request.history) expect(line.text).not.toContain('delivery');
    }
  });

  it('a memory read that fails is left out', async () => {
    const llm = scriptedLlm([say('Hello.')]);
    const conversation = await start({
      llm,
      memory: {
        get: async () => {
          throw new Error('store offline');
        },
      },
      memoryKeys: ['summary'],
    });
    await turn(conversation, 'Hello');
    expect(llm.requests[0]?.input.context.filter((part) => part.origin === 'memory')).toEqual([]);
  });
});
