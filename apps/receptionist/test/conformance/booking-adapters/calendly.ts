// Conformance subject for `booking.calendly` (d4-booking-calendly, D4.19).
import { BOOKING_CALENDLY_ID } from '../../../src/adapters/booking/calendly/index.js';
import { calendlyBookingAdapter, fakeCalendlyBooking } from '../../support/fake-calendly-booking.js';
import type { BookingAdapterSubjectFile } from '../booking.suite.js';

export const subject: BookingAdapterSubjectFile = {
  id: BOOKING_CALENDLY_ID,
  async create() {
    const server = await fakeCalendlyBooking([
      '2026-12-15T10:00:00.000Z',
      '2026-12-15T11:00:00.000Z',
      '2026-12-15T14:00:00.000Z',
    ]);
    return {
      adapter: calendlyBookingAdapter(server, {
        now: () => new Date('2026-12-15T00:00:00.000Z').getTime(),
      }),
      fixture: {
        eventTypeId: `${server.url}/event_types/et_intro_30m`,
        window: {
          from: '2026-12-15T00:00:00.000Z',
          to: '2026-12-16T00:00:00.000Z',
          timeZone: 'UTC',
        },
        attendee: {
          name: 'Alex Example',
          email: 'alex@example.com',
          phone: '+15550100123',
          timeZone: 'UTC',
        },
      },
      takeSlot: (start) => server.takeSlot(start),
      dispose: () => server.close(),
    };
  },
};
