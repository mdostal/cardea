// `calendar.google`: reads one calendar through the provider's API, live and read-only (j3-calendar-google,
// J3.59, J3.61, J3.62). The requests are plain ones: two kinds of them need no client package.
//
// Each read asks for the whole window, page by page. A page that fails after the first gives what there
// is with `complete: false`, so that nothing missing is taken for cancelled. The provider's change token
// is not used: an answer of changes only would make every unchanged event look cancelled.
import type { Secret } from '@cardea/conversation';
import {
  type CalendarErrorReason,
  type CalendarEvent,
  type CalendarGrant,
  type CalendarListResult,
  CalendarReadError,
  type CalendarReader,
  type CalendarWindow,
} from '../../../contracts/calendar.js';
import { fetchIcsFeed } from '../ics-feed/index.js';
import { EventsPageSchema, eventOf } from './events.js';
import { type GrantSeams, requestGrant } from './grant.js';
import { GOOGLE_CALENDARS_URL, type GoogleCalendarSettings } from './settings.js';
import { createAccessTokens, type GoogleLimits, parseAnswer } from './tokens.js';

/** Small enough that a page of long invitations stays under the size cap. */
const PAGE_SIZE = 100;
/** A week with more events than this is cut, and said to be. */
const MAX_PAGES = 20;

export interface GoogleReaderOptions extends GoogleLimits {
  settings: GoogleCalendarSettings;
  clientSecret(): Promise<Secret | undefined>;
  refreshToken(): Promise<Secret | undefined>;
  now?: () => number;
  grantSeams?: GrantSeams;
}

/** 401: the access token is no good. 403 is also "too many requests", which passes by itself. */
const eventsReason = (status: number): CalendarErrorReason => (status === 401 ? 'unauthorised' : 'provider_error');

function pageUrl(calendar: string, window: CalendarWindow, page: string | undefined): URL {
  const url = new URL(`${GOOGLE_CALENDARS_URL}${encodeURIComponent(calendar)}/events`);
  url.search = new URLSearchParams({
    timeMin: window.from,
    timeMax: window.to,
    // Each occurrence of a series on its own, known by the time it was first meant for.
    singleEvents: 'true',
    maxResults: String(PAGE_SIZE),
    ...(page === undefined ? {} : { pageToken: page }),
  }).toString();
  return url;
}

export function createGoogleReader(options: GoogleReaderOptions): CalendarReader & CalendarGrant {
  const { settings, timeoutMs, maxBytes, fetchImpl } = options;
  const limits: GoogleLimits = { timeoutMs, maxBytes, fetchImpl };
  const tokens = createAccessTokens({
    clientId: settings.clientId,
    clientSecret: options.clientSecret,
    refreshToken: options.refreshToken,
    limits,
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  const ask = async (url: URL, token: Secret, signal: AbortSignal) =>
    parseAnswer(
      EventsPageSchema,
      await fetchIcsFeed(url, {
        ...limits,
        signal,
        statusReason: eventsReason,
        maxRedirects: 0,
        request: {
          method: 'GET',
          headers: { accept: 'application/json', authorization: `Bearer ${token.reveal()}` },
        },
      }),
    );

  /** One page. An access token can be withdrawn before its time: one that is refused is replaced once. */
  const page = async (url: URL, signal: AbortSignal) => {
    const token = await tokens.get(signal);
    try {
      return await ask(url, token, signal);
    } catch (error) {
      if (!(error instanceof CalendarReadError) || error.reason !== 'unauthorised') throw error;
      tokens.refused(token);
    }
    return ask(url, await tokens.get(signal), signal);
  };

  return Object.freeze({
    async list(window, signal): Promise<CalendarListResult> {
      const events: CalendarEvent[] = [];
      let skipped = 0;
      let next: string | undefined;
      for (let read = 0; read < MAX_PAGES; read += 1) {
        let answer: Awaited<ReturnType<typeof page>>;
        try {
          answer = await page(pageUrl(settings.calendar, window, next), signal);
        } catch (error) {
          if (read === 0 || signal.aborted || !(error instanceof CalendarReadError)) throw error;
          return { events, complete: false, skipped };
        }
        for (const item of answer.items) {
          const event = eventOf(item);
          if (event === 'skipped') skipped += 1;
          else if (event !== undefined) events.push(event);
        }
        next = answer.nextPageToken;
        if (next === undefined) return { events, complete: skipped === 0, skipped };
      }
      return { events, complete: false, skipped };
    },

    async grant(show, signal): Promise<Secret> {
      const clientSecret = await options.clientSecret();
      if (clientSecret === undefined) throw new CalendarReadError('missing_secret');
      return requestGrant({ clientId: settings.clientId, clientSecret, limits, show, signal, ...options.grantSeams });
    },
  } satisfies CalendarReader & CalendarGrant);
}
