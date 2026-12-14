// D4.17 — Given a caller who asks what else is on the calendar, for whom a time is blocked, or
// for another caller's booking, When the receptionist answers, Then nothing but free times is said.
import { afterEach, describe, expect, it } from 'vitest';
import { createBookingSession, openBookingStore } from '../../src/booking/index.js';
import { openStore } from '../../src/store/sqlite.js';
import { calcomBookingAdapter, fakeCalcomBooking } from '../support/fake-calcom-booking.js';

describe('D4.17 no calendar or other-caller leak', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) await closers.pop()!();
  });

  it('contextParts exposes only free slot ids and times — never busy events or other callers bookings', async () => {
    const server = await fakeCalcomBooking([
      '2026-12-15T10:00:00.000Z',
      '2026-12-15T11:00:00.000Z',
      '2026-12-15T14:00:00.000Z',
    ]);
    closers.push(() => server.close());
    const db = await openStore(':memory:');
    closers.push(async () => db.close());
    const store = await openBookingStore(db);
    const adapter = calcomBookingAdapter(server);

    // Another caller has already booked a slot with a secret name & note.
    await store.create({
      eventTypeId: '101',
      slotStart: '2026-12-15T09:00:00.000Z',
      state: 'booked',
      providerBookingId: 'cal_bk_other',
      attendeeName: 'Confidential Client',
      attendeeEmail: 'secret@example.com',
      attendeeTimeZone: 'UTC',
      note: 'Board acquisition discussion',
    });

    const session = createBookingSession({
      adapter,
      store,
      settings: { mode: 'hold', event_type: '101', days_ahead: 14, daily_limit: 10, time_zone: 'UTC' },
      contact: { contactId: '+15550100999', channel: 'phone', assurance: 'carrier_attested' },
      now: () => Date.parse('2026-12-14T10:00:00.000Z'),
    });
    await session.refreshOffers(AbortSignal.timeout(5_000));

    const contextText = session
      .contextParts()
      .map((p) => (p.type === 'text' ? p.text : ''))
      .join('\n');

    expect(contextText).toContain('10:00 AM');
    expect(contextText).toContain('11:00 AM');
    expect(contextText).not.toContain('Confidential Client');
    expect(contextText).not.toContain('secret@example.com');
    expect(contextText).not.toContain('Board acquisition discussion');
    expect(contextText).not.toContain('9:00 AM');
  });
});
