// The CLI's side of removing a receptionist that a running service is using (PANT-2407). The
// removal runs in this process; the calls in progress are in the service. Before anything is
// deleted the removal asks the service, over its operator API, to refuse new calls, lets the calls
// in progress end for the drain time, then has the service end what is left and close the files.
//
// With no service running on the home there is no call and nothing to ask.

import type { HomePath } from '../home/resolve.js';
import { runningService } from '../home/run-file.js';
import { readOperatorToken } from '../home/token.js';
import type { Slug } from '../store/slug.js';

/** The longest one request waits in the service; the service allows 20 s and limits requests per minute. */
const WAIT_PER_REQUEST_MS = 15_000;
/** Beyond what a request asked the service to wait: time for it to answer. */
const ANSWER_MS = 30_000;
/** `finish` waits for closing lines and records, then cuts what is left. */
const FINISH_MS = 60_000;

interface Released {
  live: number;
  sessions: string[];
}

/** True for a connection that never reached a service: nothing listens at the address. */
function nobodyThere(error: unknown): boolean {
  const code = (error as { cause?: { code?: unknown } } | undefined)?.cause?.code;
  return code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EHOSTUNREACH' || code === 'ENOTFOUND';
}

/**
 * Refuses new calls for `slug` in the running service, waits up to `timeoutMs` for its calls to
 * end (not at all with `forceNow`), then has the service end the rest and close the receptionist's
 * files. Returns the sessions that were in progress, or undefined when no service runs on `home`.
 * Throws when the service answered and could not do it; the caller must then delete nothing.
 */
export async function drainThroughService(
  home: HomePath,
  opts: { slug: Slug; timeoutMs: number; forceNow: boolean },
  fetchImpl: typeof fetch = fetch,
): Promise<undefined | { sessions: readonly string[] }> {
  const service = runningService(home);
  if (service === undefined) return undefined;
  const token = readOperatorToken(home);
  const { slug } = opts;

  const ask = async (body: Record<string, unknown>, limitMs: number): Promise<Released | undefined> => {
    let response: Response;
    try {
      response = await fetchImpl(`${service.operatorUrl}/api/v1/operations/receptionist.release`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token.reveal()}`, 'content-type': 'application/json' },
        body: JSON.stringify({ slug, ...body }),
        signal: AbortSignal.timeout(limitMs),
      });
    } catch (error) {
      // The service stopped: its shutdown ended its calls and wrote their records.
      if (nobodyThere(error)) return undefined;
      throw new Error(
        `The running service did not answer while releasing ${slug} (${error instanceof Error ? error.message : String(error)}).`,
      );
    }
    const answer = (await response.json().catch(() => undefined)) as
      | { data?: Partial<Released>; error?: { message?: unknown } }
      | undefined;
    if (!response.ok || answer?.data === undefined) {
      const message = typeof answer?.error?.message === 'string' ? answer.error.message : `HTTP ${response.status}`;
      throw new Error(`The running service could not release ${slug}: ${message}`);
    }
    return {
      live: typeof answer.data.live === 'number' ? answer.data.live : 0,
      sessions: Array.isArray(answer.data.sessions) ? answer.data.sessions.map(String) : [],
    };
  };

  // New calls are refused from the first answer on; the wait for the calls in progress follows.
  const deadline = Date.now() + (opts.forceNow ? 0 : opts.timeoutMs);
  for (;;) {
    const wait = Math.max(0, Math.min(WAIT_PER_REQUEST_MS, deadline - Date.now()));
    const refused = await ask({ step: 'refuse', wait_ms: wait }, wait + ANSWER_MS);
    if (refused === undefined) return undefined;
    if (refused.live === 0 || Date.now() >= deadline) break;
  }
  const finished = await ask({ step: 'finish' }, FINISH_MS);
  return finished === undefined ? undefined : { sessions: finished.sessions };
}
