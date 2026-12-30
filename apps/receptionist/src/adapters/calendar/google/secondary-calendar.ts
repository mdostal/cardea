// Secondary Google Calendar provisioning, free/busy checks, and per-receptionist booking
// inside a shared concierge Google account (s10-calendar-plus-tags, S10.13).
//
// Each receptionist owns one secondary calendar inside the shared concierge account. Bookings
// made by a receptionist are written only to its own secondary calendar, and free/busy checks
// query only that secondary calendar, so one receptionist's bookings never block another's time.

import { randomUUID } from 'node:crypto';
import type { Secret } from '@cardea/conversation';
import { z } from 'zod';
import {
  BOOKING_BLOCKERS_MAX,
  type BookedAppointment,
  type BookingAdapter,
  type BookingBlocker,
  type BookingBusy,
  BookingBusyError,
  BookingError,
  type BookingErrorReason,
  type BookingEventType,
  type BookingRequest,
  type BookingRescheduleRequest,
  type BookingSlot,
} from '../../../contracts/booking.js';
import { type CalendarErrorReason, CalendarReadError } from '../../../contracts/calendar.js';
import type { SendPermit } from '../../../contracts/outgoing.js';
import { calendarText, handOver } from '../../../outgoing/permit.js';
import { fetchIcsFeed } from '../ics-feed/index.js';
import { CARDEA_BOOKING_PROPERTY, CARDEA_RECEPTIONIST_PROPERTY } from './events.js';
import { createGoogleReader, googleSource } from './reader.js';
import { GOOGLE_CALENDARS_CREATE_URL, GOOGLE_CALENDARS_URL, GOOGLE_FREEBUSY_URL } from './settings.js';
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
  /** Add a Google Meet link when the request does not say (setting `booking.meet_link`, default true). */
  meetLink?: boolean;
  /**
   * The receptionist's own plus address in the concierge account (D69, PANT-3220), invited to every
   * booking as a guest who accepted, so the meeting is on the receptionist's own calendar too.
   */
  ownAddress?: string;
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
  hangoutLink: z.string().optional(),
});

/** One event of `events.list` as far as naming a blocker needs it (S21-03). */
const BlockingEventSchema = z.object({
  id: z.string().optional(),
  status: z.enum(['confirmed', 'tentative', 'cancelled']).default('confirmed'),
  summary: z.string().default(''),
  eventType: z.string().optional(),
  transparency: z.string().optional(),
  start: z.object({ date: z.string().optional(), dateTime: z.iso.datetime({ offset: true }).optional() }),
  end: z.object({ date: z.string().optional(), dateTime: z.iso.datetime({ offset: true }).optional() }),
});

const BlockingPageSchema = z.object({ items: z.array(z.unknown()).default([]) });

/** Longest event title named in a blocker. */
const BLOCKER_TITLE_MAX = 200;

/**
 * The events of one `events.list` page that make a time busy: not cancelled, not marked free, each with
 * whether it lasts whole days and whether it is an out-of-office entry. The title is the event's own text.
 */
export function blockersOf(items: readonly unknown[], skip?: string): BookingBlocker[] {
  const out: BookingBlocker[] = [];
  for (const item of items) {
    const { data } = BlockingEventSchema.safeParse(item);
    if (data === undefined || data.status === 'cancelled' || data.transparency === 'transparent') continue;
    if (skip !== undefined && data.id === skip) continue;
    const allDay = data.start.dateTime === undefined;
    const start = data.start.dateTime ?? data.start.date;
    const end = data.end.dateTime ?? data.end.date;
    if (start === undefined || end === undefined) continue;
    out.push({
      start: allDay ? start : new Date(start).toISOString(),
      end: allDay ? end : new Date(end).toISOString(),
      allDay,
      outOfOffice: data.eventType === 'outOfOffice',
      title: data.summary
        .replace(/\p{Cc}+/gu, ' ')
        .trim()
        .slice(0, BLOCKER_TITLE_MAX),
    });
    if (out.length >= BOOKING_BLOCKERS_MAX) break;
  }
  return out;
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** Every write tells the attendees: Google sends the invitation, the change and the cancellation by email. */
export const GOOGLE_SEND_UPDATES = 'all';

/** The Meet link of a created or changed event, only when it is a plain https address on meet.google.com. */
function meetUrlOf(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && url.hostname === 'meet.google.com' ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** Who books (PANT-3220): the receptionist, and its own plus address when it is known. */
export interface GoogleBookingOwner {
  receptionist: string;
  address?: string;
}

/**
 * The event body for a new booking: title, description, attendees and, when asked, a Meet link. With
 * `owner`, the private properties `cardea_booking` and `cardea_receptionist` that tell the meetings sync
 * the receptionist booked it, and the receptionist's own address as a guest who accepted.
 */
export function googleEventBody(
  request: BookingRequest,
  endIso: string,
  meetLink: boolean,
  requestId: string = randomUUID(),
  owner?: GoogleBookingOwner,
): Record<string, unknown> {
  const emails = new Set<string>();
  const attendees: { email: string; displayName?: string; responseStatus?: 'accepted' }[] = [];
  const add = (email: string | undefined, name: string) => {
    if (email === undefined) return;
    const key = email.toLowerCase();
    if (emails.has(key)) return;
    emails.add(key);
    attendees.push({ email, displayName: name });
  };
  add(request.attendee.email, request.attendee.name);
  for (const guest of request.guests ?? []) add(guest.email, guest.name);
  const own = owner?.address?.toLowerCase();
  if (own !== undefined && !emails.has(own)) {
    emails.add(own);
    attendees.push({ email: own, responseStatus: 'accepted' });
  }
  return {
    summary: request.title ?? `Meeting with ${request.attendee.name}`,
    ...(request.note === undefined ? {} : { description: request.note }),
    start: { dateTime: request.slot.start, timeZone: request.attendee.timeZone },
    end: { dateTime: endIso, timeZone: request.attendee.timeZone },
    ...(attendees.length === 0 ? {} : { attendees }),
    ...(meetLink
      ? { conferenceData: { createRequest: { requestId, conferenceSolutionKey: { type: 'hangoutsMeet' } } } }
      : {}),
    ...(owner === undefined
      ? {}
      : {
          extendedProperties: {
            private: {
              [CARDEA_BOOKING_PROPERTY]: request.reference ?? requestId,
              [CARDEA_RECEPTIONIST_PROPERTY]: owner.receptionist,
            },
          },
        }),
  };
}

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

  const runOnce = async (url: URL, method: Method, body: unknown | undefined, token: Secret, signal: AbortSignal) =>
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

  return async (url: URL, method: Method, body: unknown | undefined, signal: AbortSignal) => {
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
  const owner: GoogleBookingOwner = {
    receptionist: options.receptionistSlug,
    ...(options.ownAddress === undefined ? {} : { address: options.ownAddress }),
  };
  // Reading the booked events uses this adapter's own client and permission, behind `listEvents`.
  const reader = createGoogleReader({
    settings: { clientId: options.clientId, calendar: options.calendarId },
    clientSecret: options.clientSecret,
    refreshToken: options.refreshToken,
    timeoutMs: options.timeoutMs,
    maxBytes: options.maxBytes,
    fetchImpl: options.fetchImpl,
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  const eventType: BookingEventType = {
    id: eventTypeId,
    slug: `${options.receptionistSlug}-${slotMinutes}m`,
    title: `${slotMinutes}-minute meeting`,
    lengthMinutes: slotMinutes,
    requiresEmail: false,
  };

  const eventsUrl = (eventId?: string): URL =>
    new URL(
      `${GOOGLE_CALENDARS_URL}${encodeURIComponent(options.calendarId)}/events${
        eventId === undefined ? '' : `/${encodeURIComponent(eventId)}`
      }`,
    );

  /** The events of the window that block it, read from this receptionist's calendar (S21-03). */
  async function readBlockers(fromIso: string, toIso: string, signal: AbortSignal, skip?: string) {
    const url = eventsUrl();
    url.search = new URLSearchParams({
      timeMin: fromIso,
      timeMax: toIso,
      singleEvents: 'true',
      maxResults: String(BOOKING_BLOCKERS_MAX * 5),
    }).toString();
    const page = parseAnswer(BlockingPageSchema, await send(url, 'GET', undefined, signal));
    return blockersOf(page.items, skip);
  }

  /**
   * Checks free/busy on this receptionist's secondary calendar only. Moving an event checks the new time
   * against everything but the event itself, which Google reports as busy at its old time only. A busy
   * time is refused with `slot_taken`; with `explain` the refusal names what blocks it, and with `book`
   * (a new booking only) it is booked over.
   */
  async function ensureFree(
    fromIso: string,
    toIso: string,
    signal: AbortSignal,
    moving?: string,
    onBusy: 'refuse' | 'explain' | 'book' = 'refuse',
  ): Promise<void> {
    const startMs = Date.parse(fromIso);
    const endMs = Date.parse(toIso);
    const busy = await querySecondaryFreeBusy(options, {
      calendarId: options.calendarId,
      from: fromIso,
      to: toIso,
      signal,
    });
    if (!busy.some((b) => overlaps(startMs, endMs, Date.parse(b.start), Date.parse(b.end)))) return;
    if (moving !== undefined) {
      // Free/busy does not say which event is busy: ask for the moved event and ignore its own interval.
      const own = parseAnswer(CreatedEventSchema, await send(eventsUrl(moving), 'GET', undefined, signal));
      const ownStart = Date.parse(own.start.dateTime);
      const ownEnd = Date.parse(own.end.dateTime);
      const others = busy.filter((b) => !(Date.parse(b.start) === ownStart && Date.parse(b.end) === ownEnd));
      if (!others.some((b) => overlaps(startMs, endMs, Date.parse(b.start), Date.parse(b.end)))) return;
      throw new BookingError('slot_taken');
    }
    if (onBusy === 'book') return;
    if (onBusy === 'refuse') throw new BookingError('slot_taken');
    let blockers: BookingBlocker[] = [];
    try {
      blockers = await readBlockers(fromIso, toIso, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      // The time is busy all the same; only its name could not be read.
    }
    throw new BookingBusyError({ blockers });
  }

  const appointment = (event: z.infer<typeof CreatedEventSchema>, eventTypeId: string): BookedAppointment => {
    const meetingUrl = meetUrlOf(event.hangoutLink);
    return {
      bookingId: event.id,
      eventTypeId,
      start: new Date(event.start.dateTime).toISOString(),
      end: new Date(event.end.dateTime).toISOString(),
      status: event.status === 'confirmed' ? 'confirmed' : 'pending',
      ...(meetingUrl === undefined ? {} : { meetingUrl }),
    };
  };

  return Object.freeze({
    everyHour: true,
    bookOverBusy: true,
    defaultEventType: eventTypeId,

    async busyAt(time, signal): Promise<BookingBusy | undefined> {
      try {
        const endIso = time.end ?? new Date(Date.parse(time.start) + slotMs).toISOString();
        const startMs = Date.parse(time.start);
        const endMs = Date.parse(endIso);
        const busy = await querySecondaryFreeBusy(options, {
          calendarId: options.calendarId,
          from: time.start,
          to: endIso,
          signal,
        });
        if (!busy.some((b) => overlaps(startMs, endMs, Date.parse(b.start), Date.parse(b.end)))) return undefined;
        let blockers: BookingBlocker[] = [];
        try {
          blockers = await readBlockers(time.start, endIso, signal);
        } catch (error) {
          if (signal.aborted) throw error;
        }
        return { blockers };
      } catch (error) {
        throw toBookingError(error);
      }
    },

    eventsSource: googleSource(options.calendarId),

    listEvents: (window, signal) => reader.list(window, signal),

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
        // On the clock (10:00, 10:30), never at the minute somebody happened to ask.
        const gridMs = 3_600_000 % slotMs === 0 ? slotMs : 1_800_000;
        for (let cursor = Math.ceil(fromMs / gridMs) * gridMs; cursor + slotMs <= toMs; cursor += slotMs) {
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

    async book(request, signal, permit): Promise<BookedAppointment> {
      await handOver(permit, { thread: '', text: calendarText('book', request) });
      try {
        const startMs = Date.parse(request.slot.start);
        const endIso = request.slot.end ?? new Date(startMs + slotMs).toISOString();

        await ensureFree(request.slot.start, endIso, signal, undefined, request.onBusy);

        const meet = request.meetingLink ?? options.meetLink ?? true;
        const url = eventsUrl();
        url.searchParams.set('sendUpdates', GOOGLE_SEND_UPDATES);
        if (meet) url.searchParams.set('conferenceDataVersion', '1');
        const answer = await send(url, 'POST', googleEventBody(request, endIso, meet, undefined, owner), signal);
        return appointment(parseAnswer(CreatedEventSchema, answer), request.slot.eventTypeId);
      } catch (error) {
        throw toBookingError(error);
      }
    },

    async link(): Promise<never> {
      throw new BookingError('invalid_request');
    },

    async cancel(bookingId: string, signal: AbortSignal, permit: SendPermit): Promise<void> {
      await handOver(permit, { thread: '', text: calendarText('cancel', bookingId) });
      try {
        const url = eventsUrl(bookingId);
        url.searchParams.set('sendUpdates', GOOGLE_SEND_UPDATES);
        await send(url, 'DELETE', undefined, signal);
      } catch (error) {
        throw toBookingError(error);
      }
    },

    async reschedule(
      request: BookingRescheduleRequest,
      signal: AbortSignal,
      permit: SendPermit,
    ): Promise<BookedAppointment> {
      await handOver(permit, { thread: '', text: calendarText('move', request) });
      try {
        const startMs = Date.parse(request.slot.start);
        const endIso = request.slot.end ?? new Date(startMs + slotMs).toISOString();
        await ensureFree(request.slot.start, endIso, signal, request.bookingId);
        const url = eventsUrl(request.bookingId);
        url.searchParams.set('sendUpdates', GOOGLE_SEND_UPDATES);
        const zone = request.timeZone === undefined ? {} : { timeZone: request.timeZone };
        const answer = await send(
          url,
          'PATCH',
          { start: { dateTime: request.slot.start, ...zone }, end: { dateTime: endIso, ...zone } },
          signal,
        );
        return appointment(parseAnswer(CreatedEventSchema, answer), request.slot.eventTypeId);
      } catch (error) {
        throw toBookingError(error);
      }
    },
  } satisfies BookingAdapter);
}
