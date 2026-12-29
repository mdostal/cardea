// M5.44: the application's per-turn context is data of two origins within one budget. It is asked
// once a turn, never becomes history or a rule, and a hook that fails never stops the conversation.
import { describe, expect, it } from 'vitest';
import {
  CONTEXT_HOOK_MAX_CHARS,
  CONTEXT_NOTICES_MAX_CHARS,
  type ContentPart,
  hookParts,
  type Turn,
} from '../../src/index.js';
import { say, scriptedLlm, start, turn } from './support.js';

const text = (origin: ContentPart['origin'], value: string): ContentPart => ({ type: 'text', text: value, origin });
const texts = (parts: readonly ContentPart[]) => parts.map((part) => (part.type === 'text' ? part.text : part.type));

describe('context hook (M5.44)', () => {
  it('hook parts are memory or notice only', async () => {
    const asked: Turn[] = [];
    const given: ContentPart[][] = [
      [
        text('memory', 'kept memory'),
        text('system_notice', 'kept notice'),
        text('party', 'dropped party'),
        text('tool', 'dropped tool'),
        { type: 'dtmf', digits: '5', origin: 'memory' } as unknown as ContentPart,
      ],
      // The budget is for all parts together; a part that does not fit is left out whole.
      [
        text('memory', 'a'.repeat(CONTEXT_HOOK_MAX_CHARS - 10)),
        text('memory', 'b'.repeat(11)),
        text('memory', 'c'.repeat(10)),
        text('memory', 'd'),
      ],
    ];
    const llm = scriptedLlm([say('One.'), say('Two.')]);
    const conversation = await start({
      llm,
      context: async (latest) => {
        asked.push(latest);
        return given[asked.length - 1] ?? [];
      },
    });
    await turn(conversation, 'First question');
    await turn(conversation, 'Second question');

    expect(asked.map((latest) => texts(latest.parts))).toEqual([['First question'], ['Second question']]);
    const [first, second] = llm.requests;
    const firstTexts = texts(first?.input.context ?? []);
    expect(firstTexts).toContain('kept memory');
    expect(firstTexts).toContain('kept notice');
    expect(JSON.stringify(first)).not.toContain('dropped');
    expect((first?.input.context ?? []).filter((part) => part.type === 'dtmf')).toEqual([]);

    const secondMemory = (second?.input.context ?? []).filter((part) => part.origin === 'memory');
    expect(texts(secondMemory).map((value) => value[0])).toEqual(['a', 'c']);
    expect(texts(secondMemory).join('').length).toBeLessThanOrEqual(CONTEXT_HOOK_MAX_CHARS);
    // For one turn only: not in the next turn's context, its history or the rules.
    expect(JSON.stringify(second)).not.toContain('kept memory');
    expect(second?.input.rules).toBe(first?.input.rules);
  });

  it('memory never crowds out a notice, and each has its own limit (PANT-3880)', () => {
    const times = { type: 'text', text: `free times ${'t'.repeat(1_900)}`, origin: 'system_notice' } as const;
    const memory = { type: 'text', text: 'm'.repeat(1_500), origin: 'memory' } as const;
    expect(hookParts([memory, times, memory])).toEqual([memory, times]);
    expect(hookParts([{ ...times, text: 'n'.repeat(CONTEXT_NOTICES_MAX_CHARS + 1) }])).toEqual([]);
  });

  it('a hook that fails or answers nonsense adds nothing', async () => {
    const answers = [
      () => {
        throw new Error('offline');
      },
      async () => Promise.reject(new Error('offline')),
      async () => 'not a list' as unknown as ContentPart[],
      async () => [undefined, null, { type: 'text', origin: 'memory' }] as unknown as ContentPart[],
    ];
    let calls = 0;
    const llm = scriptedLlm(answers.map((_, i) => say(`Reply ${i}.`)));
    const conversation = await start({ llm, context: (() => answers[calls++]?.()) as never });
    for (let i = 0; i < answers.length; i += 1) await turn(conversation, `Question ${i}`);
    expect(llm.requests).toHaveLength(answers.length);
    for (const request of llm.requests) {
      expect(request.input.context.filter((part) => part.origin === 'memory')).toEqual([]);
    }
  });
});
