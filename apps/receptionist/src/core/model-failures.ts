// Why a model did not answer, for the operator (PANT-2524). The conversation goes on without the answer (it
// apologises, then takes a message), which to a listener sounds like a bad line; a wrong key and an unknown
// model sound the same. The adapter has already put the cause in fixed words that hold no key, no request
// and no answer, so those are what is passed on here.
import { type LlmAdapter, LlmError, type LlmRequest, type LlmResponse } from '@cardea/conversation';

/** The adapter, telling `failed` of each call that got no answer; a call its caller gave up is not one. */
export function reportingModel(model: LlmAdapter, failed: (error: LlmError) => void): LlmAdapter {
  return Object.freeze({
    ...model,
    async generate(request) {
      try {
        return await model.generate(request);
      } catch (error) {
        if (!request.signal.aborted) {
          failed(error instanceof LlmError ? error : new LlmError('unavailable', false, 'the model adapter failed'));
        }
        throw error;
      }
    },
  } satisfies LlmAdapter);
}

/** How long a spoken turn waits for a hosted model before it asks a second time. */
export const HEDGE_AFTER_MS = 2500;

/**
 * Asks the same model again when it has not answered after `afterMs`, and takes whichever answers first
 * (PANT-3314): in a real meeting two replies out of 26 ran into the time limit, and the caller had to repeat.
 * A model that failed before that is not asked twice; the limit of the turn holds for both requests.
 */
export function hedgedModel(model: LlmAdapter, afterMs = HEDGE_AFTER_MS): LlmAdapter {
  return Object.freeze({
    ...model,
    generate<T>(request: LlmRequest<T>): Promise<LlmResponse<T>> {
      if (request.timeoutMs <= afterMs) return model.generate(request);
      return new Promise((resolve, reject) => {
        const other = new AbortController();
        const signal = AbortSignal.any([request.signal, other.signal]);
        let open = 1;
        let first: unknown;
        const settle = () => {
          clearTimeout(timer);
          request.signal.removeEventListener('abort', settle);
        };
        const ask = (timeoutMs: number) =>
          model.generate({ ...request, timeoutMs, signal }).then(
            (answer) => {
              settle();
              resolve(answer);
              other.abort();
            },
            (error) => {
              first ??= error;
              open -= 1;
              if (open > 0) return;
              settle();
              reject(first);
            },
          );
        const timer = setTimeout(() => {
          open += 1;
          void ask(request.timeoutMs - afterMs);
        }, afterMs);
        request.signal.addEventListener('abort', settle, { once: true });
        void ask(request.timeoutMs);
      });
    },
  } satisfies LlmAdapter);
}

/** The line a person at a terminal reads, and what to do about it. */
export function modelFailureLine(slug: string, error: LlmError): string {
  const change = `To change the model or its key: cardea settings wizard ${slug} llm`;
  return `(for you: the model did not answer. ${error.message}. ${change})`;
}
