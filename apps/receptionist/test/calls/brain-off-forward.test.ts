// PANT-2904: with the brain off (`brain.mode quick`, or no stronger model), a call finishes exactly as before there was a brain. A
// forward is recorded without waiting on any thought, timer or extra step: the phone channel's forward
// tests read the outcome right after the bridge, and an extra wait there lost it. Invented text only.
import type { LlmAdapter, LlmRequest, ThoughtRecord } from '@cardea/conversation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCallHost, thoughtsToSettle } from '../../src/calls/host.js';
import { ATTESTED, drain, engineConfig, partyTurn, recordingSink } from './support.js';

const THOUGHT: ThoughtRecord = {
  id: 't1',
  kind: 'answer',
  question: 'A question?',
  status: 'thinking',
  details: 0,
  askedAtMs: 0,
};

afterEach(() => {
  vi.useRealTimers();
});

describe('PANT-2904 brain off: no change to forward', () => {
  it('finishing waits for thoughts only when the call had some', () => {
    const settled = vi.fn(async () => [THOUGHT]);
    expect(thoughtsToSettle({})).toEqual({});
    expect(thoughtsToSettle({ thoughts: () => [], settled })).toEqual({});
    expect(settled).not.toHaveBeenCalled();
    const waits = thoughtsToSettle({ thoughts: () => [THOUGHT], settled });
    expect(waits.thoughts).toBeTypeOf('function');
  });

  it('a forward with the brain off is recorded at once, with no timer and no thought field', async () => {
    vi.useFakeTimers();
    const requests: LlmRequest<unknown>[] = [];
    const llm: LlmAdapter = {
      id: 'llm.test',
      async generate<T>(req: LlmRequest<T>) {
        requests.push(req as LlmRequest<unknown>);
        const after = [{ summary: 'They asked for the desk.' }].find((one) => req.schema.safeParse(one).success);
        const value = req.schema.parse(
          after ?? { say: 'Putting you through.', action: { type: 'forward', targetId: 'desk' }, facts: {} },
        );
        return { value, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'test' };
      },
    };
    const sink = recordingSink();
    const host = createCallHost({
      engine: engineConfig(llm),
      finish: { summary: { llm }, sink, newMessageId: () => 'm1', now: () => '2026-12-18T10:00:00.000Z' },
      newSessionId: () => 'brain-off-1',
    });
    const live = await host.begin({ channelSessionRef: 'line-1', contact: ATTESTED });
    await drain(live.handler(partyTurn(live.sessionId, ATTESTED, 'Put me through, please.'), live.signal));
    expect(live.outcome()?.action).toEqual({ type: 'forward', targetId: 'desk' });
    // The turn was asked for no thought: the schema without a brain refuses one.
    expect(requests[0]?.schema.safeParse({ facts: {}, thought: null, action: null, say: 'Hello.' }).success).toBe(
      false,
    );

    const outcome = await live.finish({
      by: 'forward_result',
      result: { targetId: 'desk', mode: 'cold', reached: 'yes' },
    });
    expect(outcome).toEqual({ kind: 'forwarded', targetId: 'desk', mode: 'cold', reached: 'yes' });
    expect(sink.entries.map((entry) => entry.outcome)).toEqual([outcome]);
    // Nothing was left waiting: no deadline, no thoughts timer.
    expect(vi.getTimerCount()).toBe(0);
  });
});
