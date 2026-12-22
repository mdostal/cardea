// In a real meeting one reply in about a hundred waited 10.7 s for the first sound of a voice service that
// answers in under a second (PANT-3265). So a request that is silent for a moment gets a second one beside
// it, and whichever speaks first is heard. The other is dropped before any of it is played.

/** How long the first request may be silent. Four times the usual wait, so a second one is rare. */
export const SECOND_TRY_MS = 2000;

interface Try<T> {
  chunks: AsyncIterator<T>;
  stop: AbortController;
}

export async function* withSecondTry<T>(
  start: (signal: AbortSignal) => AsyncIterable<T>,
  signal: AbortSignal,
  afterMs = SECOND_TRY_MS,
): AsyncGenerator<T> {
  const tries: Try<T>[] = [];
  const first = async (): Promise<{ by: Try<T>; result: IteratorYieldResult<T> }> => {
    const stop = new AbortController();
    const by = { chunks: start(AbortSignal.any([signal, stop.signal]))[Symbol.asyncIterator](), stop };
    tries.push(by);
    const result = await by.chunks.next();
    // Ending without a sound is no answer while the other one may still give one.
    if (result.done) throw new SilentError();
    return { by, result };
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let heard: Try<T> | undefined;
  try {
    const one = first();
    // A refusal is reported at once: only silence is worth a second request.
    const quiet = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), afterMs);
    });
    const answer = (await Promise.race([one, quiet])) ?? (await Promise.any([one, first()]));
    const { by, result } = answer;
    heard = by;
    for (const other of tries) if (other !== by) other.stop.abort();
    yield result.value;
    for (let next = await by.chunks.next(); !next.done; next = await by.chunks.next()) yield next.value;
    heard = undefined;
  } catch (error) {
    // Both failed: the first one's reason is the one to report.
    const reason = error instanceof AggregateError ? error.errors[0] : error;
    if (!(reason instanceof SilentError)) throw reason;
  } finally {
    clearTimeout(timer);
    for (const each of tries) each.stop.abort();
    // Whoever stops listening half way ends the request that was being heard.
    if (heard) await heard.chunks.return?.()?.catch(() => {});
  }
}

class SilentError extends Error {}
