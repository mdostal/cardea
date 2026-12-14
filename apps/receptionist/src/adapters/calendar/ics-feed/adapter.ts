// `calendar.ics-feed` adapter implementation (plan section 4.5, J3.18–J3.25).
//
// Implements `CalendarReader` (`list` only — no write method). Reads the feed URL from the
// receptionist's secret store (never logged or included in errors), validates it, fetches with
// time/size/same-host bounds, and parses events inside the requested window.
import type { Secret } from '@cardea/conversation';
import {
  type CalendarListResult,
  type CalendarReader,
  CalendarReadError,
  type CalendarWindow,
} from '../../../contracts/calendar.js';
import { type FetchLike, fetchIcsFeed } from './fetch.js';
import { parseIcsEvents } from './parse.js';
import { parseFeedUrl } from './url-guard.js';

export interface IcsFeedReaderOptions {
  /** Reads the feed URL secret on demand (kept out of logs and errors). */
  getFeedUrl(): Promise<Secret | undefined>;
  /** Operator explicitly confirmed a private or loopback feed address in the wizard. */
  allowPrivate?: boolean;
  /** Default IANA time zone for floating-time events (defaults to UTC). */
  defaultTimeZone?: string;
  /** HTTP request timeout in milliseconds. */
  timeoutMs?: number;
  /** Maximum response size in bytes. */
  maxBytes?: number;
  /** Test seam: custom fetch implementation. */
  fetchImpl?: FetchLike;
}

/**
 * Creates a read-only `CalendarReader` backed by an iCalendar (.ics) feed URL.
 * Exposes ONLY `list(window, signal)`.
 */
export function createIcsFeedReader(options: IcsFeedReaderOptions): CalendarReader {
  return Object.freeze({
    async list(window: CalendarWindow, signal: AbortSignal): Promise<CalendarListResult> {
      const secret = await options.getFeedUrl();
      const rawUrl = secret?.reveal().trim();
      if (!rawUrl) {
        throw new CalendarReadError('missing_secret');
      }
      const url = parseFeedUrl(rawUrl, { allowPrivate: options.allowPrivate });
      const fetched = await fetchIcsFeed(url, {
        timeoutMs: options.timeoutMs,
        maxBytes: options.maxBytes,
        signal,
        fetchImpl: options.fetchImpl,
      });
      return parseIcsEvents(fetched.text, {
        window,
        defaultTimeZone: options.defaultTimeZone,
        truncated: fetched.truncated,
      });
    },
  });
}
