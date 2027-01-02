// PANT-3416 — Given a held request nobody answered, When its time passes, Then it is marked expired, says so,
// and can no longer be approved or turned down; nothing is booked.
import { afterEach, describe, expect, it } from 'vitest';
import { createBookingService, createBookingSession } from '../../src/booking/index.js';
import { EXPIRED } from '../../src/booking/service.js';
import { bookingOf } from '../../src/settings/schema.js';
import { bookingDb } from '../support/booking-store.js';
import { calcomBookingAdapter, fakeCalcomBooking } from '../support/fake-calcom-booking.js';

const COUNTERS = {
  inputTokens: 0,
  outputTokens: 0,
  costUnits: 0,
  outputChars: 0,
  repeatedReplies: 0,
  dtmf: 0,
  modelFailures: 0,
  forwardsDowngraded: 0,
};

describe('PANT-3416 an unanswered request whose time passed', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (closers.length > 0) await closers.pop()?.();
  });

  it('is marked expired and cannot be approved or turned down', async () => {
    const server = await fakeCalcomBooking(['2026-12-15T10:00:00.000Z']);
    closers.push(() => server.close());
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());
    const adapter = calcomBookingAdapter(server);
    let clock = Date.parse('2026-12-14T10:00:00.000Z');
    const service = createBookingService(store, adapter, { time_zone: 'UTC', meet_link: true, now: () => clock });

    const session = createBookingSession({
      adapter,
      store,
      settings: { ...bookingOf({}), event_type: '101' },
      contact: { contactId: '+13035550123', assurance: 'carrier_attested' },
      now: () => clock,
      confirmedEmail: 'alex@example.com',
    });
    const offers = await session.refreshOffers(AbortSignal.timeout(5_000));
    const picked = await session.onSelect(offers[0]?.optionId ?? '', {
      turns: 1,
      history: [],
      facts: { name: 'Alex Example' },
      counters: COUNTERS,
      ended: false,
    });
    expect(picked.say).toContain('That is a request, not a booking');

    const before = await service.list();
    expect(before.map((row) => row.state)).toEqual(['requested']);
    const id = before[0]?.id ?? '';

    // The slot's time comes and goes without an answer.
    clock = Date.parse('2026-12-15T10:30:00.000Z');
    const after = await service.list();
    expect(after.map((row) => row.state)).toEqual(['expired']);

    expect(await service.approve(id)).toEqual({ ok: false, reason: EXPIRED });
    expect(await service.refuse(id)).toEqual({ ok: false, reason: EXPIRED });
    expect(EXPIRED).toContain('expired');
    expect(server.state.bookings.size).toBe(0);
  });
});
