// `calendar.calcom`: reads bookings from Cal.com API v2, live and read-only (d4-calendar-calcom, D49).
//
// Each read polls the whole window, page by page, using cursor pagination. A 429 or 5xx is retried once
// before failing with `provider_error`. A page that fails after the first returns what was already read
// with `complete: false`, so nothing missing is mistaken for cancelled.
import type { Secret } from '@cardea/conversation';
import {
  type CalendarErrorReason,
  type CalendarEvent,
  type CalendarListResult,
  CalendarReadError,
  type CalendarReader,
  type CalendarWindow,
} from '../../../contracts/calendar.js';
import { type FetchIcsOptions, type FetchIcsResult, fetchIcsFeed } from '../ics-feed/index.js';
import { BookingsPageSchema, bookingToEvent } from './bookings.js';
import { CALCOM_API_VERSION, type CalcomSettings, parseCalcomBaseUrl } from './settings.js';

/** Cal.com v2 `GET /v2/bookings` accepts `limit` up to 100. */
const PAGE_SIZE = 100;
/** Hard cap on pages per window read. */
const MAX_PAGES = 20;

export type CalcomLimits = Pick<FetchIcsOptions, 'timeoutMs' | 'maxBytes' | 'fetchImpl'>;

export interface CalcomReaderOptions extends CalcomLimits {
  settings: CalcomSettings;
  apiKey(): Promise<Secret | undefined>;
}

function bookingsUrl(base: URL, window: CalendarWindow, cursor: string | undefined): URL {
  const basePath = base.pathname.replace(/\/+$/, '');
  const url = new URL(`${basePath}/v2/bookings`, base.origin);
  url.search = new URLSearchParams({
    afterStart: window.from,
    beforeEnd: window.to,
    limit: String(PAGE_SIZE),
    ...(cursor === undefined ? {} : { cursor }),
  }).toString();
  return url;
}

function parseBookingsPage(result: FetchIcsResult) {
  if (result.truncated) throw new CalendarReadError('size_cap');
  let raw: unknown;
  try {
    raw = JSON.parse(result.text);
  } catch {
    throw new CalendarReadError('provider_error');
  }
  const parsed = BookingsPageSchema.safeParse(raw);
  if (!parsed.success) throw new CalendarReadError('provider_error');
  return parsed.data;
}

export function createCalcomReader(options: CalcomReaderOptions): CalendarReader {
  const { settings, timeoutMs, maxBytes, fetchImpl } = options;
  const limits: CalcomLimits = { timeoutMs, maxBytes, fetchImpl };

  const fetchOnce = async (
    url: URL,
    key: Secret,
    signal: AbortSignal,
    onRetryable: () => void,
  ) => {
    const statusReason = (status: number): CalendarErrorReason => {
      if (status === 401) return 'unauthorised';
      if (status === 429 || status >= 500) onRetryable();
      return 'provider_error';
    };
    const body = await fetchIcsFeed(url, {
      ...limits,
      signal,
      statusReason,
      maxRedirects: 0,
      request: {
        method: 'GET',
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${key.reveal()}`,
          'cal-api-version': CALCOM_API_VERSION,
        },
      },
    });
    return parseBookingsPage(body);
  };

  /** Fetches one page; 429 and 5xx are retried once, then `provider_error`. */
  const fetchPage = async (url: URL, key: Secret, signal: AbortSignal) => {
    let retryable = false;
    try {
      return await fetchOnce(url, key, signal, () => {
        retryable = true;
      });
    } catch (error) {
      if (!retryable || signal.aborted) throw error;
    }
    return fetchOnce(url, key, signal, () => undefined);
  };

  return Object.freeze({
    async list(window, signal): Promise<CalendarListResult> {
      const base = parseCalcomBaseUrl(settings);
      const key = await options.apiKey();
      if (key === undefined || key.reveal().trim() === '') {
        throw new CalendarReadError('missing_secret');
      }

      const events: CalendarEvent[] = [];
      let skipped = 0;
      let cursor: string | undefined;

      for (let read = 0; read < MAX_PAGES; read += 1) {
        let answer: Awaited<ReturnType<typeof fetchPage>>;
        try {
          answer = await fetchPage(bookingsUrl(base, window, cursor), key, signal);
        } catch (error) {
          if (read === 0 || signal.aborted || !(error instanceof CalendarReadError)) throw error;
          return { events, complete: false, skipped };
        }
        for (const item of answer.data) {
          const event = bookingToEvent(item);
          if (event === 'skipped') skipped += 1;
          else events.push(event);
        }
        if (!answer.pagination.hasMore || answer.pagination.nextCursor === null) {
          return { events, complete: skipped === 0, skipped };
        }
        cursor = answer.pagination.nextCursor;
      }

      return { events, complete: false, skipped };
    },
  } satisfies CalendarReader);
}
