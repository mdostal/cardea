// Operator booking service: list requests, approve, refuse, and cancel a Cardea booking (D4.16).
// Approving claims the row atomically (`requested` -> `booking`) before calling the provider so
// two concurrent approvals never book twice. `slot_taken` returns a plain refusal reason.
// `create` is the operator's own meeting (PANT-2718): held for approval unless the receptionist's
// `booking.create_mode` is `book` and the call did not come over MCP. `reschedule` moves a booking at
// the provider; one that cannot move bookings (Calendly) is cancelled and a new one-use link is minted.
import type { BookingAdapter, BookingError, BookingLink } from '../contracts/booking.js';
import { intakeInvitation } from '../intake/channels.js';
import type { BookingStore, StoredBooking, StoredGuest } from './store.js';
import { mayBeBooked } from './uncertain.js';

/** `hold` keeps an operator-made meeting for approval; `book` books it at once (`booking.create_mode`). */
export type CreateMode = 'hold' | 'book';
export type BookingActionResult = { ok: true; booking: StoredBooking } | { ok: false; reason: string };

const LOOK_FIRST =
  'It is not known whether the booking provider made this booking. Look in the calendar there; a minute after the attempt you can refuse the request here to clear it.';

/** What approving or turning down a request answers once its time has passed (PANT-3416). */
export const EXPIRED = 'This request expired: its time passed without an answer. Offer the person a new time.';

/** A meeting the operator asks for (`booking.create`). The first attendee is the main one. */
export interface NewMeeting {
  title: string;
  start: string;
  end?: string;
  eventTypeId?: string;
  attendees: readonly StoredGuest[];
  note?: string;
  meetingLink?: boolean;
  /**
   * Booked on a setup link (S16-11): the main attendee's first such booking is the intake call, and its
   * title and invitation say so and what to have ready. A later one by the same address is ordinary.
   */
  setupLink?: boolean;
}

/** What `create` may do: `book` books straight away; MCP callers always get `hold`. */
export interface CreateOptions {
  mode: CreateMode;
}

/** The receptionist settings the service reads. */
export interface BookingServiceSettings {
  now?(): number;
  event_type?: string;
  time_zone: string;
  meet_link: boolean;
}

export type BookingRescheduleResult =
  { ok: true; booking: StoredBooking; link?: BookingLink; notice?: string } | { ok: false; reason: string };

/** Said to the operator when the provider cannot move a booking (Calendly). */
export const RESCHEDULE_BY_LINK =
  'This calendar cannot move a booking. The booking was cancelled, which tells the attendee, and here is a one-use booking link: send it to them so they can choose a new time.';

export interface BookingService {
  list(limit?: number): Promise<StoredBooking[]>;
  /** `email` is the caller's address when the request has none, or a better one. */
  approve(id: string, email?: string, signal?: AbortSignal): Promise<BookingActionResult>;
  refuse(id: string): Promise<BookingActionResult>;
  cancel(id: string, signal?: AbortSignal): Promise<BookingActionResult>;
  /** Holds a meeting for approval, or books it at once when `mode` is `book`. */
  create(meeting: NewMeeting, options?: CreateOptions, signal?: AbortSignal): Promise<BookingActionResult>;
  /** Moves a booking made by Cardea to `start` (and `end`). */
  reschedule(id: string, to: { start: string; end?: string }, signal?: AbortSignal): Promise<BookingRescheduleResult>;
}

const DEFAULT_SETTINGS: BookingServiceSettings = { time_zone: 'UTC', meet_link: true };

export function createBookingService(
  store: BookingStore,
  adapter: BookingAdapter | undefined,
  settings: BookingServiceSettings = DEFAULT_SETTINGS,
): BookingService {
  /** An unanswered request whose time has come is marked expired before anyone reads or approves it (PANT-3416). */
  const expire = () => store.expirePast(new Date(settings.now?.() ?? Date.now()).toISOString());

  const service: BookingService = {
    async list(limit = 50): Promise<StoredBooking[]> {
      await expire();
      return store.list(limit);
    },

    async approve(id: string, email?: string, signal = AbortSignal.timeout(10_000)): Promise<BookingActionResult> {
      if (!adapter) return { ok: false, reason: 'No booking adapter is configured.' };
      await expire();
      const held = await store.get(id);
      if (held?.state === 'expired') return { ok: false, reason: EXPIRED };
      if (held?.move) {
        if (
          held.state !== 'requested' ||
          !adapter.reschedule ||
          !held.contactId ||
          email !== undefined ||
          Date.parse(held.slotStart) <= (settings.now?.() ?? Date.now())
        ) {
          return { ok: false, reason: 'This move cannot be approved.' };
        }
        if (!(await store.claimForBooking(id))) return { ok: false, reason: 'Move already processed.' };
        const original = await store.get(held.move.id);
        if (
          !original ||
          original.origin !== 'caller' ||
          original.contactId !== held.contactId ||
          original.eventTypeId !== held.eventTypeId ||
          original.slotStart !== held.move.from ||
          Date.parse(original.slotStart) <= (settings.now?.() ?? Date.now())
        ) {
          await store.releaseBookingClaim(id);
          return { ok: false, reason: 'Original booking changed or expired.' };
        }
        const result = await service.reschedule(
          original.id,
          { start: held.slotStart, ...(held.slotEnd ? { end: held.slotEnd } : {}) },
          signal,
        );
        if (result.ok) await store.dropClaim(id);
        else if (result.reason !== LOOK_FIRST) await store.releaseBookingClaim(id);
        return result;
      }
      if (held?.state === 'requested' && !(email ?? held.attendeeEmail)) {
        return { ok: false, reason: 'This request has no email address, and a booking needs one: give it with email.' };
      }
      const claimed = await store.claimForBooking(id, email);
      if (!claimed) {
        const existing = await store.get(id);
        if (!existing) return { ok: false, reason: 'Booking request not found.' };
        if (existing.state === 'booked') return { ok: false, reason: 'Booking request is already booked.' };
        if (existing.state === 'booking') return { ok: false, reason: LOOK_FIRST };
        return { ok: false, reason: `Cannot approve a booking in state ${existing.state}.` };
      }

      const existing = await store.get(id);
      if (!existing) return { ok: false, reason: 'Booking request not found.' };

      try {
        const booked = await adapter.book(
          {
            slot: {
              eventTypeId: existing.eventTypeId,
              start: existing.slotStart,
              ...(existing.slotEnd ? { end: existing.slotEnd } : {}),
            },
            attendee: {
              name: existing.attendeeName,
              ...(existing.attendeeEmail ? { email: existing.attendeeEmail } : {}),
              ...(existing.attendeePhone ? { phone: existing.attendeePhone } : {}),
              timeZone: existing.attendeeTimeZone,
            },
            ...(existing.note ? { note: existing.note } : {}),
            ...(existing.title ? { title: existing.title } : {}),
            ...(existing.guests.length > 0 ? { guests: existing.guests } : {}),
            meetingLink: existing.meetingLink ?? settings.meet_link,
            reference: existing.id,
          },
          signal,
        );
        const updated = await store.finishBooking(id, booked.bookingId, undefined, booked.meetingUrl);
        if (!updated) return { ok: false, reason: 'Booking request was already processed.' };
        return { ok: true, booking: updated };
      } catch (error) {
        if (mayBeBooked(error)) return { ok: false, reason: LOOK_FIRST };
        await store.releaseBookingClaim(id);
        return { ok: false, reason: (error as BookingError).message };
      }
    },

    async refuse(id: string): Promise<BookingActionResult> {
      await expire();
      const existing = await store.get(id);
      if (!existing) return { ok: false, reason: 'Booking request not found.' };
      if (existing.state === 'expired') return { ok: false, reason: EXPIRED };
      if (existing.state !== 'requested' && existing.state !== 'booking') {
        return { ok: false, reason: `Cannot refuse a booking in state ${existing.state}.` };
      }
      const updated = await store.markRefused(id);
      if (!updated) return { ok: false, reason: 'This request is being booked at the moment. Try again in a minute.' };
      return { ok: true, booking: updated };
    },

    async cancel(id: string, signal = AbortSignal.timeout(10_000)): Promise<BookingActionResult> {
      const existing = await store.get(id);
      if (!existing) return { ok: false, reason: 'Booking not found.' };
      if (existing.state !== 'booked' || !existing.providerBookingId) {
        return { ok: false, reason: 'Only a booking made by Cardea can be cancelled.' };
      }
      if (!adapter) return { ok: false, reason: 'No booking adapter is configured.' };

      await adapter.cancel(existing.providerBookingId, signal);
      const updated = await store.markCancelled(id);
      if (!updated) return { ok: false, reason: 'Booking was already cancelled.' };
      return { ok: true, booking: updated };
    },

    async create(meeting, options = { mode: 'hold' }, signal = AbortSignal.timeout(10_000)) {
      const [first, ...guests] = meeting.attendees;
      if (!first) return { ok: false, reason: 'A meeting needs at least one attendee with an email address.' };
      const eventTypeId = meeting.eventTypeId ?? settings.event_type;
      if (!eventTypeId) return { ok: false, reason: 'Give an event type, or set booking.event_type first.' };
      if (meeting.end !== undefined && Date.parse(meeting.end) <= Date.parse(meeting.start)) {
        return { ok: false, reason: 'The meeting must end after it starts.' };
      }
      const intakeCall = meeting.setupLink === true && !(await store.hasIntakeCall(first.email));
      const { title, note } = intakeCall
        ? intakeInvitation(meeting.title, meeting.note)
        : { title: meeting.title, note: meeting.note };
      const held = await store.create({
        eventTypeId,
        slotStart: meeting.start,
        ...(meeting.end ? { slotEnd: meeting.end } : {}),
        state: 'requested',
        attendeeName: first.name,
        attendeeEmail: first.email,
        attendeeTimeZone: settings.time_zone,
        ...(note ? { note } : {}),
        title,
        guests,
        ...(meeting.meetingLink === undefined ? {} : { meetingLink: meeting.meetingLink }),
        origin: 'operator',
        ...(intakeCall ? { intakeCall } : {}),
      });
      if (options.mode !== 'book') return { ok: true, booking: held };
      return service.approve(held.id, undefined, signal);
    },

    async reschedule(id, to, signal = AbortSignal.timeout(10_000)) {
      const existing = await store.get(id);
      if (!existing) return { ok: false, reason: 'Booking not found.' };
      if (existing.state !== 'booked' || !existing.providerBookingId) {
        return {
          ok: false,
          reason: 'Only a booking made by Cardea can be moved. A held request can be refused and asked again.',
        };
      }
      if (!adapter) return { ok: false, reason: 'No booking adapter is configured.' };
      if (to.end !== undefined && Date.parse(to.end) <= Date.parse(to.start)) {
        return { ok: false, reason: 'The meeting must end after it starts.' };
      }

      if (!adapter.reschedule) {
        // Mint the link first: when that fails, the booking stays as it was.
        let link: BookingLink;
        try {
          link = await adapter.link({ eventType: existing.eventTypeId }, signal);
        } catch (error) {
          return { ok: false, reason: (error as BookingError).message };
        }
        await adapter.cancel(existing.providerBookingId, signal);
        const cancelled = await store.markCancelled(id);
        if (!cancelled) return { ok: false, reason: 'Booking was already cancelled.' };
        return { ok: true, booking: cancelled, link, notice: RESCHEDULE_BY_LINK };
      }

      try {
        const moved = await adapter.reschedule(
          {
            bookingId: existing.providerBookingId,
            slot: { eventTypeId: existing.eventTypeId, start: to.start, ...(to.end ? { end: to.end } : {}) },
            timeZone: existing.attendeeTimeZone,
          },
          signal,
        );
        const updated = await store.markRescheduled(id, {
          slotStart: moved.start,
          ...(moved.end ? { slotEnd: moved.end } : to.end ? { slotEnd: to.end } : {}),
          providerBookingId: moved.bookingId,
          ...(moved.meetingUrl ? { meetingUrl: moved.meetingUrl } : {}),
        });
        if (!updated) return { ok: false, reason: 'Booking was cancelled while it was being moved.' };
        return { ok: true, booking: updated };
      } catch (error) {
        if (mayBeBooked(error)) return { ok: false, reason: LOOK_FIRST };
        return { ok: false, reason: (error as BookingError).message };
      }
    },
  };
  return service;
}
