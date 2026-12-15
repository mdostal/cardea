// Incremental Google Calendar polling with `syncToken` and 410 Gone full-resync fallback
// (s10-calendar-plus-tags, S10.14).
//
// Normal polls pass `syncToken` (every 30-60 s) so only changed events are transferred; an in-memory
// cache holds the current window so `CalendarSync` still sees the complete set of events. When Google
// returns 410 Gone (expired/invalidated sync token), the token and cache are cleared and a clean full
// resync runs immediately without creating duplicate joins.
import type { Secret } from '@cardea/conversation';
import {
  type CalendarErrorReason,
  type CalendarEvent,
  type CalendarListResult,
  CalendarReadError,
  type CalendarReader,
  type CalendarWindow,
} from '../../../contracts/calendar.js';
import { fetchIcsFeed } from '../ics-feed/index.js';
import { EventsPageSchema, eventOf } from './events.js';
import { GOOGLE_CALENDARS_URL, type GoogleCalendarSettings } from './settings.js';
import { createAccessTokens, type GoogleLimits, parseAnswer } from './tokens.js';

const PAGE_SIZE = 100;
const MAX_PAGES = 20;

/** Concierge incremental polling bounds (seconds). */
export const CONCIERGE_POLL_SECONDS = { default: 45, min: 30, max: 60 } as const;

export interface GoogleIncrementalSyncOptions extends GoogleLimits {
  settings: GoogleCalendarSettings;
  clientSecret(): Promise<Secret | undefined>;
  refreshToken(): Promise<Secret | undefined>;
  /** Initial syncToken if restored from state. */
  initialSyncToken?: string;
  /** Poll interval in milliseconds, clamped to 30-60 s. */
  pollIntervalMs?: number;
  now?: () => number;
}

export interface IncrementalPollResult extends CalendarListResult {
  syncToken: string | undefined;
  mode: 'full' | 'incremental' | 'resync';
}

export interface GoogleIncrementalSync {
  /** Clamped poll interval in ms (30 000 .. 60 000). */
  readonly pollIntervalMs: number;
  /** Current syncToken, if one has been obtained. */
  syncToken(): string | undefined;
  /** Runs one poll (incremental when a syncToken is held, full otherwise; 410 triggers full resync). */
  poll(window: CalendarWindow, signal: AbortSignal): Promise<IncrementalPollResult>;
  /** Returns a read-only `CalendarReader` view backed by this incremental sync. */
  asReader(): CalendarReader;
}

class SyncTokenGoneError extends Error {
  constructor() {
    super('Google Calendar syncToken expired (410 Gone).');
    this.name = 'SyncTokenGoneError';
  }
}

const eventsReason = (status: number): CalendarErrorReason => (status === 401 ? 'unauthorised' : 'provider_error');

function clampPollIntervalMs(raw: number | undefined): number {
  const min = CONCIERGE_POLL_SECONDS.min * 1000;
  const max = CONCIERGE_POLL_SECONDS.max * 1000;
  if (raw === undefined || !Number.isFinite(raw)) return CONCIERGE_POLL_SECONDS.default * 1000;
  return Math.min(max, Math.max(min, Math.round(raw)));
}

function fullPageUrl(calendar: string, window: CalendarWindow, page: string | undefined): URL {
  const url = new URL(`${GOOGLE_CALENDARS_URL}${encodeURIComponent(calendar)}/events`);
  url.search = new URLSearchParams({
    timeMin: window.from,
    timeMax: window.to,
    singleEvents: 'true',
    maxResults: String(PAGE_SIZE),
    ...(page === undefined ? {} : { pageToken: page }),
  }).toString();
  return url;
}

function incrementalPageUrl(calendar: string, syncToken: string, page: string | undefined): URL {
  const url = new URL(`${GOOGLE_CALENDARS_URL}${encodeURIComponent(calendar)}/events`);
  url.search = new URLSearchParams({
    syncToken,
    maxResults: String(PAGE_SIZE),
    ...(page === undefined ? {} : { pageToken: page }),
  }).toString();
  return url;
}

const eventKey = (event: CalendarEvent): string => `${event.uid}\n${event.originalStart}`;

export function createGoogleIncrementalSync(options: GoogleIncrementalSyncOptions): GoogleIncrementalSync {
  const { settings, timeoutMs, maxBytes, fetchImpl } = options;
  const limits: GoogleLimits = { timeoutMs, maxBytes, fetchImpl };
  const pollIntervalMs = clampPollIntervalMs(options.pollIntervalMs);
  const tokens = createAccessTokens({
    clientId: settings.clientId,
    clientSecret: options.clientSecret,
    refreshToken: options.refreshToken,
    limits,
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  let heldToken: string | undefined = options.initialSyncToken;
  const cache = new Map<string, CalendarEvent>();

  const ask = async (url: URL, token: Secret, signal: AbortSignal) => {
    let sawGone = false;
    try {
      const answer = await fetchIcsFeed(url, {
        ...limits,
        signal,
        statusReason(status) {
          if (status === 410) sawGone = true;
          return eventsReason(status);
        },
        maxRedirects: 0,
        request: {
          method: 'GET',
          headers: { accept: 'application/json', authorization: `Bearer ${token.reveal()}` },
        },
      });
      return parseAnswer(EventsPageSchema, answer);
    } catch (error) {
      if (sawGone) throw new SyncTokenGoneError();
      throw error;
    }
  };

  const fetchPage = async (url: URL, signal: AbortSignal) => {
    const token = await tokens.get(signal);
    try {
      return await ask(url, token, signal);
    } catch (error) {
      if (!(error instanceof CalendarReadError) || error.reason !== 'unauthorised') throw error;
      tokens.refused(token);
    }
    return ask(url, await tokens.get(signal), signal);
  };

  async function runFull(
    window: CalendarWindow,
    signal: AbortSignal,
    mode: 'full' | 'resync',
  ): Promise<IncrementalPollResult> {
    const events: CalendarEvent[] = [];
    let skipped = 0;
    let next: string | undefined;
    let nextSyncToken: string | undefined;

    for (let read = 0; read < MAX_PAGES; read += 1) {
      let answer: Awaited<ReturnType<typeof fetchPage>>;
      try {
        answer = await fetchPage(fullPageUrl(settings.calendar, window, next), signal);
      } catch (error) {
        if (read === 0 || signal.aborted || !(error instanceof CalendarReadError)) throw error;
        return { events, complete: false, skipped, syncToken: heldToken, mode };
      }
      for (const item of answer.items) {
        const event = eventOf(item);
        if (event === 'skipped') skipped += 1;
        else if (event !== undefined) events.push(event);
      }
      next = answer.nextPageToken;
      if (answer.nextSyncToken !== undefined) nextSyncToken = answer.nextSyncToken;
      if (next === undefined) {
        cache.clear();
        for (const event of events) cache.set(eventKey(event), event);
        if (nextSyncToken !== undefined) heldToken = nextSyncToken;
        return { events, complete: skipped === 0, skipped, syncToken: heldToken, mode };
      }
    }
    return { events, complete: false, skipped, syncToken: heldToken, mode };
  }

  async function runIncremental(
    token: string,
    window: CalendarWindow,
    signal: AbortSignal,
  ): Promise<IncrementalPollResult> {
    const delta: CalendarEvent[] = [];
    let skipped = 0;
    let next: string | undefined;
    let nextSyncToken: string | undefined;

    for (let read = 0; read < MAX_PAGES; read += 1) {
      let answer: Awaited<ReturnType<typeof fetchPage>>;
      try {
        answer = await fetchPage(incrementalPageUrl(settings.calendar, token, next), signal);
      } catch (error) {
        if (error instanceof SyncTokenGoneError) {
          heldToken = undefined;
          cache.clear();
          return runFull(window, signal, 'resync');
        }
        if (read === 0 || signal.aborted || !(error instanceof CalendarReadError)) throw error;
        return { events: [...cache.values()], complete: false, skipped, syncToken: heldToken, mode: 'incremental' };
      }
      for (const item of answer.items) {
        const event = eventOf(item);
        if (event === 'skipped') skipped += 1;
        else if (event !== undefined) delta.push(event);
      }
      next = answer.nextPageToken;
      if (answer.nextSyncToken !== undefined) nextSyncToken = answer.nextSyncToken;
      if (next === undefined) {
        for (const event of delta) {
          cache.set(eventKey(event), event);
        }
        if (nextSyncToken !== undefined) heldToken = nextSyncToken;
        const fromMs = Date.parse(window.from);
        const toMs = Date.parse(window.to);
        const inWindow = [...cache.values()].filter((e) => {
          const startMs = Date.parse(e.start);
          const endMs = Date.parse(e.end);
          return endMs > fromMs && startMs < toMs;
        });
        return { events: inWindow, complete: skipped === 0, skipped, syncToken: heldToken, mode: 'incremental' };
      }
    }
    return { events: [...cache.values()], complete: false, skipped, syncToken: heldToken, mode: 'incremental' };
  }

  const sync: GoogleIncrementalSync = {
    pollIntervalMs,
    syncToken: () => heldToken,
    poll(window, signal) {
      if (heldToken === undefined) return runFull(window, signal, 'full');
      return runIncremental(heldToken, window, signal);
    },
    asReader() {
      return Object.freeze({
        async list(window: CalendarWindow, signal: AbortSignal): Promise<CalendarListResult> {
          const { events, complete, skipped } = await sync.poll(window, signal);
          return { events, complete, skipped };
        },
      } satisfies CalendarReader);
    },
  };

  return sync;
}
