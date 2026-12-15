// Secondary Google Calendar provisioning, free/busy checks, and per-receptionist booking
// inside a shared concierge Google account (s10-calendar-plus-tags, S10.13).
//
// Each receptionist owns one secondary calendar inside the shared concierge account. Bookings
// made by a receptionist are written only to its own secondary calendar, and free/busy checks
// query only that secondary calendar, so one receptionist's bookings never block another's time.
import type { Secret } from '@cardea/conversation';
import { z } from 'zod';
import {
  type BookedAppointment,
  type BookingAdapter,
  BookingError,
  type BookingErrorReason,
  type BookingEventType,
  type BookingSlot,
} from '../../../contracts/booking.js';
import { type CalendarErrorReason, CalendarReadError } from '../../../contracts/calendar.js';
import { fetchIcsFeed } from '../ics-feed/index.js';
import {
  GOOGLE_CALENDARS_CREATE_URL,
  GOOGLE_CALENDARS_URL,
  GOOGLE_FREEBUSY_URL,
} from './settings.js';
import { createAccessTokens, type GoogleLimits, parseAnswer } from './tokens.js';

export interface GoogleSecondaryCalendar {
  id: string;
  summary: string;
}

export interface BusyInterval {
  start: string;
  end: string;
}

export interface GoogleConciergeAuth extends GoogleLimits {
  clientId: string;
  clientSecret(): Promise<Secret | undefined>;
  refreshToken(): Promise<Secret | undefined>;
  now?: () => number;
}

export interface GoogleSecondaryBookingOptions extends GoogleConciergeAuth {
  /** Secondary calendar ID belonging to this receptionist. */
  calendarId: string;
  /** Receptionist slug (used for event metadata/summary prefix). */
  receptionistSlug: string;
  /** Default slot length in minutes (default 30). */
  slotMinutes?: number;
}

const CreatedCalendarSchema = z.object({
  id: z.string().min(1),
  summary: z.string().default(''),
});

const FreeBusyResponseSchema = z.object({
  calendars: z.record(
    z.string(),
    z.object({
      busy: z
        .array(
          z.object({
            start: z.iso.datetime({ offset: true }),
            end: z.iso.datetime({ offset: true }),
          }),
        )
        .default([]),
    }),
  ),
});

const CreatedEventSchema = z.object({
  id: z.string().min(1),
  status: z.enum(['confirmed', 'tentative', 'cancelled']).default('confirmed'),
  start: z.object({ dateTime: z.iso.datetime({ offset: true }) }),
  end: z.object({ dateTime: z.iso.datetime({ offset: true }) }),
});

const apiReason = (status: number): CalendarErrorReason => (status === 401 ? 'unauthorised' : 'provider_error');

function toBookingError(error: unknown): BookingError {
  if (error instanceof BookingError) return error;
  if (error instanceof CalendarReadError) {
    const map: Partial<Record<CalendarErrorReason, BookingErrorReason>> = {
      timeout: 'timeout',
      size_cap: 'size_cap',
      redirect_blocked: 'redirect_blocked',
      insecure_url: 'insecure_url',
      private_address: 'private_address',
      http_error: 'http_error',
      unreachable: 'unreachable',
      aborted: 'aborted',
      missing_secret: 'missing_secret',
      unauthorised: 'unauthorised',
      provider_error: 'provider_error',
    };
    return new BookingError(map[error.reason] ?? 'provider_error');
  }
  return new BookingError('provider_error');
}

function makeAuthorizedRequest(auth: GoogleConciergeAuth) {
  const limits: GoogleLimits = {
    timeoutMs: auth.timeoutMs,
    maxBytes: auth.maxBytes,
    fetchImpl: auth.fetchImpl,
  };
  const tokens = createAccessTokens({
    clientId: auth.clientId,
    clientSecret: auth.clientSecret,
    refreshToken: auth.refreshToken,
    limits,
    ...(auth.now === undefined ? {} : { now: auth.now }),
  });

  const runOnce = async (
    url: URL,
    method: 'GET' | 'POST' | 'DELETE',
    body: unknown | undefined,
    token: Secret,
    signal: AbortSignal,
  ) =>
    fetchIcsFeed(url, {
      ...limits,
      signal,
      statusReason: apiReason,
      maxRedirects: 0,
      request: {
        method,
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${token.reveal()}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    });

  return async (url: URL, method: 'GET' | 'POST' | 'DELETE', body: unknown | undefined, signal: AbortSignal) => {
    const token = await tokens.get(signal);
    try {
      return await runOnce(url, method, body, token, signal);
    } catch (error) {
      if (!(error instanceof CalendarReadError) || error.reason !== 'unauthorised') throw error;
      tokens.refused(token);
    }
    return runOnce(url, method, body, await tokens.get(signal), signal);
  };
}

/**
 * Provisions a new secondary Google Calendar inside the shared concierge account for one receptionist.
 */
export async function provisionSecondaryCalendar(
  auth: GoogleConciergeAuth,
  opts: { receptionistSlug: string; summary?: string; timeZone?: string; signal: AbortSignal },
): Promise<GoogleSecondaryCalendar> {
  const send = makeAuthorizedRequest(auth);
  const summary = opts.summary ?? `Cardea (${opts.receptionistSlug})`;
  const answer = await send(
    new URL(GOOGLE_CALENDARS_CREATE_URL),
    'POST',
    {
      summary,
      ...(opts.timeZone === undefined ? {} : { timeZone: opts.timeZone }),
    },
    opts.signal,
  );
  const parsed = parseAnswer(CreatedCalendarSchema, answer);
  return { id: parsed.id, summary: parsed.summary || summary };
}

/**
 * Queries Google Calendar FreeBusy API for a single secondary calendar.
 * Only busy intervals on `calendarId` are returned.
 */
export async function querySecondaryFreeBusy(
  auth: GoogleConciergeAuth,
  opts: { calendarId: string; from: string; to: string; signal: AbortSignal },
): Promise<BusyInterval[]> {
  const send = makeAuthorizedRequest(auth);
  const answer = await send(
    new URL(GOOGLE_FREEBUSY_URL),
    'POST',
    {
      timeMin: opts.from,
      timeMax: opts.to,
      items: [{ id: opts.calendarId }],
    },
    opts.signal,
  );
  const parsed = parseAnswer(FreeBusyResponseSchema, answer);
  const entry = parsed.calendars[opts.calendarId];
  if (entry === undefined) return [];
  return entry.busy.map((interval) => ({
    start: new Date(interval.start).toISOString(),
    end: new Date(interval.end).toISOString(),
  }));
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/**
 * Creates a `BookingAdapter` backed by a receptionist's own secondary Google Calendar inside the
 * shared concierge account. Bookings land only on `calendarId`, and `slots()` / `book()` check
 * free/busy only on `calendarId`.
 */
export function createGoogleSecondaryBookingAdapter(options: GoogleSecondaryBookingOptions): BookingAdapter {
  const slotMinutes = options.slotMinutes ?? 30;
  const slotMs = slotMinutes * 60_000;
  const eventTypeId = `google-secondary-${slotMinutes}m`;
  const send = makeAuthorizedRequest(options);

  const eventType: BookingEventType = {
    id: eventTypeId,
    slug: `${options.receptionistSlug}-${slotMinutes}m`,
    title: `${slotMinutes}-minute meeting`,
    lengthMinutes: slotMinutes,
    requiresEmail: false,
  };

  return Object.freeze({
    async eventTypes(signal: AbortSignal): Promise<BookingEventType[]> {
      if (signal.aborted) throw new BookingError('aborted');
      return [eventType];
    },

    async slots(window, signal): Promise<BookingSlot[]> {
      try {
        const busy = await querySecondaryFreeBusy(options, {
          calendarId: options.calendarId,
          from: window.from,
          to: window.to,
          signal,
        });
        const busyRanges = busy.map((b) => ({ start: Date.parse(b.start), end: Date.parse(b.end) }));
        const fromMs = Date.parse(window.from);
        const toMs = Date.parse(window.to);
        const slots: BookingSlot[] = [];
        for (let cursor = fromMs; cursor + slotMs <= toMs; cursor += slotMs) {
          const end = cursor + slotMs;
          const blocked = busyRanges.some((b) => overlaps(cursor, end, b.start, b.end));
          if (!blocked) {
            slots.push({
              eventTypeId: window.eventTypeId,
              start: new Date(cursor).toISOString(),
              end: new Date(end).toISOString(),
            });
          }
        }
        return slots;
      } catch (error) {
        throw toBookingError(error);
      }
    },

    async book(request, signal): Promise<BookedAppointment> {
      try {
        const startMs = Date.parse(request.slot.start);
        const endIso = request.slot.end ?? new Date(startMs + slotMs).toISOString();
        const endMs = Date.parse(endIso);

        // Verify availability on this receptionist's secondary calendar only.
        const busy = await querySecondaryFreeBusy(options, {
          calendarId: options.calendarId,
          from: request.slot.start,
          to: endIso,
          signal,
        });
        if (busy.some((b) => overlaps(startMs, endMs, Date.parse(b.start), Date.parse(b.end)))) {
          throw new BookingError('slot_taken');
        }

        const url = new URL(`${GOOGLE_CALENDARS_URL}${encodeURIComponent(options.calendarId)}/events`);
        const attendees = request.attendee.email ? [{ email: request.attendee.email }] : [];
        const answer = await send(
          url,
          'POST',
          {
            summary: `Booking with ${request.attendee.name}`,
            ...(request.note === undefined ? {} : { description: request.note }),
            start: { dateTime: request.slot.start, timeZone: request.attendee.timeZone },
            end: { dateTime: endIso, timeZone: request.attendee.timeZone },
            ...(attendees.length === 0 ? {} : { attendees }),
          },
          signal,
        );
        const created = parseAnswer(CreatedEventSchema, answer);
        return {
          bookingId: created.id,
          eventTypeId: request.slot.eventTypeId,
          start: new Date(created.start.dateTime).toISOString(),
          end: new Date(created.end.dateTime).toISOString(),
          status: created.status === 'confirmed' ? 'confirmed' : 'pending',
        };
      } catch (error) {
        throw toBookingError(error);
      }
    },

    async link(): Promise<never> {
      throw new BookingError('invalid_request');
    },

    async cancel(bookingId: string, signal: AbortSignal): Promise<void> {
      try {
        const url = new URL(
          `${GOOGLE_CALENDARS_URL}${encodeURIComponent(options.calendarId)}/events/${encodeURIComponent(bookingId)}`,
        );
        await send(url, 'DELETE', undefined, signal);
      } catch (error) {
        throw toBookingError(error);
      }
    },
  } satisfies BookingAdapter);
}
