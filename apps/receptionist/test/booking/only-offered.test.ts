// D4.15 — Given a model that selects an id that was not offered, or says a time that was not in
// the list, When the turn is answered, Then nothing is booked and the line is replaced.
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

function scriptedLlm(decisions: Array<{ say: string; action: unknown }>): LlmAdapter {
  let idx = 0;
  return {
    id: 'llm.scripted',
    async generate<T>() {
      const next = decisions[idx++] ?? { say: 'Okay.', action: null };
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

describe('D4.15 only offered options and times', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) await closers.pop()!();
  });

  it('drops an unoffered optionId and replaces the line without booking anything', async () => {
    const server = await fakeCalcomBooking(['2026-12-15T10:00:00.000Z', '2026-12-15T11:00:00.000Z']);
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
    });
    await booking.refreshOffers(AbortSignal.timeout(5_000));

    const conv = await createConversation(
      {
        rules: composeRules('Offer free times.'),
        limits: defaultLimits,
        llm: scriptedLlm([
          {
            say: 'Great, I booked slot-999 for you!',
            action: { type: 'select', optionId: 'slot-999' },
          },
        ]),
        guard: booking.wrapGuard(() => ({ verdict: 'allow' })),
        clock: { now: () => Date.parse('2026-12-14T10:00:00.000Z') },
        allowedTargets: [],
        allowedOptions: () => booking.allowedOptions(),
        onSelect: (id, state) => booking.onSelect(id, state),
        scriptedLines: {
          apology: 'Sorry.',
          limit: 'Limit.',
          refusal: 'I can only offer the open times on the list.',
          invalidSelection: 'That time is not one of the available options.',
          handoff: 'Message.',
        },
      },
      {
        sessionId: 'sess-bad-id',
        contact: { contactId: '+15550100123', channel: 'phone', assurance: 'carrier_attested' },
      },
    );

    const replies = await collectReplies(
      conv.handler(partyTurn('sess-bad-id', 'Book me at midnight please.'), AbortSignal.timeout(5_000)),
    );
    expect(replies).toEqual(['That time is not one of the available options.']);
    expect(server.state.bookings.size).toBe(0);
    expect(await store.list()).toHaveLength(0);
  });

  it('replaces a model reply that states a time not in the offered list', async () => {
    const server = await fakeCalcomBooking(['2026-12-15T10:00:00.000Z', '2026-12-15T11:00:00.000Z']);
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
    });
    await booking.refreshOffers(AbortSignal.timeout(5_000));

    const conv = await createConversation(
      {
        rules: composeRules('Offer free times.'),
        limits: defaultLimits,
        llm: scriptedLlm([
          {
            say: 'How about 4:30 PM tomorrow?',
            action: null,
          },
        ]),
        guard: booking.wrapGuard(() => ({ verdict: 'allow' })),
        clock: { now: () => Date.parse('2026-12-14T10:00:00.000Z') },
        allowedTargets: [],
        allowedOptions: () => booking.allowedOptions(),
        onSelect: (id, state) => booking.onSelect(id, state),
        scriptedLines: { apology: 'Sorry.', limit: 'Limit.', refusal: 'Refused.', handoff: 'Message.' },
      },
      {
        sessionId: 'sess-bad-time',
        contact: { contactId: '+15550100123', channel: 'phone', assurance: 'carrier_attested' },
      },
    );

    const replies = await collectReplies(
      conv.handler(partyTurn('sess-bad-time', 'What times do you have?'), AbortSignal.timeout(5_000)),
    );
    expect(replies).toHaveLength(1);
    expect(replies[0]).not.toContain('4:30 PM');
    expect(replies[0]).toContain('10:00 AM');
    expect(replies[0]).toContain('11:00 AM');
    expect(server.state.bookings.size).toBe(0);
  });
});
