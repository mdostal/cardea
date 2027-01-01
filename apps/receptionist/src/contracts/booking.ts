// The `booking` capability contract (d4-booking-contract, D17, D21, D49).
//
// A capability of its own, separate from `calendar` (which is read-only and never writes).
// Every text field from outside (`title`, `description`, `attendee.name`, `note`, provider error
// text) is untrusted data. Failure reasons are a fixed enum only; no provider error text, URL or
// secret ever enters a `BookingError`'s message. A busy time (`BookingBusyError`, S21-03) carries what blocks
// it beside the fixed message: event titles of the booking calendar and the provider's refusal text, which
// go to the operator only, marked untrusted, and never to a caller.

import { z } from 'zod';
import type { CalendarListResult, CalendarWindow } from './calendar.js';
import type { SendPermit } from './outgoing.js';

/** One bookable event type offered by a provider. `title` is untrusted data from outside. */
export const BookingEventTypeSchema = z.strictObject({
  id: z.string().min(1),
  slug: z.string().min(1),
  title: z.string(),
  lengthMinutes: z.number().int().positive(),
  requiresEmail: z.boolean().optional(),
  /** The public page guests book it on, the operator's own domain included. Untrusted data from outside. */
  url: z.string().optional(),
});
export type BookingEventType = z.infer<typeof BookingEventTypeSchema>;

/** A closed UTC time window for querying available slots. */
export const BookingWindowSchema = z.strictObject({
  eventTypeId: z.string().min(1),
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  timeZone: z.string().min(1).optional(),
});
export type BookingWindow = z.infer<typeof BookingWindowSchema>;

/** One available time slot offered by a provider (UTC instants). */
export const BookingSlotSchema = z.strictObject({
  eventTypeId: z.string().min(1),
  start: z.iso.datetime(),
  end: z.iso.datetime().optional(),
});
export type BookingSlot = z.infer<typeof BookingSlotSchema>;

/** Attendee details for a booking. Caller-stated fields are untrusted data. */
export const BookingAttendeeSchema = z.strictObject({
  name: z.string().min(1).max(200),
  email: z.string().email().max(254).optional(),
  phone: z.string().min(1).max(40).optional(),
  timeZone: z.string().min(1).max(80),
});
export type BookingAttendee = z.infer<typeof BookingAttendeeSchema>;

/** One more person invited to a booking (PANT-2718). `name` is untrusted data. */
export const BookingGuestSchema = z.strictObject({
  name: z.string().min(1).max(200),
  email: z.string().email().max(254),
});
export type BookingGuest = z.infer<typeof BookingGuestSchema>;

/** At most this many guests besides the first attendee. */
export const BOOKING_GUESTS_MAX = 20;

/** Input to `BookingAdapter.book`. */
export const BookingRequestSchema = z.strictObject({
  slot: BookingSlotSchema,
  attendee: BookingAttendeeSchema,
  note: z.string().max(500).optional(),
  /** Meeting title; a provider that cannot set one ignores it. */
  title: z.string().min(1).max(200).optional(),
  /** Further people to invite, each with an email address. */
  guests: z.array(BookingGuestSchema).max(BOOKING_GUESTS_MAX).optional(),
  /** Ask the provider for a video meeting link (Google: a Meet link). Default: the adapter's own. */
  meetingLink: z.boolean().optional(),
  /**
   * Cardea's own id of this booking. A provider that can keep a private note on its copy of the event
   * keeps it there (Google: the private property `cardea_booking`), so the meetings sync knows the event.
   */
  reference: z.string().min(1).max(200).optional(),
  /**
   * What a busy time does (S21-03): `refuse` (the default, a caller's booking) refuses with `slot_taken` and
   * reads nothing more; `explain` refuses with a `BookingBusyError` naming what blocks it; `book` books over
   * it, only on an adapter with `bookOverBusy`. Only the operator's own `booking.create` and `booking.approve`
   * on the CLI and the operator API ask for `book`.
   */
  onBusy: z.enum(['refuse', 'explain', 'book']).optional(),
});
export type BookingRequest = z.infer<typeof BookingRequestSchema>;

/** Confirmed booking returned by `BookingAdapter.book`. */
export const BookedAppointmentSchema = z.strictObject({
  bookingId: z.string().min(1),
  eventTypeId: z.string().min(1),
  start: z.iso.datetime(),
  end: z.iso.datetime().optional(),
  status: z.enum(['confirmed', 'pending']),
  /** The video meeting link, when the provider made one. */
  meetingUrl: z.url().optional(),
});
export type BookedAppointment = z.infer<typeof BookedAppointmentSchema>;

/** Input to `BookingAdapter.link` (one-use, expiring link). */
export const BookingLinkRequestSchema = z.strictObject({
  eventType: z.string().min(1),
  expiresAt: z.iso.datetime().optional(),
});
export type BookingLinkRequest = z.infer<typeof BookingLinkRequestSchema>;

/** Single-use, expiring booking link returned by `BookingAdapter.link`. */
export const BookingLinkSchema = z.strictObject({
  url: z.url(),
  expiresAt: z.iso.datetime().optional(),
  oneUse: z.literal(true),
});
export type BookingLink = z.infer<typeof BookingLinkSchema>;

/**
 * Failure reasons a `BookingAdapter` may throw via `BookingError`.
 * Fixed enum only: no response body, URL or secret text ever enters the error.
 */
export const BookingErrorReasonSchema = z.enum([
  'slot_taken',
  'timeout',
  'size_cap',
  'redirect_blocked',
  'insecure_url',
  'private_address',
  'http_error',
  'unreachable',
  'aborted',
  'missing_secret',
  'unauthorised',
  'invalid_request',
  'not_found',
  'provider_error',
]);
export type BookingErrorReason = z.infer<typeof BookingErrorReasonSchema>;

const ERROR_MESSAGES: Record<BookingErrorReason, string> = {
  slot_taken: 'That time slot is no longer available.',
  timeout: 'Booking request timed out.',
  size_cap: 'Booking response exceeded the size cap.',
  redirect_blocked: 'Booking redirect to another host was refused.',
  insecure_url: 'Booking server address must use https.',
  private_address: 'Booking server address points to a private or loopback host.',
  http_error: 'Booking server returned an HTTP error.',
  unreachable: 'Booking server could not be reached.',
  aborted: 'Booking request was aborted.',
  missing_secret: 'Booking secret is not configured.',
  unauthorised: 'Booking server refused the account or API key.',
  invalid_request: 'Booking request was rejected by the server.',
  not_found: 'Booking or event type was not found.',
  provider_error: 'Booking server answered with an error.',
};

/**
 * One event that makes a time busy on the booking calendar (S21-03). `title` is the event's own text on the
 * receptionist's calendar: shown to the operator only, marked untrusted, never told to a caller. An all-day
 * event gives its dates (`YYYY-MM-DD`, the end not included), a timed one UTC instants.
 */
export interface BookingBlocker {
  start: string;
  end: string;
  allDay: boolean;
  outOfOffice: boolean;
  title: string;
}

/** At most this many blockers are named. */
export const BOOKING_BLOCKERS_MAX = 10;

/** What blocks a busy time, as far as the provider says. */
export interface BookingBusy {
  /** The events that block it; empty when the provider names none (Cal.com, Calendly) or they could not be read. */
  blockers: BookingBlocker[];
  /** The provider's own refusal text, capped; untrusted. */
  providerReason?: string;
}

/** Longest provider refusal text kept. */
export const PROVIDER_REASON_MAX = 300;

/**
 * The refusal text of a provider's error answer (`{message}`, `{error: {message}}` or `{error: "..."}`),
 * single-line and capped, or undefined. It is untrusted text and never enters an error message.
 */
export function providerReasonOf(json: unknown): string | undefined {
  const pick = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
  if (typeof json !== 'object' || json === null) return undefined;
  const body = json as Record<string, unknown>;
  const nested = typeof body.error === 'object' && body.error !== null ? (body.error as Record<string, unknown>) : {};
  const raw = pick(nested.message) ?? pick(body.message) ?? pick(body.error) ?? pick(body.title);
  if (raw === undefined) return undefined;
  const text = raw
    .replace(/\p{Cc}+/gu, ' ')
    .trim()
    .slice(0, PROVIDER_REASON_MAX);
  return text === '' ? undefined : text;
}

/** Safe error thrown by booking adapters: carries only a reason enum and a fixed message. */
export class BookingError extends Error {
  readonly reason: BookingErrorReason;

  constructor(reason: BookingErrorReason) {
    super(ERROR_MESSAGES[reason]);
    this.name = 'BookingError';
    this.reason = reason;
  }
}

/**
 * `slot_taken` with what blocks the time (S21-03). The message stays the fixed one; `busy` is for the
 * operator only, so code that answers a caller reads `reason` and never `busy`.
 */
export class BookingBusyError extends BookingError {
  readonly busy: BookingBusy;

  constructor(busy: BookingBusy) {
    super('slot_taken');
    this.name = 'BookingBusyError';
    this.busy = busy;
  }
}

/** What the booking account itself says about its owner's time, for setup only. */
export interface BookingAccount {
  timeZone?: string;
  /** The weekly hours the provider offers times in. Cardea never copies them: the provider applies them itself. */
  hours?: { days: string[]; from: string; to: string }[];
}

/** The `booking` capability contract. */
export interface BookingAdapter {
  /**
   * The operator may book over a busy time (`onBusy: 'book'`), S21-03: the receptionist's own Google
   * calendar. Absent where the provider decides what is free and refuses a taken time (Cal.com, Calendly).
   */
  readonly bookOverBusy?: true;
  /**
   * Whether the time from `start` to `end` (or one slot long) is busy and what blocks it, S21-03:
   * undefined when it is free. Only an adapter that can read its own calendar's events has it.
   */
  busyAt?(time: { start: string; end?: string }, signal: AbortSignal): Promise<BookingBusy | undefined>;
  /** Optional provider-imposed daily booking cap (e.g. Calendly free plan: 5/day). */
  readonly dailyLimit?: number;
  /**
   * The provider knows no working hours: `slots` returns every free moment, nights and weekends too, and
   * Cardea applies hours itself (Google Calendar). Absent for a provider that keeps its own (Cal.com, Calendly).
   */
  readonly everyHour?: true;
  /**
   * The one meeting type this provider offers, used when none is chosen in `booking.event_type` (PANT-3418):
   * Google Calendar has a single slot length, so there is nothing to choose. Absent where the account holds a
   * choice of events (Cal.com, Calendly): those need one chosen.
   */
  readonly defaultEventType?: string;
  /** Lists bookable event types for the configured account. */
  eventTypes(signal: AbortSignal): Promise<BookingEventType[]>;
  /** The account's own time zone and weekly hours, as far as the provider says; setup shows them. */
  account?(signal: AbortSignal): Promise<BookingAccount>;
  checkEventType?(id: string, signal: AbortSignal): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Lists free slots in the given UTC window for an event type. */
  slots(window: BookingWindow, signal: AbortSignal): Promise<BookingSlot[]>;
  /** Books one slot for an attendee. Throws `BookingError('slot_taken')` if the slot is gone. */
  /**
   * `book`, `cancel` and `reschedule` make the provider write to the person: each spends its permit (`handOver`,
   * `calendarText`) before the provider is asked. The gate never withholds one.
   */
  book(request: BookingRequest, signal: AbortSignal, permit: SendPermit): Promise<BookedAppointment>;
  /** Mints a single-use, expiring booking link for an event type. */
  link(request: BookingLinkRequest, signal: AbortSignal): Promise<BookingLink>;
  /** Cancels a booking made by Cardea; providers that can tell attendees do (Google: `sendUpdates=all`). */
  cancel(bookingId: string, signal: AbortSignal, permit: SendPermit): Promise<void>;
  /**
   * Moves a booking made by Cardea to another time and tells the attendees. Absent when the provider has
   * no way to do that (Calendly): the caller then cancels and sends a new one-use link instead.
   */
  reschedule?(request: BookingRescheduleRequest, signal: AbortSignal, permit: SendPermit): Promise<BookedAppointment>;
  /**
   * Reads the calendar this adapter books on, the whole window, as a calendar reader does (PANT-3220): the
   * meetings sync reads what was booked through it and never reaches into the adapter's own access. Each
   * event Cardea booked carries `booked`. Absent when the bookings land on no calendar Cardea can read.
   */
  listEvents?(window: CalendarWindow, signal: AbortSignal): Promise<CalendarListResult>;
  /** Names the calendar `listEvents` reads, as `CalendarReader.source` does, so one calendar is read once. */
  readonly eventsSource?: string;
}

/** Input to `BookingAdapter.reschedule`. */
export const BookingRescheduleRequestSchema = z.strictObject({
  bookingId: z.string().min(1),
  slot: BookingSlotSchema,
  /** The zone the times are written in for the attendees. */
  timeZone: z.string().min(1).max(80).optional(),
});
export type BookingRescheduleRequest = z.infer<typeof BookingRescheduleRequestSchema>;
