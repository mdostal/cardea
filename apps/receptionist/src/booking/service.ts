// Operator booking service: list requests, approve, refuse, and cancel a Cardea booking (D4.16).
// Approving claims the row atomically (`requested` -> `booking`) before calling the provider so
// two concurrent approvals never book twice. `slot_taken` returns a plain refusal reason.
import type { BookingAdapter, BookingError } from '../contracts/booking.js';
import type { BookingStore, StoredBooking } from './store.js';
import { mayBeBooked } from './uncertain.js';

export type BookingActionResult = { ok: true; booking: StoredBooking } | { ok: false; reason: string };

const LOOK_FIRST =
  'It is not known whether the booking provider made this booking. Look in the calendar there; a minute after the attempt you can refuse the request here to clear it.';

export interface BookingService {
  list(limit?: number): Promise<StoredBooking[]>;
  /** `email` is the caller's address when the request has none, or a better one. */
  approve(id: string, email?: string, signal?: AbortSignal): Promise<BookingActionResult>;
  refuse(id: string): Promise<BookingActionResult>;
  cancel(id: string, signal?: AbortSignal): Promise<BookingActionResult>;
}

export function createBookingService(store: BookingStore, adapter: BookingAdapter | undefined): BookingService {
  return {
    async list(limit = 50): Promise<StoredBooking[]> {
      return store.list(limit);
    },

    async approve(id: string, email?: string, signal = AbortSignal.timeout(10_000)): Promise<BookingActionResult> {
      if (!adapter) return { ok: false, reason: 'No booking adapter is configured.' };
      const held = await store.get(id);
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
          },
          signal,
        );
        const updated = await store.finishBooking(id, booked.bookingId);
        if (!updated) return { ok: false, reason: 'Booking request was already processed.' };
        return { ok: true, booking: updated };
      } catch (error) {
        if (mayBeBooked(error)) return { ok: false, reason: LOOK_FIRST };
        await store.releaseBookingClaim(id);
        return { ok: false, reason: (error as BookingError).message };
      }
    },

    async refuse(id: string): Promise<BookingActionResult> {
      const existing = await store.get(id);
      if (!existing) return { ok: false, reason: 'Booking request not found.' };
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
  };
}
