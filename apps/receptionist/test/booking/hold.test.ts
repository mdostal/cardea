// D4.16 — Given the default mode (`hold`), When a caller picks a time, Then it is a request the
// operator sees on the CLI, API, MCP and UI, approving it books it once, and refusing it books nothing.
import { afterEach, describe, expect, it } from 'vitest';
import { createBookingService, createBookingSession } from '../../src/booking/index.js';
import { BOOKING_OPERATIONS } from '../../src/operations/ops/booking.js';
import { bookingOf } from '../../src/settings/schema.js';
import { bookingDb } from '../support/booking-store.js';
import { calcomBookingAdapter, fakeCalcomBooking } from '../support/fake-calcom-booking.js';

// The times here are fixed in December 2026; the service expires a request against this clock (PANT-3416).
const BEFORE_THE_TIMES = { time_zone: 'UTC', meet_link: true, now: () => Date.parse('2026-12-14T10:00:00.000Z') };

describe('D4.16 hold mode (default) and operator approve/refuse/cancel', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) await closers.pop()!();
  });

  it('defaults to hold mode, creates a request, approves once, refuses without booking, and cancels Cardea bookings', async () => {
    // Default mode is `hold`.
    const defaults = bookingOf({});
    expect(defaults.mode).toBe('hold');

    // Operations are exposed on CLI, API and MCP.
    for (const op of BOOKING_OPERATIONS) {
      expect(op.surfaces.cli).toBe(true);
      expect(op.surfaces.api).toBe(true);
      expect(op.surfaces.mcp).toBe(true);
    }

    const server = await fakeCalcomBooking(['2026-12-15T10:00:00.000Z', '2026-12-15T11:00:00.000Z']);
    closers.push(() => server.close());
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());
    const adapter = calcomBookingAdapter(server);
    const service = createBookingService(store, adapter, BEFORE_THE_TIMES);

    // Caller 1 picks slot-1 in hold mode -> creates request, books nothing yet.
    const session1 = createBookingSession({
      adapter,
      store,
      settings: { ...defaults, event_type: '101' },
      contact: { contactId: '+13035550123', assurance: 'carrier_attested' },
      now: () => Date.parse('2026-12-14T10:00:00.000Z'),
      confirmedEmail: 'alex@example.com',
    });
    const offers1 = await session1.refreshOffers(AbortSignal.timeout(5_000));
    const res1 = await session1.onSelect(offers1[0]!.optionId, {
      turns: 1,
      history: [],
      facts: { name: 'Alex Example' },
      counters: {
        inputTokens: 0,
        outputTokens: 0,
        costUnits: 0,
        outputChars: 0,
        repeatedReplies: 0,
        dtmf: 0,
        modelFailures: 0,
        forwardsDowngraded: 0,
      },
      ended: false,
    });
    expect(res1.say).toContain('I have requested');
    expect(server.state.bookings.size).toBe(0);

    const listed = await service.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]!.state).toBe('requested');

    // Approving books it once; a second approve does not book again.
    const approved = await service.approve(listed[0]!.id);
    expect(approved.ok).toBe(true);
    expect(server.state.bookings.size).toBe(1);

    const secondApprove = await service.approve(listed[0]!.id);
    expect(secondApprove.ok).toBe(false);
    expect(server.state.bookings.size).toBe(1);

    // Cancelling a Cardea-made booking cancels it on the provider.
    const cancelled = await service.cancel(listed[0]!.id);
    expect(cancelled.ok).toBe(true);
    expect(cancelled.ok && cancelled.booking.state).toBe('cancelled');

    // Caller 2 picks slot-2 in hold mode -> refusing it books nothing.
    const session2 = createBookingSession({
      adapter,
      store,
      settings: { ...defaults, event_type: '101' },
      contact: { contactId: '+13035550156', assurance: 'carrier_attested' },
      now: () => Date.parse('2026-12-14T10:05:00.000Z'),
      confirmedEmail: 'sam@example.com',
    });
    const offers2 = await session2.refreshOffers(AbortSignal.timeout(5_000));
    await session2.onSelect(offers2[0]!.optionId, {
      turns: 1,
      history: [],
      facts: { name: 'Sam Example' },
      counters: {
        inputTokens: 0,
        outputTokens: 0,
        costUnits: 0,
        outputChars: 0,
        repeatedReplies: 0,
        dtmf: 0,
        modelFailures: 0,
        forwardsDowngraded: 0,
      },
      ended: false,
    });
    const all = await service.list();
    const req2 = all.find((r) => r.attendeeName === 'Sam Example')!;
    const refused = await service.refuse(req2.id);
    expect(refused.ok).toBe(true);
    expect(refused.ok && refused.booking.state).toBe('refused');
    expect(server.state.bookings.size).toBe(1); // Still only the first booking ever created.
  });

  it('books only once under two concurrent approvals and returns a plain refusal on slot_taken', async () => {
    const server = await fakeCalcomBooking(['2026-12-15T10:00:00.000Z', '2026-12-15T11:00:00.000Z']);
    closers.push(() => server.close());
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());
    const adapter = calcomBookingAdapter(server);
    const service = createBookingService(store, adapter, BEFORE_THE_TIMES);

    const req1 = await store.create({
      contactId: 'ct_test_001',
      eventTypeId: '101',
      slotStart: '2026-12-15T10:00:00.000Z',
      state: 'requested',
      attendeeName: 'Alex Example',
      attendeeEmail: 'alex@example.com',
      attendeeTimeZone: 'UTC',
    });

    const [a, b] = await Promise.all([service.approve(req1.id), service.approve(req1.id)]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(server.state.bookings.size).toBe(1);

    // slot_taken on approval returns a plain refusal, not a thrown error.
    const req2 = await store.create({
      contactId: 'ct_test_002',
      eventTypeId: '101',
      slotStart: '2026-12-15T11:00:00.000Z',
      state: 'requested',
      attendeeName: 'Sam Example',
      attendeeEmail: 'sam@example.com',
      attendeeTimeZone: 'UTC',
    });
    server.takeSlot('2026-12-15T11:00:00.000Z');
    const taken = await service.approve(req2.id);
    expect(taken.ok).toBe(false);
    if (!taken.ok) expect(taken.reason).toContain('no longer available');
  });
});
