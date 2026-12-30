// D4.20: Given a caller with no confirmed email address, when they pick a time, it is a request
// with that time and nothing is sent to the provider. Also verifies the free-plan 5/day cap.
import type { ContactRef, ConversationState } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createBookingSession } from '../../../src/booking/session.js';
import { BookingError } from '../../../src/contracts/booking.js';
import { bookingDb } from '../../support/booking-store.js';
import { calendlyBookingAdapter, fakeCalendlyBooking } from '../../support/fake-calendly-booking.js';
import { bookIt } from '../../support/permits.js';

const CONTACT: ContactRef = {
  contactId: 'ct_example_0001',
  assurance: 'carrier_attested',
};

function makeState(facts: Record<string, string> = {}): ConversationState {
  return {
    turns: 2,
    facts,
    ended: false,
    counters: {
      dtmf: 0,
      outputChars: 0,
      inputTokens: 0,
      outputTokens: 0,
      costUnits: 0,
      repeatedReplies: 0,
      modelFailures: 0,
      forwardsDowngraded: 0,
    },
    history: [],
  };
}

describe('booking.calendly email confirmation and daily limit (D4.20)', () => {
  it('holds as a request with the wished time and sends nothing to Calendly when the caller has no confirmed email', async () => {
    const { db, store: bookingStore } = await bookingDb();
    const server = await fakeCalendlyBooking(['2026-12-15T10:00:00.000Z', '2026-12-15T11:00:00.000Z']);
    const nowMs = new Date('2026-12-15T08:00:00.000Z').getTime();

    try {
      const adapter = calendlyBookingAdapter(server, { now: () => nowMs });
      const eventTypeId = `${server.url}/event_types/et_intro_30m`;
      const session = createBookingSession({
        adapter,
        store: bookingStore,
        settings: {
          mode: 'book',
          event_type: eventTypeId,
          days_ahead: 7,
          daily_limit: 10,
          notice_hours: 0,
          time_zone: 'UTC',
        },
        contact: CONTACT,
        now: () => nowMs,
      });

      const offers = await session.refreshOffers(AbortSignal.timeout(5_000));
      expect(offers.length).toBeGreaterThan(0);
      const chosen = offers[0]!;

      // First select asks for an email address.
      const ask = await session.onSelect(chosen.optionId, makeState({ name: 'Alex Example' }));
      expect(ask.end).toBe(false);
      expect(ask.say.toLowerCase()).toContain('email');

      // Caller says they have no email address.
      session.heard('I do not have an email address');
      const result = await session.onSelect(chosen.optionId, makeState({ name: 'Alex Example' }));
      expect(result.end).toBe(true);
      expect(result.say.toLowerCase()).toContain('request');

      // Nothing was posted to Calendly's /invitees endpoint.
      const inviteePosts = server.state.requests.filter((r) => r.method === 'POST' && r.path === '/invitees');
      expect(inviteePosts).toHaveLength(0);

      // The request is saved locally with the caller's wished time.
      const saved = await bookingStore.list(10);
      expect(saved).toHaveLength(1);
      expect(saved[0]!.state).toBe('requested');
      expect(saved[0]!.slotStart).toBe(chosen.slot.start);
      expect(saved[0]!.attendeeEmail).toBeNull();
    } finally {
      await server.close();
      db.close();
    }
  });

  it('refuses direct adapter.book calls without an email address and sends nothing to Calendly', async () => {
    const server = await fakeCalendlyBooking(['2026-12-15T10:00:00.000Z']);
    try {
      const adapter = calendlyBookingAdapter(server, {
        now: () => new Date('2026-12-15T08:00:00.000Z').getTime(),
      });
      let caught: unknown;
      try {
        await bookIt(
          adapter,
          {
            slot: {
              eventTypeId: `${server.url}/event_types/et_intro_30m`,
              start: '2026-12-15T10:00:00.000Z',
            },
            attendee: { name: 'Alex Example', timeZone: 'UTC' },
          },
          AbortSignal.timeout(5_000),
        );
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(BookingError);
      expect((caught as BookingError).reason).toBe('invalid_request');
      expect(server.state.requests).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it('turns the sixth booking of the day into a held request on the free plan', async () => {
    const { db, store: bookingStore } = await bookingDb();
    const slots = [
      '2026-12-15T09:00:00.000Z',
      '2026-12-15T10:00:00.000Z',
      '2026-12-15T11:00:00.000Z',
      '2026-12-15T12:00:00.000Z',
      '2026-12-15T13:00:00.000Z',
      '2026-12-15T14:00:00.000Z',
    ];
    const server = await fakeCalendlyBooking(slots);
    const nowMs = new Date('2026-12-15T08:00:00.000Z').getTime();

    try {
      const adapter = calendlyBookingAdapter(server, { plan: 'free', now: () => nowMs });
      const eventTypeId = `${server.url}/event_types/et_intro_30m`;

      // Seed 5 bookings already completed today.
      for (let i = 0; i < 5; i += 1) {
        const rec = await bookingStore.create({
          contactId: CONTACT.contactId,
          eventTypeId,
          slotStart: slots[i]!,
          attendeeName: 'Alex Example',
          attendeeEmail: 'alex@example.com',
          attendeeTimeZone: 'UTC',
          state: 'booking',
          now: new Date(nowMs).toISOString(),
        });
        await bookingStore.finishBooking(rec.id, `evt_seed_${i}`);
      }

      const session = createBookingSession({
        adapter,
        store: bookingStore,
        settings: {
          mode: 'book',
          event_type: eventTypeId,
          days_ahead: 7,
          daily_limit: 10, // Higher than free plan's 5/day cap; adapter.dailyLimit enforces 5.
          time_zone: 'UTC',
        },
        contact: CONTACT,
        confirmedEmail: 'alex@example.com',
        now: () => nowMs,
      });

      const offers = await session.refreshOffers(AbortSignal.timeout(5_000));
      const result = await session.onSelect(offers[0]!.optionId, makeState({ name: 'Alex Example' }));
      expect(result.end).toBe(true);
      expect(result.say.toLowerCase()).toContain('request');

      const inviteePosts = server.state.requests.filter((r) => r.method === 'POST' && r.path === '/invitees');
      expect(inviteePosts).toHaveLength(0);
    } finally {
      await server.close();
      db.close();
    }
  });
});
