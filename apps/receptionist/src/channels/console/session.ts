// One console session (s1-console-channel): reads caller lines, makes each a
// party turn, prints the engine's replies and polls `tick` once a second. It
// ends on end of input (Ctrl-D), an `end` event, a limit or the run's signal.
// A forward is simulated: the console has no telephony, so it reports a
// `simulated` forward result and dials nothing.
import type { ContactRef, Turn } from '@cardea/conversation';
import type { CallOutcome, EndHow, LiveConversation } from '../../contracts/index.js';
import { callerLine, receptionistLine } from './render.js';

/** How often the session polls `tick` for silence and duration. */
export const TICK_INTERVAL_MS = 1000;

/** Interval timers; tests pass fake ones that fire only when a fake clock moves. */
export interface ConsoleTimers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface ConsoleSessionIo {
  /** The caller's lines; the iterator finishing is end of input. */
  lines: AsyncIterable<string>;
  write(line: string): void;
  timers: ConsoleTimers;
  /** Prints each caller line too; off for a terminal, where the caller already sees what they typed. */
  echoCaller?: boolean;
  signal?: AbortSignal;
}

const STOPPED = Symbol('stopped');

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | typeof STOPPED> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.resolve(STOPPED);
  }
  let onAbort = (): void => {};
  const stopped = new Promise<typeof STOPPED>((resolve) => {
    onAbort = () => resolve(STOPPED);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  return Promise.race([promise, stopped]).finally(() => signal.removeEventListener('abort', onAbort));
}

export async function runConsoleSession(
  live: LiveConversation,
  contact: ContactRef,
  io: ConsoleSessionIo,
): Promise<CallOutcome> {
  const stop = AbortSignal.any([live.signal, ...(io.signal ? [io.signal] : [])]);
  const iterator = io.lines[Symbol.asyncIterator]();
  let endEvent = false;

  if (live.openingLine !== undefined) io.write(receptionistLine(live.openingLine));
  const timer = io.timers.setInterval(() => {
    live.tick();
  }, TICK_INTERVAL_MS);

  try {
    while (!stop.aborted) {
      const next = await untilAborted(iterator.next(), stop);
      if (next === STOPPED || next.done) break;
      const text = next.value.trim();
      if (text.length === 0) continue;
      if (io.echoCaller) io.write(callerLine(text));
      const turn: Turn = {
        sessionId: live.sessionId,
        contact,
        modality: 'text',
        parts: [{ type: 'text', text, origin: 'party' }],
      };
      for await (const event of live.handler(turn, stop)) {
        if (event.type === 'reply') {
          const said = event.reply.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
          io.write(receptionistLine(said));
        } else if (event.type === 'end') {
          endEvent = true;
        }
      }
      if (endEvent || live.outcome()) break;
    }
  } finally {
    io.timers.clearInterval(timer);
    void Promise.resolve(iterator.return?.()).catch(() => {});
  }

  const outcome = live.outcome();
  // A conversation a limit ended between turns had no turn to say its closing line from.
  if (outcome?.finalLine !== undefined && !endEvent) io.write(receptionistLine(outcome.finalLine));
  return live.finish(endHow(outcome));
}

function endHow(outcome: ReturnType<LiveConversation['outcome']>): EndHow {
  if (outcome === undefined) return { by: 'caller_hung_up' };
  if (outcome.action.type === 'forward') {
    return {
      by: 'forward_result',
      result: { targetId: outcome.action.targetId, mode: 'simulated', reached: 'unknown' },
    };
  }
  return { by: 'engine' };
}
