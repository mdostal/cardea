// How a CLI command asks the running service to do what only that process can: end a live call before
// a removal (PANT-2407), or join and leave a meeting. One call of one operation on the operator API,
// with the operator token of this home.
import type { HomePath } from './resolve.js';
import { runningService } from './run-file.js';
import { readOperatorToken } from './token.js';

/** What the service answered: the operation's data, or its refusal in the service's own fixed words. */
export type ServiceAnswer =
  | {
      ok: true;
      data: Readonly<Record<string, unknown>>;
      /** The marked outside text the API keeps apart from `data`, by path (PANT-5010). */
      untrusted?: Readonly<Record<string, unknown>>;
    }
  | { ok: false; reason: string };

/** True for a connection that never reached a service: nothing listens at the address. */
function nobodyThere(error: unknown): boolean {
  const code = (error as { cause?: { code?: unknown } } | undefined)?.cause?.code;
  return code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EHOSTUNREACH' || code === 'ENOTFOUND';
}

/**
 * Runs `operation` in the service of `home`. Undefined when none runs on it, or it stopped meanwhile;
 * throws when it was reached and gave no answer within `limitMs`.
 */
export async function askService(
  home: HomePath,
  operation: string,
  body: Record<string, unknown>,
  limitMs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<ServiceAnswer | undefined> {
  const service = runningService(home);
  if (service === undefined) return undefined;
  const token = readOperatorToken(home);
  let response: Response;
  try {
    response = await fetchImpl(`${service.operatorUrl}/api/v1/operations/${operation}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token.reveal()}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(limitMs),
    });
  } catch (error) {
    if (nobodyThere(error)) return undefined;
    throw error;
  }
  const answer = (await response.json().catch(() => undefined)) as
    | { data?: Record<string, unknown>; untrusted?: unknown; error?: { message?: unknown } }
    | undefined;
  if (response.ok && answer?.data !== undefined) {
    const { untrusted } = answer;
    return {
      ok: true,
      data: answer.data,
      ...(untrusted !== null && typeof untrusted === 'object' && !Array.isArray(untrusted)
        ? { untrusted: untrusted as Record<string, unknown> }
        : {}),
    };
  }
  const message = answer?.error?.message;
  return { ok: false, reason: typeof message === 'string' ? message : `HTTP ${response.status}` };
}
