// PANT-4120: a voice may start making the first sentence while the model writes the rest. The conversation itself is
// the same with and without it: nothing told ahead is an event, a line of the history or a reason to act.
import { describe, expect, it } from 'vitest';
import { type ConversationConfig, createEarlyModel, LlmError, type LlmRequest } from '../../src/index.js';
import { firstSentence } from '../../src/loop/words-ahead.js';
import { writingLlm } from '../../src/testing/index.js';
import { LINES, partyTurn, replies, type Step, say, scriptedLlm, start, turn } from './support.js';

const FIRST = 'Thanks, Riley.';
const WHOLE = 'Thanks, Riley. Which company are you with?';
const order = (req: LlmRequest<unknown> | undefined) =>
  Object.keys((req?.schema as unknown as { shape?: object })?.shape ?? {});

async function ahead(steps: Step[], more: Partial<ConversationConfig> = {}, hooks = {}) {
  const inner = scriptedLlm(steps);
  const told: string[] = [];
  const llm = writingLlm(inner, hooks);
  const conversation = await start({ llm, onWordsAhead: (words) => void told.push(words), ...more });
  return { inner, told, conversation };
}

it.each([
  ['Thanks, Ri', false, undefined],
  ['Thanks, Riley.', false, undefined],
  ['Thanks, Riley. W', false, 'Thanks, Riley.'],
  ['Got it. Which', false, undefined],
  ['Got it. Which company? And', false, 'Got it. Which company?'],
  ['Nice to meet you, Dr. Sample', false, undefined],
  ['  What is it about?', true, 'What is it about?'],
  ['', true, undefined],
])('the first sentence of %j (finished: %s)', (text, whole, first) => {
  expect(firstSentence(text, whole)).toBe(first);
});

describe('words told ahead of the reply', () => {
  it('come once, before the rest is written, and are no event', async () => {
    let toldAtSay = 0;
    const a = await ahead(
      [say(WHOLE)],
      {},
      {
        afterSay: () => {
          toldAtSay = a.told.length;
        },
      },
    );
    const events = await turn(a.conversation, 'I am Riley');
    expect(toldAtSay).toBe(1);
    expect(a.told).toEqual([FIRST]);
    expect(events.map((event) => event.type)).toEqual(['reply']);
    expect(replies(events)).toEqual([WHOLE]);
  });

  it('a refused reply is refused whole: the words told ahead are nowhere', async () => {
    const a = await ahead([say(WHOLE)], { guard: () => ({ verdict: 'refuse', reason: 'policy_violation' }) });
    expect(replies(await turn(a.conversation, 'I am Riley'))).toEqual([LINES.refusal]);
    expect(a.told).toEqual([FIRST]);
    expect(JSON.stringify(a.conversation.state().history)).not.toContain('Thanks');
  });

  it('a stream that breaks ends as it always did, and leaves no trace of what was written', async () => {
    const breaks = () => {
      throw new LlmError('unavailable', true, 'the stream broke');
    };
    const a = await ahead([say(WHOLE)], {}, { afterSay: breaks });
    expect(replies(await turn(a.conversation, 'I am Riley'))).toEqual([LINES.apology]);
    expect(JSON.stringify(a.conversation.state().history)).not.toContain('Thanks');
  });

  it('nothing is told of a turn that was cut off, and a listener that fails changes nothing', async () => {
    const stop = new AbortController();
    const cut = await ahead([
      async () => {
        stop.abort();
        return { value: say(WHOLE), usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'm' };
      },
    ]);
    expect(await turn(cut.conversation, 'I am Riley', stop.signal)).toEqual([]);
    expect(cut.told).toEqual([]);
    const fails = await ahead([say(WHOLE)], {
      onWordsAhead: () => {
        throw new Error('the voice is gone');
      },
    });
    expect(replies(await turn(fails.conversation, 'I am Riley'))).toEqual([WHOLE]);
  });

  it('puts what to say before the facts only for whoever listens, on a model that streams', async () => {
    const now = await ahead([say(WHOLE)], { factKeys: ['name'] });
    await turn(now.conversation, 'Hi');
    expect(order(now.inner.requests[0])).toEqual(['action', 'say', 'facts']);
    const nobody = await ahead([say(WHOLE)], { factKeys: ['name'], onWordsAhead: undefined });
    await turn(nobody.conversation, 'Hi');
    expect(order(nobody.inner.requests[0])).toEqual(['facts', 'action', 'say']);
    expect(nobody.inner.requests[0]?.onPartial).toBeUndefined();
    const whole = scriptedLlm([say(WHOLE)]);
    await turn(await start({ llm: whole, factKeys: ['name'], onWordsAhead: () => {} }), 'Hi');
    expect(order(whole.requests[0])).toEqual(['facts', 'action', 'say']);
  });

  it('an early call that wrote them already tells them when the turn takes it, not before (PANT-3435)', async () => {
    const llm = createEarlyModel(writingLlm(scriptedLlm([say(WHOLE)])));
    const told: string[] = [];
    const conversation = await start({ llm, early: true, onWordsAhead: (words) => void told.push(words) });
    conversation.anticipate(partyTurn('I am Riley'));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(told).toEqual([]);
    expect(replies(await turn(conversation, 'I am Riley'))).toEqual([WHOLE]);
    expect(told).toEqual([FIRST]);
  });
});
