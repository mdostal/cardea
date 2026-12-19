// Small helpers the runners share: a post with retries, and work done a few at a time.
export type Sleep = (ms: number) => Promise<void>;
export const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Posts JSON and returns the parsed answer; retries a network error, a 429 and a 5xx, then throws. */
export async function postJson<T = unknown>(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  opts: { fetchImpl?: typeof fetch; tries?: number; timeoutMs?: number; sleep?: Sleep } = {},
): Promise<T> {
  const { fetchImpl = fetch, tries = 4, timeoutMs = 90_000, sleep = realSleep } = opts;
  let last: unknown;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) return (await response.json()) as T;
      last = new Error(`HTTP ${response.status}`);
      if (response.status !== 429 && response.status < 500) throw last;
    } catch (error) {
      last = error;
      if (error instanceof Error && /^HTTP 4(?!29)/.test(error.message)) throw error;
    }
    if (attempt < tries - 1) await sleep(2000 + 4000 * attempt);
  }
  throw last instanceof Error ? last : new Error(String(last));
}

/** Runs `work` on every item, `n` at a time, and keeps the order of the items. */
export async function pool<T, R>(
  items: readonly T[],
  n: number,
  work: (item: T, at: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const at = next++;
      out[at] = await work(items[at] as T, at);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, lane));
  return out;
}
