// Operator booking service: list requests, approve, refuse, and cancel a Cardea booking (D4.16).
import type { BookingAdapter } from '../contracts/booking.js';
import type { BookingStore, StoredBooking } from './store.js';

export type BookingActionResult =
  | { ok: true; booking: StoredBooking }
  | { ok: false; reason: string };

export interface BookingService {
  list(limit?: number): Promise<StoredBooking[]>;
  approve(id: string, signal?: AbortSignal): Promise<BookingActionResult>;
  refuse(id: string): Promise<BookingActionResult>;
  cancel(id: string, signal?: AbortSignal): Promise<BookingActionResult>;
}

export function createBookingService(store: BookingStore, adapter: BookingAdapter | undefined): BookingService {
  return {
    async list(limit = 50): Promise<StoredBooking[]> {
      return store.list(limit);
    },

    async approve(id: string, signal = AbortSignal.timeout(10_000)): Promise<BookingActionResult> {
      const existing = await store.get(id);
      if (!existing) return { ok: false, reason: 'Booking request not found.' };
      if (existing.state === 'booked') return { ok: false, reason: 'Booking request is already booked.' };
      if (existing.state !== 'requested') {
        return { ok: false, reason: `Cannot approve a booking in state ${existing.state}.` };
      }
      if (!adapter) return { ok: false, reason: 'No booking adapter is configured.' };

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

      const updated = await store.markBooked(id, booked.bookingId);
      if (!updated) return { ok: false, reason: 'Booking request was already processed.' };
      return { ok: true, booking: updated };
    },

    async refuse(id: string): Promise<BookingActionResult> {
      const existing = await store.get(id);
      if (!existing) return { ok: false, reason: 'Booking request not found.' };
      if (existing.state !== 'requested') {
        return { ok: false, reason: `Cannot refuse a booking in state ${existing.state}.` };
      }
      const updated = await store.markRefused(id);
      if (!updated) return { ok: false, reason: 'Booking request was already processed.' };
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
