// The check call of a model on this machine (s11-where-it-runs, D75): one short call that loads the
// model, then one more that is timed, through the adapter's own `warm` (a one-token answer on a fixed
// prompt, so no caller text is ever sent). A live call needs the first words of a reply quickly; a
// local model slower than `CALL_LATENCY_LIMIT_MS` makes callers sit in silence, and gets a warning.
// A hosted model has no `warm`: it is checked by `adapters check`, never timed here.
import type { LlmAdapter } from '@cardea/conversation';

/** The slowest one-token answer that still suits a live call. */
export const CALL_LATENCY_LIMIT_MS = 1500;

export type ModelCheck =
  | { checked: true; latencyMs: number; slow: boolean }
  | { checked: false; reason: 'hosted' }
  | { checked: false; reason: 'failed'; message: string };

/** The warning a slow model gets, in the operator's words. */
export function slowModelWarning(latencyMs: number): string {
  return (
    `The local model took ${latencyMs} ms to answer one word; live calls need under ${CALL_LATENCY_LIMIT_MS} ms, ` +
    'so callers would hear long pauses. Choose a smaller model, run it on a faster machine (a GPU), or use a hosted model for calls.'
  );
}

/** Loads the model, then times one more one-token call. Never throws. */
export async function checkLocalModel(
  model: LlmAdapter,
  opts: { signal?: AbortSignal; now?: () => number } = {},
): Promise<ModelCheck> {
  const warm = model.warm;
  if (warm === undefined) return { checked: false, reason: 'hosted' };
  const now = opts.now ?? (() => performance.now());
  const signal = opts.signal ?? new AbortController().signal;
  try {
    await warm(signal);
    const started = now();
    await warm(signal);
    const latencyMs = Math.max(0, Math.round(now() - started));
    return { checked: true, latencyMs, slow: latencyMs > CALL_LATENCY_LIMIT_MS };
  } catch (error) {
    return { checked: false, reason: 'failed', message: error instanceof Error ? error.message : String(error) };
  }
}

/** Where `warmForCalls` writes: a logger's `warn`, or a test's list. */
export type WarnSink = (fields: Record<string, unknown>, message: string) => void;

/**
 * What the phone path does at start for each receptionist that takes calls: load its model and, when
 * the model runs on this machine and is too slow for a live call, say so before a caller waits.
 */
export async function warmForCalls(
  model: LlmAdapter,
  opts: { receptionist: string; signal: AbortSignal; warn: WarnSink; now?: () => number },
): Promise<ModelCheck> {
  const check = await checkLocalModel(model, { signal: opts.signal, ...(opts.now ? { now: opts.now } : {}) });
  if (opts.signal.aborted) return check;
  if (check.checked && check.slow) {
    opts.warn({ receptionist: opts.receptionist, latency_ms: check.latencyMs }, slowModelWarning(check.latencyMs));
  } else if (!check.checked && check.reason === 'failed') {
    opts.warn(
      { receptionist: opts.receptionist },
      `the model could not be loaded ahead of the first call: ${check.message}`,
    );
  }
  return check;
}
