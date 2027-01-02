// S1.13: the first model failure apologises, the second in a row hands off to take_message;
// a malformed answer gets one repair retry before it counts.
import { describe, expect, it } from 'vitest';
import { LlmError, type LlmErrorKind } from '../../src/index.js';
import { LINES, replies, say, scriptedLlm, start, turn } from './support.js';

const error = (kind: LlmErrorKind) => new LlmError(kind, kind !== 'invalid_output', `fake ${kind}`);

describe('model failure (S1.13)', () => {
  it.each(['timeout', 'unavailable', 'invalid_output'] as const)(
    'two failures hand off to take_message (%s)',
    async (kind) => {
      const conversation = await start({ llm: scriptedLlm([error(kind)]) });

      const first = await turn(conversation, 'Hello');
      expect(replies(first)).toEqual([LINES.apology]);
      expect(first.map((e) => e.type)).toEqual(['reply']);

      const second = await turn(conversation, 'Hello?');
      expect(replies(second)).toEqual([LINES.handoff]);
      expect(second.at(-1)?.type).toBe('end');
      expect(conversation.outcome()).toMatchObject({ cause: 'model_failure', action: { type: 'take_message' } });
      expect(conversation.state().counters.modelFailures).toBe(2);
    },
  );

  it('a success between failures resets the count', async () => {
    // A timeout is asked once more (PANT-3706), so each failed turn takes two calls.
    const conversation = await start({
      llm: scriptedLlm([error('timeout'), error('timeout'), say('Here I am.'), error('timeout')]),
    });
    expect(replies(await turn(conversation, 'one'))).toEqual([LINES.apology]);
    expect(replies(await turn(conversation, 'two'))).toEqual(['Here I am.']);
    expect(replies(await turn(conversation, 'three'))).toEqual([LINES.apology]);
    expect(conversation.outcome()).toBeUndefined();
  });

  it('one repair retry', async () => {
    const llm = scriptedLlm([error('invalid_output'), say('Fixed answer.')]);
    const conversation = await start({ llm });
    expect(replies(await turn(conversation, 'Hello'))).toEqual(['Fixed answer.']);
    expect(llm.requests).toHaveLength(2);
    const notices = llm.requests[1]?.input.context.filter((part) => part.origin === 'system_notice') ?? [];
    expect(notices.some((part) => part.type === 'text' && part.text.includes('required format'))).toBe(true);
    expect(conversation.state().counters.modelFailures).toBe(0);
  });

  it('an answer that fails the schema counts as invalid output, even from an adapter that skipped parsing', async () => {
    const llm = scriptedLlm([{ say: 'x', action: { type: 'forward', targetId: '+1 303 555 0100' } } as never]);
    const conversation = await start({ llm });
    expect(replies(await turn(conversation, 'Hello'))).toEqual([LINES.apology]);
    expect(llm.requests).toHaveLength(2); // the original call and one repair
  });

  it('other errors are not retried and count as a failure', async () => {
    const llm = scriptedLlm([
      () => {
        throw new Error('adapter bug');
      },
    ]);
    const conversation = await start({ llm });
    expect(replies(await turn(conversation, 'Hello'))).toEqual([LINES.apology]);
    expect(llm.requests).toHaveLength(1);
  });
});
