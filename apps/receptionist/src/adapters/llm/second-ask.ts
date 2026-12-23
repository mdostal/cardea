// In a hosted meeting two model replies in about 26 ran into the per-call limit, and the caller heard the
// apology and had to say it again (PANT-3314). So a model request that has given no answer after a moment
// gets a second one beside it, and whichever answers first is used. The other is stopped. Both stay inside
// the one call's time limit: the second has only what is left of it.
//
// The model port returns a whole answer (no partial text), so "no text yet" is "no answer yet". A request
// that fails before the moment is reported as it is: only a slow one is worth a second request.
import { type LlmAdapter, LlmError, type LlmRequest, type LlmResponse } from '@cardea/conversation';

/** How long the first request may go without an answer before the second one starts. */
export const SECOND_ASK_MS = 3000;
/** Less time than this left of the call's limit is not worth a second request. */
const SECOND_ASK_MIN_MS = 1000;

/** `llm` with a second request beside any first one that has not answered after `afterMs`. */
export function withSecondAsk(llm: LlmAdapter, afterMs = SECOND_ASK_MS): LlmAdapter {
  return {
    ...(llm.model === undefined ? {} : { model: llm.model }),
    id: llm.id,
    ...(llm.warm === undefined ? {} : { warm: (signal: AbortSignal) => llm.warm?.(signal) ?? Promise.resolve() }),
    ...(llm.withModel === undefined
      ? {}
      : {
          withModel: (model: string) => {
            const other = llm.withModel?.(model);
            return other === undefined ? llm : withSecondAsk(other, afterMs);
          },
        }),
    generate: <T>(req: LlmRequest<T>) => askTwice(llm, req, afterMs),
  };
}

async function askTwice<T>(llm: LlmAdapter, req: LlmRequest<T>, afterMs: number): Promise<LlmResponse<T>> {
  if (afterMs <= 0 || req.timeoutMs - afterMs < SECOND_ASK_MIN_MS) return llm.generate(req);
  const stops: AbortController[] = [];
  const ask = (timeoutMs: number): Promise<LlmResponse<T>> => {
    const stop = new AbortController();
    stops.push(stop);
    return llm.generate({ ...req, timeoutMs, signal: AbortSignal.any([req.signal, stop.signal]) });
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const first = ask(req.timeoutMs);
    // A failure before the moment is reported at once; an answer is used at once.
    const quiet = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), afterMs);
    });
    const early = await Promise.race([first, quiet]);
    if (early !== undefined) return early;
    if (req.signal.aborted) return await first;
    try {
      return await Promise.any([first, ask(req.timeoutMs - afterMs)]);
    } catch (error) {
      // Both failed: the first one's reason is the one to report.
      const reason = error instanceof AggregateError ? error.errors[0] : error;
      throw reason instanceof LlmError ? reason : new LlmError('unavailable', false, 'the model adapter failed');
    }
  } finally {
    clearTimeout(timer);
    for (const stop of stops) stop.abort();
  }
}
