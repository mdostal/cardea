// The early model call (PANT-3435). A voice channel knows the other party went quiet a little before
// it knows the turn is over; the model may start on the words heard so far in that gap. This wrapper
// holds that one call. The answer is used only when the real request is the same request, so nothing
// the model saw differs from what a late call would have seen; otherwise the call is dropped, left to
// finish, and its usage reported so the budget counts it. Nothing here acts or speaks: the engine
// acts on the answer only once `generate` returns it for the final turn.
import type { EarlyCall, EarlyLlmAdapter, LlmAdapter, LlmRequest, LlmResponse } from './llm.js';

/** What a call wrote so far, and who is told of more: nobody before the real request takes it (PANT-4120). */
interface Written {
  soFar?: Readonly<Record<string, unknown>>;
  tell?: LlmRequest<unknown>['onPartial'];
}

interface Pending {
  key: string;
  schema: unknown;
  call: EarlyCall;
  answer: Promise<LlmResponse<unknown>>;
  dropped: boolean;
  written: Written;
}

/** The parts of a request that decide the answer. The signal and the timeout do not. */
const keyOf = (req: LlmRequest<unknown>): string =>
  JSON.stringify({ input: req.input, history: req.history, maxOutputTokens: req.maxOutputTokens });

/** Wraps the innermost model so a call may start early and be used, or dropped, by the real one. */
export function createEarlyModel(inner: LlmAdapter): EarlyLlmAdapter {
  let pending: Pending | undefined;

  const drop = (held: Pending): void => {
    if (held.dropped) return;
    held.dropped = true;
    held.answer.then(
      (response) => held.call.onDropped(response.usage),
      () => undefined, // A call that failed used nothing the budget can count.
    );
  };

  const take = (): Pending | undefined => {
    const held = pending;
    pending = undefined;
    return held;
  };

  const early = <T>(req: LlmRequest<T>, call: EarlyCall): void => {
    const previous = take();
    if (previous) drop(previous);
    if (req.signal.aborted) return;
    // The early request's signal is the session's: a dropped call runs on, and stops when the session ends.
    const written: Written = {};
    const onPartial: NonNullable<Written['tell']> = (soFar) => {
      written.soFar = soFar;
      written.tell?.(soFar);
    };
    const answer = inner.generate(inner.streams === true ? { ...req, onPartial } : req) as Promise<
      LlmResponse<unknown>
    >;
    answer.catch(() => undefined); // Never an unhandled rejection: the real call reports its own failure.
    const held: Pending = { key: keyOf(req), schema: req.schema, call, answer, dropped: false, written };
    pending = held;
    req.signal.addEventListener(
      'abort',
      () => {
        if (pending === held) pending = undefined;
      },
      { once: true },
    );
  };

  const generate = <T>(req: LlmRequest<T>): Promise<LlmResponse<T>> => {
    const held = take();
    if (held && !held.dropped && held.schema === req.schema && held.key === keyOf(req)) {
      // The turn was cut short before its answer came: nobody uses it, so it counts as dropped. Once
      // the answer is handed over, the caller counts it.
      const cut = () => drop(held);
      if (req.signal.aborted) cut();
      else req.signal.addEventListener('abort', cut, { once: true });
      if (req.onPartial !== undefined) {
        held.written.tell = req.onPartial;
        if (held.written.soFar !== undefined) req.onPartial(held.written.soFar);
      }
      const done = () => req.signal.removeEventListener('abort', cut);
      held.answer.then(done, done);
      return held.answer as Promise<LlmResponse<T>>;
    }
    if (held) drop(held);
    return inner.generate(req);
  };

  return {
    id: inner.id,
    ...(inner.model === undefined ? {} : { model: inner.model }),
    ...(inner.streams === undefined ? {} : { streams: inner.streams }),
    generate,
    early,
    ...(inner.warm === undefined ? {} : { warm: (signal: AbortSignal) => inner.warm?.(signal) ?? Promise.resolve() }),
    ...(inner.withModel === undefined ? {} : { withModel: (model: string) => inner.withModel?.(model) ?? inner }),
  };
}
