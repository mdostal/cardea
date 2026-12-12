// A test pipeline for the OutputGuard port (B4.31): every `reply` and
// `partial` passes the guard before it is yielded to a Transport stand-in.
// Partials are held in a small lookahead window and the guard checks the
// whole window, so a phrase split across partials is caught before its first
// piece is released. Imports no test framework.
import type { GuardContext, GuardVerdict, OutputGuard } from '../safety-types.js';
import type { ContentPart, ReplyEvent } from '../turn.js';

export interface GuardPipelineOptions {
  /** How many checked partials are held back before the oldest is released. Default 2. */
  lookahead?: number;
}

function isVerdict(value: GuardVerdict | ReplyEvent): value is GuardVerdict {
  return 'verdict' in value;
}

/**
 * Yields the guarded events of `source`. A verdict of `allow` passes the event
 * on; `refuse` drops it (and the held partials); `end`, `handoff` or `restart`
 * yields one `end` event carrying the verdict and reason, then stops. A
 * returned event replaces the one checked. `end` and `interrupt` from the
 * source are not guarded; `interrupt` drops the held partials.
 */
export async function* guardPipeline(
  source: AsyncIterable<ReplyEvent>,
  guard: OutputGuard,
  ctx: GuardContext,
  options: GuardPipelineOptions = {},
): AsyncGenerator<ReplyEvent> {
  const lookahead = options.lookahead ?? 2;
  if (!Number.isInteger(lookahead) || lookahead < 0) throw new RangeError('lookahead must be a whole number');
  let held: ReplyEvent[] = [];

  const stop = (verdict: GuardVerdict): ReplyEvent => ({
    type: 'end',
    sessionId: ctx.sessionId,
    reason: `${verdict.verdict}:${verdict.reason}`,
  });

  for await (const event of source) {
    if (event.type === 'partial') {
      const parts: ContentPart[] = [];
      for (const piece of [...held, event]) if (piece.type === 'partial') parts.push(...piece.parts);
      const result = guard({ type: 'partial', sessionId: event.sessionId, parts }, ctx);
      if (isVerdict(result)) {
        if (result.verdict === 'refuse') {
          held = [];
          continue;
        }
        if (result.verdict !== 'allow') {
          yield stop(result);
          return;
        }
        held.push(event);
      } else if (result.type === 'partial') {
        held = [result];
      } else {
        yield result;
        if (result.type === 'end') return;
        held = [];
        continue;
      }
      while (held.length > lookahead) yield held.shift() as ReplyEvent;
      continue;
    }

    if (event.type === 'interrupt') {
      held = [];
      yield event;
      continue;
    }

    yield* held;
    held = [];
    if (event.type === 'end') {
      yield event;
      return;
    }

    const result = guard(event, ctx);
    if (!isVerdict(result)) {
      yield result;
      if (result.type === 'end') return;
    } else if (result.verdict === 'allow') {
      yield event;
    } else if (result.verdict !== 'refuse') {
      yield stop(result);
      return;
    }
  }
  yield* held;
}
