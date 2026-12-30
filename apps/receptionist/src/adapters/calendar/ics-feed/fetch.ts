// Bounded, same-host HTTPS fetch for the calendar adapters (plan section 4.5, J3.22, J3.23, J3.25, J3.56).
//
// - Enforces a time limit (`timeoutMs`) combined with caller `signal`.
// - Never follows a redirect to another host or non-https scheme (`redirect: 'manual'`).
// - Streams the response body and stops at `maxBytes`, never holding more than `maxBytes` in memory.
// - Never includes the URL, secret or response text in any thrown error.
import { type CalendarErrorReason, CalendarReadError } from '../../../contracts/calendar.js';

export const DEFAULT_FETCH_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024; // 2 MiB
export const DEFAULT_MAX_REDIRECTS = 3;

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface FetchIcsOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  signal: AbortSignal;
  fetchImpl?: FetchLike;
  /** What is asked, when it is not a feed. The same request is repeated after a redirect on the same host. */
  request?: { method: string; headers: Readonly<Record<string, string>>; body?: string };
  /** The reason for a status that is not a 2xx; `http_error` when not given. */
  statusReason?: (status: number) => CalendarErrorReason;
  /** Reads an answer that is not a 2xx, for its closed codes only: at most 16 KB of it. It never goes into an error. */
  refused?: (answer: { status: number; text: string; retryAfter: string | null }) => void;
}

const REFUSAL_MAX = 16 * 1024;

/** The start of an answer's body; what cannot be read is empty. */
async function startOf(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (reader !== undefined && text.length < REFUSAL_MAX) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } catch {}
  await reader?.cancel().catch(() => {});
  return text.slice(0, REFUSAL_MAX);
}

export interface FetchIcsResult {
  text: string;
  truncated: boolean;
  bytesRead: number;
  status: number;
  contentType: string;
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

const FEED_REQUEST = { method: 'GET', headers: { Accept: 'text/calendar, text/plain;q=0.5' } } as const;

/**
 * Fetches an ICS feed (or sends `opts.request`) from a pre-validated `https:` URL with strict time, size and same-host bounds.
 */
export async function fetchIcsFeed(initialUrl: URL, opts: FetchIcsOptions): Promise<FetchIcsResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const fetchFn: FetchLike = opts.fetchImpl ?? globalThis.fetch;

  if (opts.signal.aborted) {
    throw new CalendarReadError('aborted');
  }

  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort();
  opts.signal.addEventListener('abort', onCallerAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    let currentUrl = initialUrl;
    let response: Response | undefined;

    for (let redirects = 0; redirects <= maxRedirects; redirects++) {
      try {
        response = await fetchFn(currentUrl.toString(), {
          ...(opts.request ?? FEED_REQUEST),
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch {
        if (timedOut) throw new CalendarReadError('timeout');
        if (opts.signal.aborted) throw new CalendarReadError('aborted');
        throw new CalendarReadError('unreachable');
      }

      if (isRedirectStatus(response.status)) {
        // Cancel any unread body on the redirect response.
        await response.body?.cancel().catch(() => {});
        if (redirects >= maxRedirects) {
          throw new CalendarReadError('redirect_blocked');
        }
        const location = response.headers.get('location');
        if (!location) {
          throw new CalendarReadError('redirect_blocked');
        }
        let nextUrl: URL;
        try {
          nextUrl = new URL(location, currentUrl);
        } catch {
          throw new CalendarReadError('redirect_blocked');
        }
        if (nextUrl.protocol !== 'https:') {
          throw new CalendarReadError('insecure_url');
        }
        if (nextUrl.host !== initialUrl.host) {
          throw new CalendarReadError('redirect_blocked');
        }
        currentUrl = nextUrl;
        continue;
      }

      break;
    }

    if (!response) {
      throw new CalendarReadError('unreachable');
    }
    if (response.status < 200 || response.status >= 300) {
      if (opts.refused !== undefined)
        opts.refused({
          status: response.status,
          retryAfter: response.headers.get('retry-after'),
          text: await startOf(response),
        });
      await response.body?.cancel().catch(() => {});
      throw new CalendarReadError(opts.statusReason?.(response.status) ?? 'http_error');
    }

    const answer = { status: response.status, contentType: response.headers.get('content-type') ?? '' };

    if (!response.body) {
      return { text: '', truncated: false, bytesRead: 0, ...answer };
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let truncated = false;

    try {
      while (true) {
        let step: { done: boolean; value?: Uint8Array };
        try {
          step = await reader.read();
        } catch {
          if (timedOut) throw new CalendarReadError('timeout');
          if (opts.signal.aborted) throw new CalendarReadError('aborted');
          throw new CalendarReadError('unreachable');
        }
        if (step.done || !step.value) break;
        const chunk = step.value;
        if (totalBytes + chunk.byteLength > maxBytes) {
          const remaining = maxBytes - totalBytes;
          if (remaining > 0) {
            chunks.push(chunk.subarray(0, remaining));
            totalBytes += remaining;
          }
          truncated = true;
          await reader.cancel().catch(() => {});
          break;
        }
        chunks.push(chunk);
        totalBytes += chunk.byteLength;
      }
    } finally {
      reader.releaseLock();
    }

    const buffer = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      buffer.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const text = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
    return { text, truncated, bytesRead: totalBytes, ...answer };
  } finally {
    clearTimeout(timer);
    opts.signal.removeEventListener('abort', onCallerAbort);
  }
}
