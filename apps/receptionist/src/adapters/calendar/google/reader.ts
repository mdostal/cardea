// `calendar.google`: reads one calendar through the provider's API, live and read-only (j3-calendar-google,
// J3.59, J3.61, J3.62). The requests are plain ones: two kinds of them need no client package.
//
// Each read asks for the whole window, page by page. A page that fails after the first gives what there
// is with `complete: false`, so that nothing missing is taken for cancelled. The provider's change token
// is not used: an answer of changes only would make every unchanged event look cancelled.
import type { Secret } from '@cardea/conversation';
import { z } from 'zod';
import { mergeIntervals } from '../../../calendar/busy.js';
import {
  type BusyResult,
  type CalendarErrorReason,
  type CalendarGrant,
  type CalendarListResult,
  type CalendarOption,
  CalendarReadError,
  type CalendarReader,
  type CalendarWindow,
} from '../../../contracts/calendar.js';
import {
  CalendarListNotAllowedError,
  type OtherCalendarEvent,
  type OtherCalendars,
} from '../../../contracts/other-calendars.js';
import { fetchIcsFeed } from '../ics-feed/index.js';
import { type AnswerOf, EventsPageSchema, eventOf, isOfSeries } from './events.js';
import { type GrantSeams, requestGrant } from './grant.js';
import {
  GOOGLE_CALENDAR_LIST_URL,
  GOOGLE_CALENDARS_URL,
  GOOGLE_FREEBUSY_URL,
  type GoogleCalendarSettings,
  isCalendarId,
} from './settings.js';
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

/** At most this many calendars in one freebusy question (the provider's own limit is 50). */
export const FREEBUSY_MAX_CALENDARS = 50;

/** Only the busy intervals and whether a calendar could not be read: freebusy never carries a title. */
const FreeBusyAnswerSchema = z.object({
  calendars: z.record(
    z.string(),
    z.object({
      busy: z
        .array(z.object({ start: z.iso.datetime({ offset: true }), end: z.iso.datetime({ offset: true }) }))
        .default([]),
      errors: z.array(z.unknown()).optional(),
    }),
  ),
});

/** The calendars of an account, as the provider lists them: an id, the name, and the name its owner gave it here. */
const CalendarListPageSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().min(1),
        summary: z.string().default(''),
        summaryOverride: z.string().optional(),
        accessRole: z.string().optional(),
        primary: z.boolean().optional(),
      }),
    )
    .default([]),
  nextPageToken: z.string().min(1).optional(),
});
/** A calendar that is no person's own: a further one of the account, or one that several people share. */
const NOBODYS_CALENDAR = /@(?:[a-z0-9-]+\.)*calendar\.google\.com$/i;
const CALENDAR_LIST_PAGES = 4;
const CALENDAR_NAME_MAX = 200;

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

/** The status the provider answered with, for a reader that has to tell 403 from the rest. */
interface Seen {
  status?: number;
}

/** What a reader of one Google calendar is known by, so that one calendar read through two adapters is read once. */
export const googleSource = (calendar: string): string => `google:${calendar.toLowerCase()}`;

export function createGoogleReader(
  options: GoogleReaderOptions,
): CalendarReader & CalendarGrant & { others: OtherCalendars } {
  const { settings, timeoutMs, maxBytes, fetchImpl } = options;
  const limits: GoogleLimits = { timeoutMs, maxBytes, fetchImpl };
  const tokens = createAccessTokens({
    clientId: settings.clientId,
    clientSecret: options.clientSecret,
    refreshToken: options.refreshToken,
    limits,
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  const ask = async <T>(schema: z.ZodType<T>, url: URL, token: Secret, signal: AbortSignal, seen?: Seen) =>
    parseAnswer(
      schema,
      await fetchIcsFeed(url, {
        ...limits,
        signal,
        statusReason: (status) => {
          if (seen !== undefined) seen.status = status;
          return eventsReason(status);
        },
        maxRedirects: 0,
        request: {
          method: 'GET',
          headers: { accept: 'application/json', authorization: `Bearer ${token.reveal()}` },
        },
      }),
    );

  /** One page. An access token can be withdrawn before its time: one that is refused is replaced once. */
  const page = async <T>(schema: z.ZodType<T>, url: URL, signal: AbortSignal, seen?: Seen): Promise<T> => {
    const token = await tokens.get(signal);
    try {
      return await ask(schema, url, token, signal, seen);
    } catch (error) {
      if (!(error instanceof CalendarReadError) || error.reason !== 'unauthorised') throw error;
      tokens.refused(token);
    }
    return ask(schema, url, await tokens.get(signal), signal, seen);
  };

  /** The account's own address, which names its first calendar; known once the calendars were listed. */
  let account: string | undefined;

  /** Every event of one calendar in the window; a later page that fails leaves it incomplete. */
  const read = async (
    calendar: string,
    window: CalendarWindow,
    signal: AbortSignal,
    of: AnswerOf = NOBODYS_CALENDAR.test(calendar) ? { account } : 'calendar',
  ) => {
    const events: OtherCalendarEvent[] = [];
    let skipped = 0;
    let next: string | undefined;
    for (let pages = 0; pages < MAX_PAGES; pages += 1) {
      let answer: z.infer<typeof EventsPageSchema>;
      try {
        answer = await page(EventsPageSchema, pageUrl(calendar, window, next), signal);
      } catch (error) {
        if (pages === 0 || signal.aborted || !(error instanceof CalendarReadError)) throw error;
        return { events, complete: false, skipped };
      }
      for (const item of answer.items) {
        const event = eventOf(item, of);
        if (event === 'skipped') skipped += 1;
        else if (event !== undefined) events.push({ event, series: isOfSeries(item) });
      }
      next = answer.nextPageToken;
      if (next === undefined) return { events, complete: skipped === 0, skipped };
    }
    return { events, complete: false, skipped };
  };

  const others: OtherCalendars = Object.freeze({
    async list(signal: AbortSignal) {
      const found: CalendarOption[] = [];
      let next: string | undefined;
      for (let pages = 0; pages < CALENDAR_LIST_PAGES; pages += 1) {
        const url = new URL(GOOGLE_CALENDAR_LIST_URL);
        url.search = new URLSearchParams({
          // Those whose events the account may read, not only when they are busy.
          minAccessRole: 'reader',
          maxResults: '100',
          ...(next === undefined ? {} : { pageToken: next }),
        }).toString();
        const seen: Seen = {};
        const answer = await page(CalendarListPageSchema, url, signal, seen).catch((error: unknown) => {
          throw seen.status === 403 ? new CalendarListNotAllowedError() : error;
        });
        for (const { id, summary, summaryOverride, accessRole, primary } of answer.items) {
          if (primary === true) account = id;
          if (!isCalendarId(id)) continue;
          const name = (summaryOverride ?? summary).slice(0, CALENDAR_NAME_MAX);
          found.push({ id, name, ...(accessRole === 'owner' ? { owned: true as const } : {}) });
        }
        next = answer.nextPageToken;
        if (next === undefined) break;
      }
      return found;
    },
    async read(calendar: string, window: CalendarWindow, signal: AbortSignal) {
      // Who made an event on such a calendar is told only by comparing with the account's own address.
      if (NOBODYS_CALENDAR.test(calendar) && account === undefined) await others.list(signal).catch(() => undefined);
      const { events, complete } = await read(calendar, window, signal);
      return { events, complete };
    },
  });

  return Object.freeze({
    source: googleSource(settings.calendar),

    others,

    async list(window, signal): Promise<CalendarListResult> {
      const { events, ...rest } = await read(settings.calendar, window, signal);
      return { events: events.map(({ event }) => event), ...rest };
    },

    /** freebusy.query for the receptionist's calendar and every listed one (S13.6): intervals only. */
    async busy(window, signal, options): Promise<BusyResult> {
      const ids = [...new Set([settings.calendar, ...(options?.calendars ?? [])])].slice(0, FREEBUSY_MAX_CALENDARS);
      const body = JSON.stringify({ timeMin: window.from, timeMax: window.to, items: ids.map((id) => ({ id })) });
      const ask = async (token: Secret) =>
        parseAnswer(
          FreeBusyAnswerSchema,
          await fetchIcsFeed(new URL(GOOGLE_FREEBUSY_URL), {
            ...limits,
            signal,
            statusReason: eventsReason,
            maxRedirects: 0,
            request: {
              method: 'POST',
              headers: {
                accept: 'application/json',
                'content-type': 'application/json',
                authorization: `Bearer ${token.reveal()}`,
              },
              body,
            },
          }),
        );
      const token = await tokens.get(signal);
      let answer: z.infer<typeof FreeBusyAnswerSchema>;
      try {
        answer = await ask(token);
      } catch (error) {
        if (!(error instanceof CalendarReadError) || error.reason !== 'unauthorised') throw error;
        tokens.refused(token);
        answer = await ask(await tokens.get(signal));
      }
      let complete = true;
      const intervals = ids.flatMap((id) => {
        const entry = answer.calendars[id];
        if (entry === undefined || (entry.errors?.length ?? 0) > 0) complete = false;
        return (entry?.busy ?? []).map((b) => ({
          start: new Date(b.start).toISOString(),
          end: new Date(b.end).toISOString(),
        }));
      });
      return { intervals: mergeIntervals(intervals), complete };
    },

    async grant(show, signal): Promise<Secret> {
      const clientSecret = await options.clientSecret();
      if (clientSecret === undefined) throw new CalendarReadError('missing_secret');
      return requestGrant({ clientId: settings.clientId, clientSecret, limits, show, signal, ...options.grantSeams });
    },
  } satisfies CalendarReader & CalendarGrant & { others: OtherCalendars });
}
