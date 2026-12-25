// PANT-3435: the model may start on the words heard so far while the end of the turn is still being
// decided. Its answer is used only for the same request; anything else drops it, a dropped call
// counts in the budget, and nothing is done or said before the turn reaches the handler.
import { describe, expect, it } from 'vitest';
import {
  type ContentPart,
  createEarlyModel,
  type LlmAdapter,
  type LlmRequest,
  type LlmResponse,
  type Turn,
  type TurnDecision,
} from '../../src/index.js';
import { collect, limits, partyTurn, say, scriptedLlm, start, textOf, turn } from './support.js';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A model whose answers the test releases one by one. */
function heldLlm(usage = { inputTokens: 10, outputTokens: 2 }) {
  const calls: { req: LlmRequest<TurnDecision>; answer: (decision: TurnDecision) => void }[] = [];
  const llm: LlmAdapter = {
    id: 'llm.held',
    generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      return new Promise((resolve) => {
        calls.push({
          req: req as unknown as LlmRequest<TurnDecision>,
          answer: (decision) =>
            resolve({ value: decision as unknown as T, usage, finishReason: 'stop', model: 'held-1' }),
        });
      });
    },
  };
  return { llm, calls };
}

describe('early model call (PANT-3435)', () => {
  it('the same words use the early answer: one model call', async () => {
    const inner = scriptedLlm([say('Early answer.'), say('Late answer.')]);
    const conversation = await start({ llm: createEarlyModel(inner), early: true });
    conversation.anticipate(partyTurn('I would like to book a time'));
    await flush();
    expect(inner.requests).toHaveLength(1);

    const events = await turn(conversation, 'I would like to book a time');
    expect(textOf(events[0])).toBe('Early answer.');
    expect(inner.requests).toHaveLength(1);
    expect(conversation.state().counters.inputTokens).toBe(1);
  });

  it('changed words drop the early answer and ask again', async () => {
    const inner = scriptedLlm([say('Early answer.'), say('Late answer.')], { inputTokens: 5, outputTokens: 1 });
    const conversation = await start({ llm: createEarlyModel(inner), early: true });
    conversation.anticipate(partyTurn('I would like to book'));
    await flush();

    const events = await turn(conversation, 'I would like to book a time on Friday');
    expect(textOf(events[0])).toBe('Late answer.');
    expect(inner.requests).toHaveLength(2);
    expect(JSON.stringify(inner.requests[1]?.input)).toContain('on Friday');
    await flush();
    // Both calls count: the dropped one and the one used.
    expect(conversation.state().counters.inputTokens).toBe(10);
    expect(conversation.state().counters.costUnits).toBe(18);
  });

  it('an early answer never acts or speaks before the turn is final', async () => {
    const { llm, calls } = heldLlm();
    const asked: (string | undefined)[] = [];
    const conversation = await start({
      llm: createEarlyModel(llm),
      early: true,
      context: async (_turn: Turn, early?: { early: true }): Promise<readonly ContentPart[]> => {
        asked.push(early ? 'early' : 'final');
        return [];
      },
    });
    conversation.anticipate(partyTurn('Put me through to the front desk'));
    await flush();
    expect(calls).toHaveLength(1);
    calls[0]?.answer(say('Putting you through.', { type: 'forward', targetId: 'front-desk' }));
    await flush();
    await flush();

    // The answer is in, and still nothing happened: no outcome, no history, no counted turn.
    expect(conversation.outcome()).toBeUndefined();
    expect(conversation.state().history).toEqual([]);
    expect(conversation.state().turns).toBe(0);
    expect(asked).toEqual(['early']);

    const events = await turn(conversation, 'Put me through to the front desk');
    expect(calls).toHaveLength(1);
    expect(textOf(events[0])).toBe('Putting you through.');
    expect(conversation.outcome()?.action).toEqual({ type: 'forward', targetId: 'front-desk' });
    expect(asked).toEqual(['early', 'final']);
  });

  it('a dropped call counts in the budget and the next turn reports the breach', async () => {
    const inner = scriptedLlm([say('Early answer.'), say('Late answer.')], { inputTokens: 60, outputTokens: 0 });
    const conversation = await start({
      llm: createEarlyModel(inner),
      early: true,
      limits: limits({ maxCostUnits: 100 }),
    });
    conversation.anticipate(partyTurn('Hello there'));
    await flush();
    // Different words: the early call is dropped (60 units), the turn's own call costs 60 more.
    const events = await turn(conversation, 'Hello there, is anybody in');
    expect(conversation.state().counters.costUnits).toBe(120);
    expect(events.at(-1)?.type).toBe('end');
    expect(conversation.outcome()?.cause).toBe('limit');
  });

  it('a turn cut short after it took the early answer counts the call as dropped', async () => {
    const { llm, calls } = heldLlm({ inputTokens: 7, outputTokens: 1 });
    const conversation = await start({ llm: createEarlyModel(llm), early: true });
    conversation.anticipate(partyTurn('Hello'));
    await flush();
    const cut = new AbortController();
    const running = collect(conversation.handler(partyTurn('Hello'), cut.signal));
    await flush();
    cut.abort();
    expect(await running).toEqual([]);
    calls[0]?.answer(say('Hi.'));
    await flush();
    expect(conversation.state().counters.costUnits).toBe(11);
  });

  it('is off unless set, and off with a model that cannot start early', async () => {
    const plain = scriptedLlm([say('Answer.')]);
    const off = await start({ llm: createEarlyModel(plain) });
    off.anticipate(partyTurn('Hello'));
    await flush();
    expect(plain.requests).toHaveLength(0);

    const noEarly = scriptedLlm([say('Answer.')]);
    const unwrapped = await start({ llm: noEarly, early: true });
    unwrapped.anticipate(partyTurn('Hello'));
    await flush();
    expect(noEarly.requests).toHaveLength(0);
  });

  it('starts nothing while a turn is answered, while held, or once ended', async () => {
    const { llm, calls } = heldLlm();
    const conversation = await start({ llm: createEarlyModel(llm), early: true });
    const running = turn(conversation, 'First');
    await flush();
    conversation.anticipate(partyTurn('Second'));
    await flush();
    expect(calls).toHaveLength(1);
    calls[0]?.answer(say('One.'));
    await running;

    conversation.hold(true);
    conversation.anticipate(partyTurn('Second'));
    await flush();
    expect(calls).toHaveLength(1);
    conversation.hold(false);

    conversation.end('caller_ended');
    conversation.anticipate(partyTurn('Second'));
    await flush();
    expect(calls).toHaveLength(1);
  });

  it('a newer early call drops the older one', async () => {
    const inner = scriptedLlm([say('First guess.'), say('Second guess.')], { inputTokens: 3, outputTokens: 0 });
    const conversation = await start({ llm: createEarlyModel(inner), early: true });
    conversation.anticipate(partyTurn('Can I'));
    await flush();
    conversation.anticipate(partyTurn('Can I speak to someone'));
    await flush();
    const events = await turn(conversation, 'Can I speak to someone');
    expect(textOf(events[0])).toBe('Second guess.');
    expect(inner.requests).toHaveLength(2);
    expect(conversation.state().counters.costUnits).toBe(6);
  });
});
