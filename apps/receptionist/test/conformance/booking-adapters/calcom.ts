// Conformance subject for `booking.calcom` (D4.13).
import { BOOKING_CALCOM_ID } from '../../../src/adapters/booking/calcom/index.js';
import { calcomBookingAdapter, fakeCalcomBooking } from '../../support/fake-calcom-booking.js';
import type { BookingAdapterSubjectFile } from '../booking.suite.js';

export const subject: BookingAdapterSubjectFile = {
  id: BOOKING_CALCOM_ID,
  async create() {
    const server = await fakeCalcomBooking([
      '2026-12-15T10:00:00.000Z',
      '2026-12-15T11:00:00.000Z',
      '2026-12-15T14:00:00.000Z',
    ]);
    return {
      adapter: calcomBookingAdapter(server),
      fixture: {
        eventTypeId: '101',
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
