// PANT-3314: a model request with no answer after a moment gets a second one beside it; the first answer wins.
import { type LlmAdapter, LlmError, type LlmRequest, type LlmResponse } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { SECOND_ASK_MS, withSecondAsk } from '../../../src/adapters/llm/second-ask.js';

const answer = (say: string): LlmResponse<{ say: string }> => ({
  value: { say },
  usage: { inputTokens: 1, outputTokens: 1 },
  finishReason: 'stop',
  model: 'scripted',
});

const request = (timeoutMs = 2000, signal = new AbortController().signal) =>
  ({ timeoutMs, signal }) as unknown as LlmRequest<{ say: string }>;

/** A model whose n-th request does what `plans[n]` says, after its delay; it records each request. */
function model(plans: { ms: number; say?: string; fail?: LlmError | Error }[]) {
  const seen: { timeoutMs: number; aborted: () => boolean }[] = [];
  const llm: LlmAdapter = {
    id: 'scripted',
    async generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      const plan = plans[seen.length] ?? { ms: 0, say: 'extra' };
      seen.push({ timeoutMs: req.timeoutMs, aborted: () => req.signal.aborted });
      await new Promise((resolve) => setTimeout(resolve, plan.ms));
      if (plan.fail) throw plan.fail;
      return answer(plan.say ?? '') as LlmResponse<T>;
    },
  };
  return { llm, seen };
}

describe('second model request (PANT-3314)', () => {
  it('starts after three seconds by default', () => {
    expect(SECOND_ASK_MS).toBe(3000);
  });

  it('an answer in time is used, and no second request is made', async () => {
    const { llm, seen } = model([{ ms: 5, say: 'first' }]);
    const reply = await withSecondAsk(llm, 100).generate(request());
    expect(reply.value.say).toBe('first');
    expect(seen).toHaveLength(1);
  });

  it('a slow first request gets a second one with what is left of the limit; the first answer wins', async () => {
    const { llm, seen } = model([
      { ms: 400, say: 'slow' },
      { ms: 10, say: 'second' },
    ]);
    const reply = await withSecondAsk(llm, 50).generate(request(2000));
    expect(reply.value.say).toBe('second');
    expect(seen.map(({ timeoutMs }) => timeoutMs)).toEqual([2000, 1950]);
    // The slow one is stopped.
    expect(seen[0]?.aborted()).toBe(true);
  });

  it('the first may still win after the second started', async () => {
    const { llm } = model([
      { ms: 80, say: 'first' },
      { ms: 400, say: 'second' },
    ]);
    expect((await withSecondAsk(llm, 50).generate(request())).value.say).toBe('first');
  });

  it('a failure before the moment is reported at once, without a second request', async () => {
    const { llm, seen } = model([{ ms: 5, fail: new LlmError('auth', false, 'no key') }]);
    await expect(withSecondAsk(llm, 100).generate(request())).rejects.toMatchObject({ kind: 'auth' });
    expect(seen).toHaveLength(1);
  });

  it('both failing reports the first one', async () => {
    const { llm } = model([
      { ms: 100, fail: new LlmError('timeout', true, 'slow') },
      { ms: 10, fail: new LlmError('unavailable', true, 'down') },
    ]);
    await expect(withSecondAsk(llm, 50).generate(request())).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('too little time left for a second request makes none', async () => {
    const { llm, seen } = model([{ ms: 100, say: 'only' }]);
    expect((await withSecondAsk(llm, 50).generate(request(900))).value.say).toBe('only');
    expect(seen).toHaveLength(1);
  });
});
