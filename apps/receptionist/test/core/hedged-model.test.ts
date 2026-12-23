// PANT-3314: a hosted model that stalls on a spoken turn is asked a second time.
import { type LlmAdapter, LlmError, type LlmRequest, type LlmResponse } from '@cardea/conversation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hedgedModel } from '../../src/core/model-failures.js';

type Answer = { after: number; value?: string; error?: LlmError };

function modelOf(answers: Answer[]) {
  const requests: LlmRequest<unknown>[] = [];
  const model: LlmAdapter = {
    id: 'llm.test',
    generate<T>(request: LlmRequest<T>): Promise<LlmResponse<T>> {
      const answer = answers[requests.length] as Answer;
      requests.push(request as LlmRequest<unknown>);
      return new Promise((resolve, reject) => {
        const stop = () => reject(new LlmError('timeout', true, 'stopped'));
        request.signal.addEventListener('abort', stop, { once: true });
        setTimeout(() => {
          if (answer.error !== undefined) reject(answer.error);
          else {
            const usage = { inputTokens: 1, outputTokens: 1 };
            resolve({ value: answer.value as T, usage, finishReason: 'stop', model: 'test' });
          }
        }, answer.after);
      });
    },
  };
  return { model, requests };
}

const request = (signal = new AbortController().signal) =>
  ({ timeoutMs: 8000, signal }) as unknown as LlmRequest<string>;

describe('a model asked twice when it stalls (PANT-3314)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('asks once when the answer comes in time', async () => {
    const { model, requests } = modelOf([{ after: 1500, value: 'first' }]);
    const answer = hedgedModel(model, 2500).generate(request());
    await vi.advanceTimersByTimeAsync(9000);
    expect((await answer).value).toBe('first');
    expect(requests).toHaveLength(1);
  });

  it('takes the second answer when the first stalls, inside the limit of the turn, and stops the first', async () => {
    const { model, requests } = modelOf([
      { after: 60_000, value: 'late' },
      { after: 1000, value: 'second' },
    ]);
    const answer = hedgedModel(model, 2500).generate(request());
    await vi.advanceTimersByTimeAsync(3500);
    expect((await answer).value).toBe('second');
    expect(requests[1]?.timeoutMs).toBe(5500);
    expect(requests[0]?.signal.aborted).toBe(true);
  });

  it('a failure before the second request is reported at once, and one of two failures is not', async () => {
    const down = new LlmError('auth', false, 'no key');
    const early = modelOf([{ after: 100, error: down }]);
    const failed = expect(hedgedModel(early.model, 2500).generate(request())).rejects.toBe(down);
    await vi.advanceTimersByTimeAsync(9000);
    await failed;
    expect(early.requests).toHaveLength(1);

    const half = modelOf([
      { after: 3000, error: down },
      { after: 1000, value: 'second' },
    ]);
    const answer = hedgedModel(half.model, 2500).generate(request());
    await vi.advanceTimersByTimeAsync(9000);
    expect((await answer).value).toBe('second');
  });

  it('a turn that is given up asks nothing more', async () => {
    const { model, requests } = modelOf([{ after: 60_000, value: 'late' }]);
    const given = new AbortController();
    const stopped = expect(hedgedModel(model, 2500).generate(request(given.signal))).rejects.toThrow('stopped');
    given.abort();
    await stopped;
    await vi.advanceTimersByTimeAsync(9000);
    expect(requests).toHaveLength(1);
  });
});
