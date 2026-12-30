// PANT-3220 (S14-03, V2, T4): what `booking.google` writes so that the receptionist joins the meeting it
// booked, and how the meetings sync reads it back, over the fake Google calendar.
//
// - The booking carries the private properties cardea_booking and cardea_receptionist, and invites the
//   receptionist's own plus address (D69) as a guest who accepted: never the bare account, so two
//   receptionists on one account never both select one meeting.
// - `listEvents` reads the booking calendar with the adapter's own access; the mark comes back with it.
// - The sync reads the calendar and the booking calendar together and takes one occurrence once.
import { describe, expect, it } from 'vitest';
import { BOOKING_GOOGLE_ID, BookingGoogleSettingsSchema } from '../../../src/adapters/booking/google/index.js';
import { eventOf } from '../../../src/adapters/calendar/google/events.js';
import { createBookingService } from '../../../src/booking/index.js';
import { selectInvitations } from '../../../src/calendar/select.js';
import { bookedEventsOf, mergeEvents, withBookedEvents } from '../../../src/calendar/with-booked.js';
import { type CalendarListResult, CalendarReadError, type CalendarReader } from '../../../src/contracts/calendar.js';
import { ADAPTER_ANSWERS } from '../../../src/wizard/adapter-answers.js';
import { inviteRig } from '../../meetings/invite-rig.js';
import { NOON } from '../../meetings/store-rig.js';
import { bookingDb } from '../../support/booking-store.js';
import { CLIENT_ID, fakeGoogle, googleEvent } from '../../support/fake-google-calendar.js';
import { bookingCalendarOf, CONCIERGE, googleBooking, halfHour } from '../../support/google-booking.js';
import { bookIt } from '../../support/permits.js';
import { googleReader } from './google-rig.js';

const START = new Date(NOON + 60 * 60_000).toISOString();
const WINDOW = { from: new Date(NOON).toISOString(), to: new Date(NOON + 7 * 24 * 60 * 60_000).toISOString() };
const signal = () => AbortSignal.timeout(5_000);

describe('the booking write (PANT-3220)', () => {
  it('adds both private properties and the plus address of this receptionist, accepted', async () => {
    const google = await fakeGoogle();
    try {
      const adapter = await googleBooking(google, 'studio');
      await bookIt(adapter, halfHour(START, 'bk_0001'), signal());
      const [written] = google.written;
      expect(written?.calendar).toBe(bookingCalendarOf('studio'));
      const body = written?.body as Record<string, any>;
      expect(body.extendedProperties).toEqual({
        private: { cardea_booking: 'bk_0001', cardea_receptionist: 'studio' },
      });
      expect(body.attendees).toEqual([
        { email: 'riley@example.com', displayName: 'Riley Sample' },
        { email: 'concierge+studio@example.com', responseStatus: 'accepted' },
      ]);
      // Never the bare account, which every receptionist on it would select.
      expect(JSON.stringify(body.attendees)).not.toContain(`"${CONCIERGE}"`);
      expect(body.extendedProperties.shared).toBeUndefined();
    } finally {
      await google.close();
    }
  });

  it('without a stored account it invites nobody more, and still marks the event', async () => {
    const google = await fakeGoogle();
    try {
      const adapter = await googleBooking(google, 'studio', null);
      await bookIt(adapter, halfHour(START, 'bk_0002'), signal());
      const body = google.written[0]?.body as Record<string, any>;
      expect(body.attendees).toEqual([{ email: 'riley@example.com', displayName: 'Riley Sample' }]);
      expect(body.extendedProperties.private).toEqual({ cardea_booking: 'bk_0002', cardea_receptionist: 'studio' });
    } finally {
      await google.close();
    }
  });

  it('listEvents reads the booking calendar back, with the mark and the event id', async () => {
    const google = await fakeGoogle();
    try {
      const adapter = await googleBooking(google, 'studio');
      const made = await bookIt(adapter, halfHour(START, 'bk_0003'), signal());
      expect(adapter.eventsSource).toBe(`google:${bookingCalendarOf('studio')}`);
      const read = (await adapter.listEvents?.(WINDOW, signal())) as CalendarListResult;
      expect(read.complete).toBe(true);
      expect(read.events).toHaveLength(1);
      expect(read.events[0]?.booked).toEqual({ receptionist: 'studio', event: made.bookingId, booking: 'bk_0003' });
      expect(read.events[0]?.conference).toEqual([{ kind: 'link', value: 'https://meet.google.com/abc-defg-hij' }]);
    } finally {
      await google.close();
    }
  });

  it('only a whole private mark is a mark', () => {
    const at = '2027-03-02T13:00:00Z';
    const of = (change: Record<string, unknown>) => eventOf(googleEvent('evt-1@example.com', at, change));
    const mark = { cardea_receptionist: 'studio', cardea_booking: 'bk_1' };
    expect(of({ extendedProperties: { private: mark } })).toMatchObject({
      booked: { receptionist: 'studio', event: 'evt-1', booking: 'bk_1' },
    });
    // Shared properties are the organiser's to write; a mark without the receptionist names nobody.
    expect(of({ extendedProperties: { shared: mark } })).not.toHaveProperty('booked');
    expect(of({ extendedProperties: { private: { cardea_booking: 'bk_1' } } })).not.toHaveProperty('booked');
    expect(of({ id: undefined, extendedProperties: { private: mark } })).not.toHaveProperty('booked');
  });
});

describe('the concierge account setting (PANT-3220)', () => {
  it('is stored in lower case, and only as the bare account', () => {
    const own = {
      clientId: CLIENT_ID,
      calendar: bookingCalendarOf('studio'),
      slotMinutes: '',
      account: ' Concierge@Example.com ',
    };
    expect(ADAPTER_ANSWERS[BOOKING_GOOGLE_ID]?.(own)).toMatchObject({ ok: true, settings: { account: CONCIERGE } });
    const parse = (account: string) =>
      BookingGoogleSettingsSchema.safeParse({ clientId: CLIENT_ID, calendar: bookingCalendarOf('studio'), account })
        .success;
    expect(parse(CONCIERGE)).toBe(true);
    // A plus address is one receptionist's; the account is what each receptionist's own is made from.
    expect(parse('concierge+studio@example.com')).toBe(false);
    expect(parse('Concierge@example.com')).toBe(false);
  });
});

describe('two receptionists on one account (T4)', () => {
  it('each selects only the meeting it booked', async () => {
    const google = await fakeGoogle();
    google.account = CONCIERGE;
    try {
      const alpha = await googleBooking(google, 'alpha');
      const beta = await googleBooking(google, 'beta');
      const a = await bookIt(alpha, halfHour(START, 'bk_a'), signal());
      const b = await bookIt(beta, halfHour(new Date(NOON + 120 * 60_000).toISOString(), 'bk_b'), signal());
      // Both invitations reached the shared account's own calendar, each to its own plus address.
      const shared = (await googleReader(google).list(WINDOW, signal())).events;
      expect(shared).toHaveLength(2);
      const own = (slug: string, booked: string) =>
        selectInvitations(shared, {
          select: 'attendee',
          inviteAddress: `concierge+${slug}@example.com`,
          receptionist: slug,
          booked: new Set([booked]),
        }).map(({ uid }) => uid);
      expect(own('alpha', a.bookingId)).toEqual([`${a.bookingId}@calendar.example.com`]);
      expect(own('beta', b.bookingId)).toEqual([`${b.bookingId}@calendar.example.com`]);
      // The bare account would have taken both: that is why it is never the invited address.
      expect(selectInvitations(shared, { select: 'attendee', inviteAddress: CONCIERGE })).toEqual([]);
      // Beta's marked copy is no meeting of alpha's, even read through beta's calendar.
      const betas = (await beta.listEvents?.(WINDOW, signal()))?.events ?? [];
      expect(
        selectInvitations(betas, { select: 'attendee', receptionist: 'alpha', booked: new Set([b.bookingId]) }),
      ).toEqual([]);
    } finally {
      await google.close();
    }
  });
});

describe('the sync over two calendars (PANT-3220)', () => {
  it('reads the calendar and the booking calendar and takes the booked meeting once', async () => {
    const google = await fakeGoogle([
      googleEvent('invited-1@example.com', new Date(NOON + 180 * 60_000).toISOString(), {
        organizer: { email: 'host@example.com' },
        location: 'https://example.zoom.us/j/00000000000?pwd=example',
      }),
      googleEvent('private-2@example.com', new Date(NOON + 240 * 60_000).toISOString(), {
        summary: 'MARKER-PRIVATE-TITLE',
        attendees: [{ email: 'someone@example.com' }],
      }),
    ]);
    google.account = CONCIERGE;
    google.pageSize = 100;
    try {
      const adapter = await googleBooking(google, 'studio');
      const { store: bookings } = await bookingDb();
      const service = createBookingService(bookings, adapter, { time_zone: 'UTC', meet_link: true });
      const made = await service.create(
        {
          title: 'Book design',
          start: START,
          eventTypeId: 'google-secondary-30m',
          attendees: [{ name: 'Riley Sample', email: 'riley@example.com' }],
        },
        { mode: 'book' },
      );
      expect(made).toMatchObject({ ok: true, booking: { state: 'booked' } });
      // The booked event is on the booking calendar, and as an invitation on the account's own one.
      expect(google.items).toHaveLength(3);

      const reader = withBookedEvents(googleReader(google), bookedEventsOf(adapter)) as CalendarReader;
      const rig = await inviteRig({
        reader,
        // The default join setting (D50): every selected invitation is joined, whoever organised it.
        meetings: { invite_address: 'desk@example.com', auto_join: 'anyone' },
        receptionist: 'studio',
        booked: () => bookings.bookedEventIds(),
      });
      const outcome = await rig.read();
      expect(outcome).toMatchObject({ ok: true, complete: true, changed: 2 });
      const stored = await rig.all();
      expect(stored.map(({ eventUid }) => eventUid).sort()).toEqual([
        'booked1@calendar.example.com',
        'invited-1@example.com',
      ]);
      expect(stored.find(({ eventUid }) => eventUid === 'booked1@calendar.example.com')).toMatchObject({
        state: 'scheduled',
        platform: 'google_meet',
        wayIn: 'link',
      });
      expect(JSON.stringify(stored)).not.toContain('MARKER-PRIVATE');
    } finally {
      await google.close();
    }
  });

  it('one calendar named by both adapters is read once', async () => {
    let booked = 0;
    const calendar: CalendarReader = {
      source: 'google:same@group.calendar.example.com',
      list: async () => ({ events: [], complete: true, skipped: 0 }),
    };
    const reader = withBookedEvents(calendar, {
      eventsSource: 'google:same@group.calendar.example.com',
      listEvents: async () => {
        booked += 1;
        return { events: [], complete: true, skipped: 0 };
      },
    });
    expect(reader).toBe(calendar);
    await reader?.list(WINDOW, signal());
    expect(booked).toBe(0);
  });

  it('a booking calendar that cannot be read leaves the read incomplete, so nothing is cancelled', async () => {
    const calendar: CalendarReader = { list: async () => ({ events: [], complete: true, skipped: 0 }) };
    const reader = withBookedEvents(calendar, {
      listEvents: async () => {
        throw new CalendarReadError('unauthorised');
      },
    }) as CalendarReader;
    expect(await reader.list(WINDOW, signal())).toEqual({ events: [], complete: false, skipped: 0 });
    // With no calendar of its own, the booked events are the read, and their failure is its failure.
    const alone = withBookedEvents(undefined, {
      listEvents: async () => {
        throw new CalendarReadError('unauthorised');
      },
    }) as CalendarReader;
    await expect(alone.list(WINDOW, signal())).rejects.toThrow(CalendarReadError);
  });

  it('the marked copy wins over the plain one', () => {
    const base = eventOf(googleEvent('same@calendar.example.com', '2027-03-02T13:00:00Z'));
    if (base === undefined || base === 'skipped') throw new Error('unreadable');
    const marked = { ...base, booked: { receptionist: 'studio', event: 'same' } };
    expect(mergeEvents([base], [marked])).toEqual([marked]);
    expect(mergeEvents([marked], [base])).toEqual([marked]);
  });
});
