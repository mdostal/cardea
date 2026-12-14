// Bounded, same-host HTTPS fetch for `calendar.ics-feed` (plan section 4.5, J3.22, J3.23, J3.25).
//
// - Enforces a time limit (`timeoutMs`) combined with caller `signal`.
// - Never follows a redirect to another host or non-https scheme (`redirect: 'manual'`).
// - Streams the response body and stops at `maxBytes`, never holding more than `maxBytes` in memory.
// - Never includes the URL, secret or response text in any thrown error.
import { CalendarReadError } from '../../../contracts/calendar.js';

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
}

export interface FetchIcsResult {
  text: string;
  truncated: boolean;
  bytesRead: number;
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/**
 * Fetches an ICS feed from a pre-validated `https:` URL with strict time, size and same-host bounds.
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
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            Accept: 'text/calendar, text/plain;q=0.5',
          },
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
      await response.body?.cancel().catch(() => {});
      throw new CalendarReadError('http_error');
    }

    if (!response.body) {
      return { text: '', truncated: false, bytesRead: 0 };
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
    return { text, truncated, bytesRead: totalBytes };
  } finally {
    clearTimeout(timer);
    opts.signal.removeEventListener('abort', onCallerAbort);
  }
}
