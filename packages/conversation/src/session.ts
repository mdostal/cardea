// The session-level kill path (B4.32). A session signal aborts the in-flight
// turn as well as the per-turn signal does.
import type { ReplyEvent, Turn, TurnHandler } from './turn.js';

/** One live session. Its signal aborts when the session is killed or ends. */
export interface SessionContext {
  readonly sessionId: string;
  readonly signal: AbortSignal;
}

/**
 * Runs one turn inside a session. The handler gets a signal that aborts when
 * either the session signal or the optional per-turn signal fires; once it
 * does, no further event is yielded, even from a handler that ignores it.
 */
export async function* runTurnWithSession(
  handler: TurnHandler,
  turn: Turn,
  ctx: SessionContext,
  turnSignal?: AbortSignal,
): AsyncGenerator<ReplyEvent> {
  if (turn.sessionId !== ctx.sessionId) throw new Error('the turn belongs to another session');
  const signal = turnSignal ? AbortSignal.any([ctx.signal, turnSignal]) : ctx.signal;
  if (signal.aborted) return;

  let onAbort = (): void => {};
  const aborted = new Promise<'aborted'>((resolve) => {
    onAbort = () => resolve('aborted');
    signal.addEventListener('abort', onAbort, { once: true });
  });
  const iterator = handler(turn, signal)[Symbol.asyncIterator]();
  try {
    while (!signal.aborted) {
      const pending = iterator.next();
      const next = await Promise.race([pending, aborted]);
      if (next === 'aborted') {
        pending.catch(() => {});
        return;
      }
      if (next.done || signal.aborted) return;
      yield next.value;
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    // Not awaited: a handler that ignores the signal must not hold the kill path.
    iterator.return?.()?.catch(() => {});
  }
}
