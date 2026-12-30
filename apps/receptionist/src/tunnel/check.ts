// The reachability check: fetch `<publicUrl>/_cardea/ping` from the outside path and expect the fixed body
// the public listener serves (http/public.ts, PUBLIC_PING_BODY; a test keeps the two equal).

export const CARDEA_PING_PATH = '/_cardea/ping';
export const CARDEA_PING_BODY = '{"ok":true}';

/** The subset of `fetch` the tunnel uses; the global `fetch` satisfies it and tests pass a fake. */
export type Fetcher = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<{ status: number; text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer> }>;

export type Reachability =
  | { outcome: 'reachable' }
  | { outcome: 'wrong_service'; status: number }
  | { outcome: 'unreachable'; reason: string /** The name is not known in DNS. */; unknownName?: true };

/** One attempt, bounded by `timeoutMs` (default 5 s). Never throws. */
export async function checkReachable(
  publicUrl: string,
  fetcher: Fetcher = fetch,
  timeoutMs = 5_000,
): Promise<Reachability> {
  try {
    const response = await fetcher(`${publicUrl.replace(/\/+$/, '')}${CARDEA_PING_PATH}`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await response.text();
    if (response.status === 200 && body.trim() === CARDEA_PING_BODY) return { outcome: 'reachable' };
    return { outcome: 'wrong_service', status: response.status };
  } catch (error) {
    const name = error instanceof Error ? error.name : 'Error';
    const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined;
    if (cause?.code === 'ENOTFOUND') {
      return { outcome: 'unreachable', reason: 'its name is not known on the internet', unknownName: true };
    }
    const reason = name === 'TimeoutError' || name === 'AbortError' ? `no answer within ${timeoutMs} ms` : name;
    return { outcome: 'unreachable', reason };
  }
}
