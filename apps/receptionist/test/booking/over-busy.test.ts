// S21-03 (PANT-3489) — the operator sees what blocks a time and may book over it. When the receptionist's
// own Google calendar is busy, the operator's `booking.create` names each blocker (all-day, out of office,
// its title under `untrusted`); `over_busy` books over it on the CLI and operator API; over MCP it is only
// a pending approval that shows the blocker. A caller's booking is unchanged: `slot_taken`, no title told.
// Cal.com and Calendly give their own refusal reason and never book over.
import { afterEach, describe, expect, it } from 'vitest';
import {
  CANNOT_BOOK_OVER,
  createBookingService,
  type NewMeeting,
  ONLY_OPERATOR_OVER,
  PROVIDER_REFUSED,
} from '../../src/booking/index.js';
import { BookingBusyError, BookingError } from '../../src/contracts/booking.js';
import { buildUntrustedEnvelope } from '../../src/control/untrusted.js';
import { createOperationContext } from '../../src/operations/context.js';
import { bookingApproveOperation, bookingCreateOperation } from '../../src/operations/ops/booking.js';
import type { BookingServices, OperationServices } from '../../src/operations/types.js';
import { bookingDb } from '../support/booking-store.js';
import { calcomBookingAdapter, fakeCalcomBooking } from '../support/fake-calcom-booking.js';
import { calendlyBookingAdapter, fakeCalendlyBooking } from '../support/fake-calendly-booking.js';
import { fakeGoogle } from '../support/fake-google-booking.js';
import { bookIt } from '../support/permits.js';

const SETTINGS = { time_zone: 'UTC', meet_link: true, now: () => Date.parse('2026-12-14T10:00:00.000Z') };
const START = '2026-12-15T10:00:00.000Z';
const TITLE = 'Example trip to the coast';

/** The whole of December 15 is busy: an all-day out-of-office event on the receptionist's calendar. */
const BUSY = [{ start: '2026-12-15T00:00:00.000Z', end: '2026-12-16T00:00:00.000Z' }];
const OUT_OF_OFFICE = {
  id: 'ooo-1',
  status: 'confirmed',
  summary: TITLE,
  eventType: 'outOfOffice',
  start: { date: '2026-12-15' },
  end: { date: '2026-12-16' },
};

const MEETING: NewMeeting = {
  title: 'Planning',
  start: START,
  eventTypeId: 'google-secondary-30m',
  attendees: [{ name: 'Alex Example', email: 'alex@example.com' }],
};

const INPUT = {
  slug: 'studio',
  title: 'Planning',
  start: START,
  event_type: 'google-secondary-30m',
  attendees: [{ name: 'Alex Example', email: 'alex@example.com' }],
};

const home = '/nonexistent-home' as never;

describe('S21-03 booking over a busy time', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) await close();
  });

  /** One receptionist in `booking.create_mode` book, on a fake Google calendar with the out-of-office day. */
  async function setup() {
    const google = fakeGoogle(BUSY, [OUT_OF_OFFICE]);
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());
    const service = createBookingService(store, google.adapter, SETTINGS);
    // As `core/booking.ts` wires it: MCP only holds, the operator's approve explains or books over.
    const booking = {
      create: (_h: unknown, _s: string, meeting: NewMeeting, opts?: { holdOnly?: boolean; overBusy?: boolean }) =>
        service.create(meeting, {
          mode: opts?.holdOnly ? 'hold' : 'book',
          ...(opts?.overBusy ? { overBusy: true } : {}),
        }),
      approve: (_h: unknown, _s: string, id: string, email?: string, busy?: { overBusy?: boolean }) =>
        service.approve(id, email, undefined, busy ?? {}),
    } as unknown as BookingServices;
    const services = { booking } as unknown as OperationServices;
    const inserts = () => google.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/events'));
    return { google, store, service, services, inserts };
  }

  it('S21.07: the operator books inside an all-day out-of-office event; the reply names it', async () => {
    const { services, inserts } = await setup();
    const out = await bookingCreateOperation.handler(
      createOperationContext({ home, via: 'cli', services }),
      bookingCreateOperation.input.parse(INPUT),
    );
    expect(inserts()).toHaveLength(0);
    expect(out.booking.state).toBe('requested');
    expect(out.busy).toMatchObject({
      can_book_over: true,
      blockers: [{ start: '2026-12-15', end: '2026-12-16', all_day: true, out_of_office: true, title: TITLE }],
      provider_reason: null,
    });
    expect(out.busy?.notice).toContain('--over-busy');
    // The event title is private calendar text: over the API it comes back only under `untrusted`.
    const envelope = buildUntrustedEnvelope(bookingCreateOperation.output, out);
    expect(JSON.stringify(envelope.data)).not.toContain(TITLE);
    expect(envelope.untrusted['busy.blockers[0].title']).toMatchObject({ text: TITLE, source: 'party' });
  });

  it('shows the conflict in hold mode without bypassing approval', async () => {
    const { service, inserts } = await setup();
    expect(await service.create(MEETING)).toMatchObject({
      ok: true,
      booking: { state: 'requested' },
      busy: { blockers: [{ title: TITLE }] },
    });
    expect(inserts()).toHaveLength(0);
  });

  it('S21.08: with --over-busy (over_busy) the booking is made', async () => {
    const { services, inserts, store } = await setup();
    const out = await bookingCreateOperation.handler(
      createOperationContext({ home, via: 'cli', services }),
      bookingCreateOperation.input.parse({ ...INPUT, over_busy: true }),
    );
    expect(out.booking.state).toBe('booked');
    expect(out.busy).toBeNull();
    expect(inserts()).toHaveLength(1);
    expect(await store.list()).toMatchObject([{ state: 'booked', origin: 'operator' }]);

    // A meeting first held as busy is booked over by approving it with --over-busy, on the API too.
    const again = await setup();
    const held = await bookingCreateOperation.handler(
      createOperationContext({ home, via: 'api', services: again.services }),
      bookingCreateOperation.input.parse(INPUT),
    );
    expect(held.booking.state).toBe('requested');
    const approved = await bookingApproveOperation.handler(
      createOperationContext({ home, via: 'api', services: again.services }),
      bookingApproveOperation.input.parse({ slug: 'studio', id: held.booking.id, over_busy: true }),
    );
    expect(approved.booking.state).toBe('booked');
    expect(again.inserts()).toHaveLength(1);
  });

  it('S21.09: a caller asking for the same time is refused as slot_taken and told no title', async () => {
    const { google, store, service, inserts } = await setup();
    // The caller's booking (session.ts) asks the adapter with no way to explain or book over.
    const refused = await bookIt(
      google.adapter,
      {
        slot: { start: START, eventTypeId: 'google-secondary-30m' },
        attendee: { name: 'Sam Example', email: 'sam@example.com', timeZone: 'UTC' },
        reference: 'caller-1',
      },
      AbortSignal.timeout(5_000),
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(BookingError);
    expect(refused).not.toBeInstanceOf(BookingBusyError);
    expect((refused as BookingError).reason).toBe('slot_taken');
    expect(JSON.stringify(refused)).not.toContain(TITLE);
    expect(String(refused)).not.toContain(TITLE);
    // Nothing read the calendar's events for a caller.
    expect(google.calls.some((c) => c.method === 'GET' && c.url.pathname.endsWith('/events'))).toBe(false);

    // A caller's held request approved the session's way stays a plain refusal, with no blocker.
    const request = await store.create({
      contactId: 'ct_aaaaaaaaaaaaaaaaaaaaaaaa',
      eventTypeId: 'google-secondary-30m',
      slotStart: START,
      state: 'requested',
      attendeeName: 'Sam Example',
      attendeeEmail: 'sam@example.com',
      attendeeTimeZone: 'UTC',
      origin: 'caller',
    });
    const plain = await service.approve(request.id);
    expect(plain).toMatchObject({ ok: false });
    expect(plain).not.toHaveProperty('busy');
    expect(JSON.stringify(plain)).not.toContain(TITLE);
    // And a caller's request is never booked over, even by the operator.
    expect(await service.approve(request.id, undefined, undefined, { overBusy: true })).toEqual({
      ok: false,
      reason: ONLY_OPERATOR_OVER,
    });
    expect(inserts()).toHaveLength(0);
  });

  it('S21.10: MCP with over_busy creates only a pending approval that shows the blocker', async () => {
    const { services, inserts } = await setup();
    const mcp = createOperationContext({ home, via: 'mcp', services });
    const out = await bookingCreateOperation.handler(
      mcp,
      bookingCreateOperation.input.parse({ ...INPUT, over_busy: true }),
    );
    expect(out.booking.state).toBe('requested');
    expect(out.busy).toMatchObject({
      blockers: [{ all_day: true, out_of_office: true, title: TITLE }],
    });
    expect(out.busy?.notice).toContain('only held');
    expect(inserts()).toHaveLength(0);
    // MCP cannot approve its own pending request over the busy time either.
    await expect(
      bookingApproveOperation.handler(
        mcp,
        bookingApproveOperation.input.parse({ slug: 'studio', id: out.booking.id, over_busy: true }),
      ),
    ).rejects.toThrow(/needs the operator/);
    expect(inserts()).toHaveLength(0);
  });

  it("Cal.com: the provider's refusal reason is shown and it is never booked over", async () => {
    const server = await fakeCalcomBooking();
    closers.push(() => server.close());
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());
    const adapter = calcomBookingAdapter(server);
    const service = createBookingService(store, adapter, SETTINGS);
    const held = await service.create({ ...MEETING, eventTypeId: '101' });
    if (!held.ok) throw new Error(held.reason);
    expect(await service.approve(held.booking.id, undefined, undefined, { overBusy: true })).toEqual({
      ok: false,
      reason: CANNOT_BOOK_OVER,
    });
    expect(server.state.bookings.size).toBe(0);

    // A time Cal.com no longer lists: the operator's approve shows Cal.com's own refusal reason, untrusted.
    const taken = await service.create({ ...MEETING, start: '2026-12-15T12:00:00.000Z', eventTypeId: '101' });
    if (!taken.ok) throw new Error(taken.reason);
    const refused = await service.approve(taken.booking.id, undefined, undefined, {});
    expect(refused).toMatchObject({
      ok: false,
      reason: PROVIDER_REFUSED,
      busy: { blockers: [], providerReason: 'No available users found' },
      booking: { id: taken.booking.id, state: 'requested' },
    });
    expect(server.state.bookings.size).toBe(0);
  });

  it('Calendly explains a refusal and rejects an override before saving a request', async () => {
    const server = await fakeCalendlyBooking([]);
    closers.push(() => server.close());
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());
    const service = createBookingService(store, calendlyBookingAdapter(server), SETTINGS);
    const meeting = { ...MEETING, eventTypeId: 'et_intro_30m' };
    expect(await service.create(meeting, { mode: 'book', overBusy: true })).toEqual({
      ok: false,
      reason: CANNOT_BOOK_OVER,
    });
    expect(await store.list()).toHaveLength(0);
    expect(await service.create(meeting, { mode: 'book' })).toMatchObject({
      ok: false,
      reason: PROVIDER_REFUSED,
      busy: { blockers: [], providerReason: 'Selected time is not available' },
      booking: { state: 'requested' },
    });
    expect(server.state.bookings.size).toBe(0);
  });
});
