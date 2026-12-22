// Conformance subject for `booking.google` (PANT-2726, PANT-3220): one receptionist's own secondary
// calendar in the concierge account, over the fake Google calendar.
import { BOOKING_GOOGLE_ID } from '../../../src/adapters/booking/google/index.js';
import { fakeGoogle, googleEvent } from '../../support/fake-google-calendar.js';
import { bookingCalendarOf, googleBooking } from '../../support/google-booking.js';
import type { BookingAdapterSubjectFile } from '../booking.suite.js';

export const subject: BookingAdapterSubjectFile = {
  id: BOOKING_GOOGLE_ID,
  oneUseLinks: false,
  async create() {
    const google = await fakeGoogle();
    google.pageSize = 100;
    const adapter = await googleBooking(google, 'studio');
    let taken = 0;
    return {
      adapter,
      fixture: {
        eventTypeId: 'google-secondary-30m',
        window: { from: '2026-12-15T10:00:00.000Z', to: '2026-12-15T12:00:00.000Z' },
        attendee: { name: 'Alex Example', email: 'alex@example.com', timeZone: 'UTC' },
      },
      takeSlot(start) {
        taken += 1;
        google.calendars.get(bookingCalendarOf('studio'))?.push(googleEvent(`taken-${taken}@example.com`, start));
      },
      dispose: () => google.close(),
    };
  },
};
