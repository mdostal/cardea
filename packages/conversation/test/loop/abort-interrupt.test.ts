// S1.14: an abort of the turn or session signal abandons the model call and emits nothing;
// noteInterrupted keeps only what the caller heard.
import { describe, expect, it } from 'vitest';
import type { LlmRequest, LlmResponse, TurnDecision } from '../../src/index.js';
import { collect, partyTurn, say, scriptedLlm, start, turn } from './support.js';

/** A model call that never settles on its own, so only an abort can end the turn. */
function hangingLlm() {
  const signals: AbortSignal[] = [];
  const llm = scriptedLlm([
    (req: LlmRequest<TurnDecision>) => {
      signals.push(req.signal);
      return new Promise<LlmResponse<TurnDecision>>(() => {});
    },
  ]);
  return { llm, signals };
}

const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('abort and interrupt (S1.14)', () => {
  it('abort emits nothing', async () => {
    // The turn signal.
    const turnCase = hangingLlm();
    const a = await start({ llm: turnCase.llm });
    const controller = new AbortController();
    const pendingTurn = collect(a.handler(partyTurn('Hello'), controller.signal));
    await nextTick();
    controller.abort();
    expect(await pendingTurn).toEqual([]);
    expect(turnCase.signals[0]?.aborted).toBe(true);
    expect(a.outcome()).toBeUndefined();
    expect(a.state().history).toEqual([]);

    // The session signal, through end().
    const sessionCase = hangingLlm();
    const b = await start({ llm: sessionCase.llm });
    const pendingSession = collect(b.handler(partyTurn('Hello'), new AbortController().signal));
    await nextTick();
    expect(b.end('caller_ended')).toEqual({ action: { type: 'end', reason: 'caller_request' }, cause: 'caller_ended' });
    expect(await pendingSession).toEqual([]);
    expect(sessionCase.signals[0]?.aborted).toBe(true);
    expect(b.signal.aborted).toBe(true);
  });

  it('an already aborted turn signal does not reach the model', async () => {
    const llm = scriptedLlm([say('Hello.')]);
    const conversation = await start({ llm });
    expect(await turn(conversation, 'Hi', AbortSignal.abort())).toEqual([]);
    expect(llm.requests).toHaveLength(0);
  });

  it('interrupt keeps what was heard', async () => {
    const llm = scriptedLlm([say('Our office is open from nine until five on weekdays.'), say('Sure.')]);
    const conversation = await start({ llm });
    await turn(conversation, 'When are you open?');
    conversation.noteInterrupted('Our office is open from nine');
    expect(conversation.state().history).toEqual([
      { role: 'party', text: 'When are you open?' },
      { role: 'assistant', text: 'Our office is open from nine' },
    ]);
    await turn(conversation, 'Until when?');
    expect(llm.requests[1]?.history.at(-1)).toEqual({ role: 'assistant', text: 'Our office is open from nine' });
  });

  it('end() after an ending keeps the first outcome', async () => {
    const conversation = await start();
    const first = conversation.end('caller_ended');
    expect(conversation.end('limit')).toBe(first);
  });
});
