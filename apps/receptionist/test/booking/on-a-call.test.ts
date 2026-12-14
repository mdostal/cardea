// D4.14 — Given `booking.mode: book`, When a fitting caller picks an offered time, Then one
// booking is made with that time and the caller hears it; and when the slot was taken meanwhile,
// Then they hear that and two other times.
import {
  composeRules,
  createConversation,
  defaultLimits,
  type LlmAdapter,
  type ReplyEvent,
  type Turn,
} from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { createBookingSession, openBookingStore } from '../../src/booking/index.js';
import { openStore } from '../../src/store/sqlite.js';
import { calcomBookingAdapter, fakeCalcomBooking } from '../support/fake-calcom-booking.js';

function partyTurn(sessionId: string, text: string): Turn {
  return {
    sessionId,
    contact: { contactId: '+15550100123', channel: 'phone', assurance: 'carrier_attested' },
    modality: 'text',
    parts: [{ type: 'text', text, origin: 'party' }],
    receivedAt: '2026-12-14T10:00:00.000Z',
  };
}

function scriptedLlm(
  decisions: Array<{ say: string; action: unknown; facts?: Record<string, string | null> }>,
): LlmAdapter {
  let idx = 0;
  return {
    id: 'llm.scripted',
    async generate<T>() {
      const next = decisions[idx++] ?? { say: 'Okay.', action: null, facts: {} };
      return {
        value: { facts: {}, ...next } as T,
        usage: { inputTokens: 10, outputTokens: 10 },
      };
    },
  };
}

async function collectReplies(gen: AsyncGenerator<ReplyEvent>): Promise<string[]> {
  const texts: string[] = [];
  for await (const ev of gen) {
    if (ev.type === 'reply') {
      texts.push(ev.reply.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''));
    }
  }
  return texts;
}

describe('D4.14 booking on a call (booking.mode: book)', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) await closers.pop()!();
  });

  it('books one slot when a fitting caller picks an offered time and speaks the confirmed time', async () => {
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

    const booking = createBookingSession({
      adapter,
      store,
      settings: { mode: 'book', event_type: '101', days_ahead: 14, daily_limit: 10, time_zone: 'UTC' },
      contact: { contactId: '+15550100123', channel: 'phone', assurance: 'carrier_attested' },
      now: () => Date.parse('2026-12-14T10:00:00.000Z'),
      confirmedEmail: 'alex@example.com',
    });
    const offers = await booking.refreshOffers(AbortSignal.timeout(5_000));
    expect(offers).toHaveLength(3);

    const conv = await createConversation(
      {
        rules: composeRules('Offer free times and book when the caller chooses one.'),
        limits: defaultLimits,
        llm: scriptedLlm([
          {
            say: 'Booking that for you.',
            action: { type: 'select', optionId: offers[0]!.optionId },
            facts: { name: 'Alex Example' },
          },
        ]),
        guard: booking.wrapGuard(() => ({ verdict: 'allow' })),
        clock: { now: () => Date.parse('2026-12-14T10:00:00.000Z') },
        allowedTargets: [],
        allowedOptions: () => booking.allowedOptions(),
        onSelect: (id, state) => booking.onSelect(id, state),
        context: async () => booking.contextParts(),
        scriptedLines: { apology: 'Sorry.', limit: 'Limit.', refusal: 'Refused.', handoff: 'Message.' },
      },
      { sessionId: 'sess-1', contact: { contactId: '+15550100123', channel: 'phone', assurance: 'carrier_attested' } },
    );

    const replies = await collectReplies(
      conv.handler(
        partyTurn('sess-1', 'My name is Alex Example, I would like the first time.'),
        AbortSignal.timeout(5_000),
      ),
    );
    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain('You are booked for');
    expect(replies[0]).toContain("UTC, operator's time zone");
    expect(server.state.bookings.size).toBe(1);
    const stored = await store.list();
    expect(stored).toHaveLength(1);
    expect(stored[0]!.state).toBe('booked');
  });

  it('when the chosen slot was taken meanwhile, tells the caller and offers two other times', async () => {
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

    const booking = createBookingSession({
      adapter,
      store,
      settings: { mode: 'book', event_type: '101', days_ahead: 14, daily_limit: 10, time_zone: 'UTC' },
      contact: { contactId: '+15550100123', channel: 'phone', assurance: 'carrier_attested' },
      now: () => Date.parse('2026-12-14T10:00:00.000Z'),
      confirmedEmail: 'alex@example.com',
    });
    const offers = await booking.refreshOffers(AbortSignal.timeout(5_000));

    // Someone else takes the first slot before the caller's choice lands.
    server.takeSlot(offers[0]!.slot.start);

    const conv = await createConversation(
      {
        rules: composeRules('Offer free times and book when the caller chooses one.'),
        limits: defaultLimits,
        llm: scriptedLlm([
          {
            say: 'Booking that for you.',
            action: { type: 'select', optionId: offers[0]!.optionId },
            facts: { name: 'Alex Example' },
          },
        ]),
        guard: booking.wrapGuard(() => ({ verdict: 'allow' })),
        clock: { now: () => Date.parse('2026-12-14T10:00:00.000Z') },
        allowedTargets: [],
        allowedOptions: () => booking.allowedOptions(),
        onSelect: (id, state) => booking.onSelect(id, state),
        context: async () => booking.contextParts(),
        scriptedLines: { apology: 'Sorry.', limit: 'Limit.', refusal: 'Refused.', handoff: 'Message.' },
      },
      { sessionId: 'sess-2', contact: { contactId: '+15550100123', channel: 'phone', assurance: 'carrier_attested' } },
    );

    const replies = await collectReplies(
      conv.handler(partyTurn('sess-2', 'I will take the first one.'), AbortSignal.timeout(5_000)),
    );
    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain('That time was just taken.');
    expect(replies[0]).toContain('11:00 AM');
    expect(replies[0]).toContain('2:00 PM');
    expect(server.state.bookings.size).toBe(0);
    // Conversation continues with 2 new offered options.
    expect(conv.outcome()).toBeUndefined();
    expect(booking.offered()).toHaveLength(2);
  });
});
