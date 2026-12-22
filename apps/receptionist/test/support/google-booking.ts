// `booking.google` over the fake Google calendar (PANT-3220): one receptionist's adapter as setup leaves
// it, booking on its own secondary calendar in the shared concierge account. Example domains only.
import { Secret } from '@cardea/conversation';
import {
  BOOKING_GOOGLE_CLIENT_SECRET,
  BOOKING_GOOGLE_GRANT_FIELD,
  bookingGoogleDescriptor,
} from '../../src/adapters/booking/google/index.js';
import type { BookingAdapter } from '../../src/contracts/booking.js';
import { heldInMemory } from '../../src/wizard/booking-event.js';
import { CLIENT_ID, type FakeGoogle } from './fake-google-calendar.js';

/** The concierge account the receptionists share (D69). */
export const CONCIERGE = 'concierge@example.com';
/** The secondary calendar Google made for one receptionist. */
export const bookingCalendarOf = (slug: string): string => `cardea-${slug}-0001@group.calendar.example.com`;

/** The adapter of `slug`, its calendar added to the fake; `account` null stores none. */
export async function googleBooking(
  google: FakeGoogle,
  slug: string,
  account: string | null = CONCIERGE,
): Promise<BookingAdapter> {
  const calendar = bookingCalendarOf(slug);
  if (!google.calendars.has(calendar)) google.calendars.set(calendar, []);
  const scope = heldInMemory(
    slug,
    slug,
    new Map([
      [BOOKING_GOOGLE_CLIENT_SECRET, Secret.of(google.clientSecret)],
      [BOOKING_GOOGLE_GRANT_FIELD, Secret.of(google.refreshToken)],
    ]),
  );
  const settings = { clientId: CLIENT_ID, calendar, ...(account === null ? {} : { account }) };
  return (await bookingGoogleDescriptor({ fetchImpl: google.fetchImpl }).create(scope, settings)) as BookingAdapter;
}

/** A request for half an hour at `start`, as the booking service sends it. */
export const halfHour = (start: string, reference: string) => ({
  slot: { eventTypeId: 'google-secondary-30m', start },
  attendee: { name: 'Riley Sample', email: 'riley@example.com', timeZone: 'UTC' },
  title: 'Book design',
  reference,
});
