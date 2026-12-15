// D4.20 — Given a free time in two minutes and others over the next days, When times are offered,
// Then none is earlier than the notice and they are on different days.
// D4.21 — Given a caller who asks for a day outside the three, When it has free times, Then those
// are offered (through `createConversationHost`).
import { defaultLimits, type LlmAdapter, type LlmRequest, type ReplyEvent, type Turn } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { createBookingSession } from '../../src/booking/index.js';
import { createConversationHost } from '../../src/channels/host.js';
import type { BookingAdapter, BookingSlot } from '../../src/contracts/booking.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { baseConfig } from '../screening/fixtures.js';
import { bookingDb } from '../support/booking-store.js';

function fakeAdapter(slots: readonly string[]): BookingAdapter {
  const list: BookingSlot[] = slots.map((start) => ({
    start,
    end: new Date(Date.parse(start) + 30 * 60_000).toISOString(),
    eventTypeId: '101',
  }));
  return {
    async eventTypes() {
      return [];
    },
    async slots() {
      // Intentionally return the full list without filtering by `from` so session-side notice filtering is proved.
      return list;
    },
    async book(req) {
      return {
        bookingId: 'bk-1',
        eventTypeId: req.slot.eventTypeId,
        start: req.slot.start,
        end: req.slot.end,
        status: 'confirmed',
      };
    },
    async link() {
      return { url: 'https://example.com/book', oneUse: true as const };
    },
    async cancel() {},
  };
}

function partyTurn(sessionId: string, text: string): Turn {
  return {
    sessionId,
    contact: { contactId: '+15550100123', assurance: 'carrier_attested' },
    modality: 'text',
    parts: [{ type: 'text', text, origin: 'party' }],
  };
}

async function collectReplies(gen: AsyncIterable<ReplyEvent>): Promise<string[]> {
  const texts: string[] = [];
  for await (const ev of gen) {
    if (ev.type === 'reply') {
      texts.push(ev.reply.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''));
    }
  }
  return texts;
}

describe('D4.20 & D4.21 which times are offered', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) await closers.pop()?.();
  });

  it('D4.20: excludes slots earlier than notice_hours and spreads offers across different days', async () => {
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());

    // Monday 2026-12-14 10:00 UTC; default notice_hours = 4 -> cutoff 14:00 UTC.
    const nowMs = Date.parse('2026-12-14T10:00:00.000Z');
    const adapter = fakeAdapter([
      '2026-12-14T10:02:00.000Z', // 2 minutes from now -> excluded
      '2026-12-14T13:30:00.000Z', // 3.5 hours from now -> excluded
      '2026-12-14T15:00:00.000Z', // Mon (day 1)
      '2026-12-14T16:00:00.000Z', // Mon (same day, skipped for spread)
      '2026-12-15T09:00:00.000Z', // Tue (day 2)
      '2026-12-15T14:00:00.000Z', // Tue (same day, skipped for spread)
      '2026-12-16T10:00:00.000Z', // Wed (day 3)
      '2026-12-17T11:00:00.000Z', // Thu (4th day, outside initial 3)
    ]);

    const session = createBookingSession({
      adapter,
      store,
      settings: { mode: 'hold', event_type: '101', days_ahead: 14, daily_limit: 10, notice_hours: 4, time_zone: 'UTC' },
      contact: { contactId: '+15550100123', assurance: 'carrier_attested' },
      now: () => nowMs,
    });

    const offers = await session.refreshOffers(AbortSignal.timeout(5_000));
    expect(offers.map((o) => o.slot.start)).toEqual([
      '2026-12-14T15:00:00.000Z',
      '2026-12-15T09:00:00.000Z',
      '2026-12-16T10:00:00.000Z',
    ]);
  });

  it('D4.20: fills up from the earliest remaining slots when fewer than 3 days have free times', async () => {
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());

    const nowMs = Date.parse('2026-12-14T10:00:00.000Z');
    const adapter = fakeAdapter([
      '2026-12-14T10:02:00.000Z', // excluded
      '2026-12-14T15:00:00.000Z', // Mon
      '2026-12-14T16:00:00.000Z', // Mon
      '2026-12-15T09:00:00.000Z', // Tue
      '2026-12-15T11:00:00.000Z', // Tue
    ]);

    const session = createBookingSession({
      adapter,
      store,
      settings: { mode: 'hold', event_type: '101', days_ahead: 14, daily_limit: 10, notice_hours: 4, time_zone: 'UTC' },
      contact: { contactId: '+15550100123', assurance: 'carrier_attested' },
      now: () => nowMs,
    });

    const offers = await session.refreshOffers(AbortSignal.timeout(5_000));
    expect(offers.map((o) => o.slot.start)).toEqual([
      '2026-12-14T15:00:00.000Z',
      '2026-12-15T09:00:00.000Z',
      '2026-12-14T16:00:00.000Z',
    ]);
  });

  it('D4.21: offers free times for a day outside the initial three through createConversationHost', async () => {
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());

    // Monday 2026-12-14 10:00 UTC. Initial 3 are Mon, Tue, Wed; Friday has 4 free times.
    const nowMs = Date.parse('2026-12-14T10:00:00.000Z');
    const adapter = fakeAdapter([
      '2026-12-14T15:00:00.000Z', // Mon
      '2026-12-15T09:00:00.000Z', // Tue
      '2026-12-16T10:00:00.000Z', // Wed
      '2026-12-18T09:00:00.000Z', // Fri 1
      '2026-12-18T11:00:00.000Z', // Fri 2
      '2026-12-18T14:00:00.000Z', // Fri 3
      '2026-12-18T16:00:00.000Z', // Fri 4 (must not leak — cap is 3)
    ]);

    const seenNotices: string[] = [];
    const llm: LlmAdapter = {
      id: 'llm.capture',
      async generate<T>(req: LlmRequest<T>) {
        const noticeText = req.input.context
          .filter((p) => p.type === 'text' && p.origin === 'system_notice')
          .map((p) => (p.type === 'text' ? p.text : ''))
          .join('\n');
        seenNotices.push(noticeText);
        const say =
          seenNotices.length === 1
            ? 'We have Monday, December 14 at 3:00 PM, Tuesday, December 15 at 9:00 AM, or Wednesday, December 16 at 10:00 AM.'
            : 'On Friday, December 18 we have 9:00 AM, 11:00 AM, or 2:00 PM.';
        return {
          value: { say, action: null, facts: {} } as T,
          usage: { inputTokens: 10, outputTokens: 10 },
          finishReason: 'stop',
          model: 'capture',
        };
      },
    };

    const clock = { now: () => nowMs };
    const safety = createSafetyFactories({ limits: defaultLimits, clock });
    const host = createConversationHost({
      loadConfig: async () => baseConfig(),
      llm: async () => llm,
      clock,
      newId: () => 'sess-which-1',
      outcomeSink: { record: async () => {} },
      guardFactory: safety.guardFactory,
      monitorFactory: safety.monitorFactory,
      limits: defaultLimits,
      booking: async ({ contact }) => {
        const session = createBookingSession({
          adapter,
          store,
          settings: {
            mode: 'hold',
            event_type: '101',
            days_ahead: 14,
            daily_limit: 10,
            notice_hours: 4,
            time_zone: 'UTC',
          },
          contact,
          now: () => nowMs,
        });
        await session.refreshOffers(AbortSignal.timeout(5_000));
        return session;
      },
    });

    const live = await host.begin({
      channelSessionRef: 'ch-1',
      contact: { contactId: '+15550100123', assurance: 'carrier_attested' },
      mode: 'screen',
    });

    // Turn 1: initial 3 spread across Mon, Tue, Wed; Friday is not in the notice.
    await collectReplies(
      live.handler(partyTurn('sess-which-1', 'I would like to book an appointment.'), AbortSignal.timeout(5_000)),
    );
    expect(seenNotices[0]).toContain('Monday, December 14');
    expect(seenNotices[0]).toContain('Tuesday, December 15');
    expect(seenNotices[0]).toContain('Wednesday, December 16');
    expect(seenNotices[0]).not.toContain('Friday, December 18');

    // Turn 2: caller asks for Friday -> notice now holds up to 3 Friday times, never the 4th (4:00 PM).
    const replies = await collectReplies(
      live.handler(partyTurn('sess-which-1', 'Do you have anything on Friday instead?'), AbortSignal.timeout(5_000)),
    );
    expect(seenNotices[1]).toContain('Friday, December 18 at 9:00 AM');
    expect(seenNotices[1]).toContain('Friday, December 18 at 11:00 AM');
    expect(seenNotices[1]).toContain('Friday, December 18 at 2:00 PM');
    expect(seenNotices[1]).not.toContain('4:00 PM');
    expect(replies[0]).toContain('Friday, December 18');
  });
});
