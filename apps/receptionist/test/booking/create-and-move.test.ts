// PANT-2718 — the operator's own meetings (`booking.create`) and moving a booking (`booking.reschedule`):
// held for approval by default, booked at once only when `booking.create_mode` is `book` and never from
// MCP; Cal.com books with guests, mints links and moves a booking with its reschedule endpoint;
// Calendly invites guests and, having no reschedule, cancels and returns a one-use link instead.
import { afterEach, describe, expect, it } from 'vitest';
import { CALCOM_RESCHEDULE_VERSION } from '../../src/adapters/booking/calcom/settings.js';
import { createBookingService, type NewMeeting, RESCHEDULE_BY_LINK } from '../../src/booking/index.js';
import { createOperationContext } from '../../src/operations/context.js';
import { bookingCreateOperation } from '../../src/operations/ops/booking.js';
import type { BookingServices, OperationServices } from '../../src/operations/types.js';
import { protectedBlockOf } from '../../src/settings/protected.js';
import { bookingOf } from '../../src/settings/schema.js';
import { bookingDb } from '../support/booking-store.js';
import { calcomBookingAdapter, fakeCalcomBooking } from '../support/fake-calcom-booking.js';
import { calendlyBookingAdapter, fakeCalendlyBooking } from '../support/fake-calendly-booking.js';

// The times here are fixed in December 2026; the service expires a request against this clock (PANT-3416).
const BEFORE_THE_TIMES = { time_zone: 'UTC', meet_link: true, now: () => Date.parse('2026-12-14T10:00:00.000Z') };

const MEETING: NewMeeting = {
  title: 'Planning',
  start: '2026-12-15T10:00:00.000Z',
  eventTypeId: '101',
  attendees: [
    { name: 'Alex Example', email: 'alex@example.com' },
    { name: 'Sam Example', email: 'sam@example.com' },
  ],
  note: 'The launch plan',
};

describe('PANT-2718 booking.create and booking.reschedule', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (closers.length > 0) await closers.pop()!();
  });

  it('holds by default and the create mode can only be changed at the terminal', () => {
    expect(bookingOf({}).create_mode).toBe('hold');
    expect(bookingOf({}).meet_link).toBe(true);
    expect(protectedBlockOf('booking.create_mode')).toBe('booking_settings');
    expect(protectedBlockOf('booking.meet_link')).toBeUndefined();
  });

  it('Cal.com: a held meeting books nothing until approved, then books once with the guests', async () => {
    const server = await fakeCalcomBooking();
    closers.push(() => server.close());
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());
    const service = createBookingService(store, calcomBookingAdapter(server), BEFORE_THE_TIMES);

    const held = await service.create(MEETING);
    expect(held.ok).toBe(true);
    if (!held.ok) return;
    expect(held.booking).toMatchObject({
      state: 'requested',
      origin: 'operator',
      title: 'Planning',
      attendeeEmail: 'alex@example.com',
      guests: [{ name: 'Sam Example', email: 'sam@example.com' }],
      meetingLink: null,
    });
    expect(server.state.bookings.size).toBe(0);

    const approved = await service.approve(held.booking.id);
    expect(approved.ok).toBe(true);
    expect(server.state.bookings.size).toBe(1);
    const sent = server.state.requests.find((r) => r.method === 'POST' && r.path === '/v2/bookings');
    expect((sent?.body as { guests?: string[] } | undefined)?.guests).toEqual(['sam@example.com']);
  });

  it('Cal.com: book mode books at once; link and cancel still work', async () => {
    const server = await fakeCalcomBooking();
    closers.push(() => server.close());
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());
    const adapter = calcomBookingAdapter(server);
    const service = createBookingService(store, adapter, BEFORE_THE_TIMES);

    const booked = await service.create(MEETING, { mode: 'book' });
    expect(booked.ok && booked.booking.state).toBe('booked');
    expect(server.state.bookings.size).toBe(1);

    const link = await adapter.link({ eventType: '101' }, AbortSignal.timeout(5_000));
    expect(link.oneUse).toBe(true);

    if (!booked.ok) return;
    const cancelled = await service.cancel(booked.booking.id);
    expect(cancelled.ok && cancelled.booking.state).toBe('cancelled');
  });

  it('Cal.com: reschedule moves the booking with the reschedule endpoint and keeps the new uid', async () => {
    const server = await fakeCalcomBooking();
    closers.push(() => server.close());
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());
    const service = createBookingService(store, calcomBookingAdapter(server), BEFORE_THE_TIMES);

    const booked = await service.create(MEETING, { mode: 'book' });
    if (!booked.ok) throw new Error(booked.reason);
    const oldUid = booked.booking.providerBookingId!;

    const moved = await service.reschedule(booked.booking.id, { start: '2026-12-15T14:00:00.000Z' });
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.link).toBeUndefined();
    expect(moved.booking.state).toBe('booked');
    expect(moved.booking.slotStart).toBe('2026-12-15T14:00:00.000Z');
    expect(moved.booking.providerBookingId).not.toBe(oldUid);
    expect(moved.booking.meetingUrl).toBe('https://meet.example.com/room-1');
    const call = server.state.requests.find((r) => r.path === `/v2/bookings/${oldUid}/reschedule`);
    expect(call?.version).toBe(CALCOM_RESCHEDULE_VERSION);
    expect((call?.body as { start: string } | undefined)?.start).toBe('2026-12-15T14:00:00.000Z');

    // A time somebody else has is refused and the booking stays where it was.
    server.takeSlot('2026-12-16T09:00:00.000Z');
    const taken = await service.reschedule(booked.booking.id, { start: '2026-12-16T09:00:00.000Z' });
    expect(taken.ok).toBe(false);
    expect((await store.get(booked.booking.id))?.slotStart).toBe('2026-12-15T14:00:00.000Z');
  });

  it('Calendly: invites the guests; reschedule cancels and returns a one-use link, said plainly', async () => {
    const server = await fakeCalendlyBooking();
    closers.push(() => server.close());
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());
    const adapter = calendlyBookingAdapter(server, { now: () => Date.parse('2026-12-14T08:00:00.000Z') });
    const service = createBookingService(store, adapter, BEFORE_THE_TIMES);
    const eventTypeId = `${server.url}/event_types/et_intro_30m`;

    const booked = await service.create({ ...MEETING, eventTypeId }, { mode: 'book' });
    if (!booked.ok) throw new Error(booked.reason);
    const invitee = server.state.requests.find((r) => r.method === 'POST' && r.path === '/invitees');
    expect((invitee?.body as { event_guests?: string[] } | undefined)?.event_guests).toEqual(['sam@example.com']);

    const moved = await service.reschedule(booked.booking.id, { start: '2026-12-15T14:00:00.000Z' });
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.booking.state).toBe('cancelled');
    expect(moved.link?.oneUse).toBe(true);
    expect(moved.notice).toBe(RESCHEDULE_BY_LINK);
    expect(server.state.requests.some((r) => r.path.endsWith('/cancellation'))).toBe(true);
    expect(server.state.requests.some((r) => r.path === '/scheduling_links')).toBe(true);
  });

  it('refuses a meeting with no event type, and moving a request that is not booked', async () => {
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());
    const service = createBookingService(store, undefined);
    const { eventTypeId: _drop, ...withoutType } = MEETING;
    expect(await service.create(withoutType)).toMatchObject({ ok: false });
    const held = await service.create(MEETING);
    if (!held.ok) throw new Error(held.reason);
    expect(await service.reschedule(held.booking.id, { start: '2026-12-15T14:00:00.000Z' })).toMatchObject({
      ok: false,
    });
  });

  it('over MCP booking.create asks for a held request whatever the create mode; the CLI does not', async () => {
    const asked: Array<{ holdOnly?: boolean } | undefined> = [];
    const booking = {
      async create(_home: unknown, _slug: string, meeting: NewMeeting, opts?: { holdOnly?: boolean }) {
        asked.push(opts);
        const { db, store } = await bookingDb();
        closers.push(async () => db.close());
        return createBookingService(store, undefined).create(meeting);
      },
    } as unknown as BookingServices;
    const services = { booking } as unknown as OperationServices;
    const input = bookingCreateOperation.input.parse({
      slug: 'studio',
      title: 'Planning',
      start: '2026-12-15T10:00:00Z',
      event_type: '101',
      attendees: [{ name: 'Alex Example', email: 'alex@example.com' }],
    });
    const home = '/nonexistent-home' as never;
    for (const via of ['mcp', 'cli'] as const) {
      const out = await bookingCreateOperation.handler(createOperationContext({ home, via, services }), input);
      expect(out.booking.state).toBe('requested');
      expect(out.booking.invites_go_out).toBe(true);
    }
    expect(asked).toEqual([{ holdOnly: true }, { holdOnly: false }]);
  });
});
