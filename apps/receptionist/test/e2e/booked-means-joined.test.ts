// PANT-3220 (S14-03): booked means joined, end to end with no network. On 20 Dec a receptionist booked a
// Google Meet and never joined it: the booking went to its own secondary calendar, the sync read only
// `primary`, and with no invite address nothing was an invitation. Here the same install, as it was then
// (calendar.google on primary, booking.google on a secondary calendar, select attendee and no address),
// runs the booking operation and one sync tick, and the scheduler has the meeting queued to join.
//
// Google is the fake calendar (test/support/fake-google-calendar.ts); the service, its operations and
// its loop are the real ones. Example domains only.
import { secretKey } from '@cardea/conversation';
import { afterEach, expect, it } from 'vitest';
import { bookingGoogleDescriptor } from '../../src/adapters/booking/google/index.js';
import { CALENDAR_GOOGLE_ID } from '../../src/adapters/calendar/google/index.js';
import { createLocalSecretBackend } from '../../src/adapters/secrets-local.js';
import { SYNC_MIN_INTERVAL_MS } from '../../src/meetings/sync.js';
import { type CalendarHome, calendarHome } from '../meetings/service-rig.js';
import { slug as toSlug } from '../store/fixtures.js';
import { CLIENT_ID, type FakeGoogle, fakeGoogle } from '../support/fake-google-calendar.js';
import { SLUG } from '../support/fake-providers.js';
import { bookingCalendarOf, CONCIERGE } from '../support/google-booking.js';

let h: CalendarHome | undefined;
let google: FakeGoogle | undefined;
afterEach(async () => {
  await h?.close();
  await google?.close();
  h = undefined;
  google = undefined;
});

it('a meeting the receptionist booked is queued to join after one sync tick', { timeout: 120_000 }, async () => {
  google = await fakeGoogle();
  google.account = CONCIERGE;
  google.pageSize = 100;
  const bookingCalendar = bookingCalendarOf(SLUG);
  google.calendars.set(bookingCalendar, []);

  h = await calendarHome({
    calendarFetch: google.fetchImpl,
    booking: bookingGoogleDescriptor({ fetchImpl: google.fetchImpl }),
    bookingSettings: { clientId: CLIENT_ID, calendar: bookingCalendar, account: CONCIERGE },
  });
  // The client and the permissions, as the two wizards leave them in the secret store.
  const secrets = createLocalSecretBackend({ home: h.home, env: {} });
  for (const adapter of ['booking.google', CALENDAR_GOOGLE_ID]) {
    await secrets.write(secretKey(SLUG, adapter, 'CLIENT_SECRET'), google.clientSecret);
    await secrets.write(secretKey(SLUG, adapter, 'REFRESH_TOKEN'), google.refreshToken);
  }
  const chosen = await h.services.setAdapter(
    h.home,
    {
      slug: toSlug(SLUG),
      capability: 'calendar',
      adapter: CALENDAR_GOOGLE_ID,
      settings: { clientId: CLIENT_ID, calendar: 'primary' },
    },
    { actor: 'operator', via: 'cli', confirmedVia: 'prompt' },
  );
  expect(chosen.ok).toBe(true);
  // As on 20 Dec: only events that invite an address are invitations, and no address is set.
  await h.set('meetings.invite_address', 'none');
  await h.set('booking.create_mode', 'book');

  const service = await h.open();
  const start = new Date(h.in(60)).toISOString();
  const booked = await service.call('booking.create', {
    slug: SLUG,
    title: 'Book design',
    start,
    event_type: 'google-secondary-30m',
    attendees: [{ name: 'Riley Sample', email: 'riley@example.com' }],
  });
  expect(booked.status).toBe(200);
  expect(booked.body.data.booking).toMatchObject({ state: 'booked' });

  // What went to Google: the marks, and the receptionist's own plus address, accepted.
  const [written] = google.written;
  expect(written?.calendar).toBe(bookingCalendar);
  expect(written?.body.extendedProperties).toEqual({
    private: { cardea_booking: booked.body.data.booking.id, cardea_receptionist: SLUG },
  });
  expect(written?.body.attendees).toContainEqual({
    email: `concierge+${SLUG}@example.com`,
    responseStatus: 'accepted',
  });

  // One sync tick reads both calendars (the read at start is not reused once the minimum interval is past).
  h.clock.elapse(SYNC_MIN_INTERVAL_MS);
  await h.quiet();
  const synced = await service.call('meetings.sync', { slug: SLUG });
  expect(synced.body.data).toMatchObject({ complete: true });
  const meetings = await h.withStore((store) => store.list(10));
  expect(meetings).toHaveLength(1);
  expect(meetings[0]).toMatchObject({
    eventUid: 'booked1@calendar.example.com',
    state: 'scheduled',
    platform: 'google_meet',
    wayIn: 'link',
    startsAt: start,
  });
  expect(h.published()).toEqual([['scheduled', expect.anything()]]);

  // The scheduler takes it at its time.
  await h.pass(60 * 60_000);
  expect(h.published().map(([state]) => state)).toContain('joining');
});
