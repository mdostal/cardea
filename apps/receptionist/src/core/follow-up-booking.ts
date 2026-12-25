import { BOOKING_GOOGLE_ID } from '../adapters/booking/google/index.js';
import { createBookingService, openBookingStore } from '../booking/index.js';
import { pickSpreadSlots, withinWorkingHours } from '../booking/pick.js';
import { busyAcross } from '../calendar/busy.js';
import { BOOKING_CAPABILITY } from '../capabilities.js';
import type { BookingAdapter } from '../contracts/booking.js';
import type { CalendarReader } from '../contracts/calendar.js';
import type { BookingServices } from '../operations/types.js';
import { refusalOf } from '../policy/slots.js';
import { readCalendarPolicy } from '../policy/store.js';
import { bookingOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { CALENDAR_CAPABILITY } from '../wizard/steps/core.js';
import type { BookingServicesDeps } from './booking.js';
import { withReceptionistFile } from './meetings-access.js';

export function setupBooking(deps: BookingServicesDeps): NonNullable<BookingServices['setupFollowUp']> {
  return async (home, slug, choice) =>
    withReceptionistFile(home, slug, async (db) => {
      const runtime = deps.open(home);
      try {
        const resolved = await runtime.resolver.get(slug, BOOKING_CAPABILITY);
        if (!resolved.ok || resolved.adapterId !== BOOKING_GOOGLE_ID) return null;
        const adapter = resolved.instance as BookingAdapter;
        const eventTypeId = adapter.defaultEventType;
        if (!eventTypeId) return null;
        const settings = bookingOf((await readSettings(db)).document);
        const now = deps.now?.() ?? Date.now();
        const from = new Date(now + Math.max(1, settings.notice_hours) * 3600000).toISOString();
        const to = new Date(now + settings.days_ahead * 86400000).toISOString();
        if (from >= to) return { times: [] };
        const store = await openBookingStore(db);
        const signal = AbortSignal.timeout(10000);
        const policy = readCalendarPolicy(home, slug)?.policy;
        const calendar = await runtime.resolver.get(slug, CALENDAR_CAPABILITY);
        const busy = await busyAcross(
          calendar.ok
            ? [{ reader: calendar.instance as CalendarReader, ...(policy ? { calendars: policy.busy_calendars } : {}) }]
            : [],
          { from, to },
          signal,
        );
        if (!busy.complete) return { times: [] };
        const held = await store.heldTimes(new Date(now).toISOString());
        const slots = await adapter.slots({ from, to, eventTypeId }, signal);
        const eligible = (policy ? slots : withinWorkingHours(slots, settings.time_zone)).filter((slot) => {
          const start = Date.parse(slot.start);
          const end = slot.end ? Date.parse(slot.end) : start + 1;
          if (policy && refusalOf({ policy, busy: busy.intervals, now, noticeHours: settings.notice_hours }, start))
            return false;
          return ![...held, ...busy.intervals].some(
            (span) =>
              Date.parse(span.start) < end && (span.end ? Date.parse(span.end) : Date.parse(span.start) + 1) > start,
          );
        });
        const offered = pickSpreadSlots(eligible, settings.time_zone, 3);
        if (!choice) return { times: offered.map((s) => s.start) };
        const picked = offered.find((s) => s.start === choice.start);
        if (!picked) throw new Error('Time unavailable');
        const service = createBookingService(store, adapter, settings);
        const result = await service.create(
          {
            title: 'Setup follow-up',
            attendees: [{ name: 'Organizer', email: choice.email }],
            start: picked.start,
            ...(picked.end ? { end: picked.end } : {}),
            eventTypeId,
            meetingLink: true,
          },
          { mode: 'book' },
        );
        if (!result.ok) throw new Error('Check booking status');
        const url = result.booking.meetingUrl;
        return {
          times: [],
          booking: result.booking.id,
          ...(url && /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(url) ? { link: url } : {}),
        };
      } finally {
        await runtime.close();
      }
    });
}
