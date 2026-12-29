// PANT-3880 — Given times on offer, When the caller answers loosely ("the first one is good"), Then the time
// they heard first is taken, and a choice that is not on offer hears the times again, never a refusal.
import { defaultLimits, type LlmAdapter, type LlmRequest, type ReplyEvent, type Turn } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { labelMeant } from '../../src/booking/format.js';
import { type BookingSession, createBookingSession } from '../../src/booking/index.js';
import { pickAskedSlots } from '../../src/booking/pick.js';
import { createConversationHost } from '../../src/channels/host.js';
import type { BookingAdapter, BookingSlot } from '../../src/contracts/booking.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { baseConfig } from '../screening/fixtures.js';
import { bookingDb } from '../support/booking-store.js';

const NOW = Date.parse('2026-12-14T10:00:00.000Z'); // a Monday
const contact = { contactId: '+15550100123', assurance: 'carrier_attested' } as const;
const slot = (start: string): BookingSlot => ({
  start,
  end: new Date(Date.parse(start) + 30 * 60_000).toISOString(),
  eventTypeId: '101',
});
const FREE = [
  '2026-12-15T09:00:00.000Z', // Tuesday, tomorrow
  '2026-12-15T14:00:00.000Z',
  '2026-12-16T12:00:00.000Z', // Wednesday
  '2026-12-16T15:00:00.000Z',
  '2026-12-17T11:00:00.000Z', // Thursday
].map(slot);

const adapter: BookingAdapter = {
  eventTypes: async () => [],
  slots: async () => FREE,
  book: async (req) => ({ bookingId: 'bk-1', ...req.slot, end: req.slot.end, status: 'confirmed' }),
  link: async () => ({ url: 'https://example.com/book', oneUse: true as const }),
  cancel: async () => {},
};

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()?.();
});

/** A conversation whose model answers with `turn` for each line; returns what the caller hears. */
async function conversation(
  turn: (n: number, notices: string) => { say: string; action: unknown; facts?: Record<string, string> },
) {
  const { db, store } = await bookingDb();
  closers.push(async () => db.close());
  let n = 0;
  let session: BookingSession | undefined;
  const llm: LlmAdapter = {
    id: 'llm.scripted',
    async generate<T>(req: LlmRequest<T>) {
      const notices = req.input.context.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
      return {
        value: { facts: {}, ...turn(n++, notices) } as T,
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: 'stop',
        model: 'scripted',
      };
    },
  };
  const clock = { now: () => NOW };
  const safety = createSafetyFactories({ limits: defaultLimits, clock });
  const host = createConversationHost({
    loadConfig: async () => baseConfig(),
    llm: async () => llm,
    clock,
    newId: () => 'sess-first',
    outcomeSink: { record: async () => {} },
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits: defaultLimits,
    booking: async () => {
      session = createBookingSession({
        adapter,
        store,
        settings: {
          mode: 'hold',
          event_type: '101',
          days_ahead: 14,
          daily_limit: 9,
          notice_hours: 4,
          time_zone: 'UTC',
        },
        contact,
        now: () => NOW,
      });
      await session.refreshOffers(AbortSignal.timeout(5_000));
      return session;
    },
  });
  const live = await host.begin({ channelSessionRef: 'ch-1', contact, mode: 'screen' });
  return {
    offered: () => session?.offered() ?? [],
    async hears(text: string): Promise<string> {
      const said: Turn = {
        sessionId: 'sess-first',
        contact,
        modality: 'text',
        parts: [{ type: 'text', text, origin: 'party' }],
      };
      const heard: string[] = [];
      const replies: AsyncIterable<ReplyEvent> = live.handler(said, AbortSignal.timeout(5_000));
      for await (const ev of replies)
        if (ev.type === 'reply') heard.push(ev.reply.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''));
      return heard.join(' ');
    },
  };
}

describe('PANT-3880 a loose answer to the times on offer', () => {
  it('reads "tomorrow or Wednesday" as either day and offers a time on each', () => {
    const asked = pickAskedSlots('What times are free tomorrow or Wednesday?', FREE, [], NOW, 'UTC', 2);
    expect(asked?.map((s) => s.start)).toEqual(['2026-12-15T09:00:00.000Z', '2026-12-16T12:00:00.000Z']);
    const weekdays = pickAskedSlots('Wednesday or Thursday', FREE, [], NOW, 'UTC', 2);
    expect(weekdays?.map((s) => s.start.slice(0, 10))).toEqual(['2026-12-16', '2026-12-17']);
    expect(pickAskedSlots('Friday', FREE, [], NOW, 'UTC', 2)).toBeUndefined();
  });

  it('tells the model which time was heard first, so "the first one" is a clear choice', async () => {
    let notice = '';
    const call = await conversation((n, notices) => {
      if (n === 0)
        return {
          say: 'I have Tuesday, December 15 at 9:00 AM or Wednesday, December 16 at 12:00 PM. Which suits you?',
          action: null,
          facts: { name: 'Sam Example', company: 'Example Studio', reason: 'a build project' },
        };
      notice = notices;
      return { say: 'Great.', action: { type: 'select', optionId: /in this order: (slot-\d+)/.exec(notices)?.[1] } };
    });
    await call.hears(
      'I am Sam Example from Example Studio, about a build project. What times are free tomorrow or Wednesday?',
    );
    const first = call.offered()[0];
    const reply = await call.hears('The first one is good.');
    expect(first?.slot.start).toBe('2026-12-15T09:00:00.000Z');
    expect(notice).toContain(
      `in this order: ${call
        .offered()
        .map((o) => o.optionId)
        .join(', ')}`,
    );
    expect(reply).toContain('What email address should I use');
  });

  it('marks the time that is tomorrow, so the model never says that tomorrow is full', async () => {
    let notice = '';
    const call = await conversation((_n, notices) => {
      notice = notices;
      return { say: 'Which day suits you?', action: null };
    });
    await call.hears('What times are free tomorrow or Wednesday?');
    expect(notice).toContain('Tuesday, December 15 at 9:00 AM (tomorrow)');
    expect(notice).not.toMatch(/Wednesday, December 16 at 12:00 PM \(/);
  });

  it('understands an option id the model wrote in words', async () => {
    const labels = [
      'Tuesday, December 15 at 11:00 AM',
      'Tuesday, December 15 at 1:00 PM',
      'Wednesday, December 16 at 12:00 PM',
    ];
    expect(labelMeant('tuesday-dec-15-1100am', labels)).toBe(0);
    expect(labelMeant('tue-dec-15-1pm-ct', labels)).toBe(1);
    expect(labelMeant('wed-12pm', labels)).toBe(2);
    expect(labelMeant('wed-dec-16-1200pm', ['Wednesday, December 16 at 2:00 PM'])).toBeUndefined();
    expect(labelMeant('tuesday', labels)).toBeUndefined();
    expect(labelMeant('slot-99', labels)).toBeUndefined();

    const call = await conversation((n) =>
      n === 0
        ? {
            say: 'I have Tuesday, December 15 at 9:00 AM or Wednesday, December 16 at 12:00 PM. Which suits you?',
            action: null,
            facts: { name: 'Sam Example', company: 'Example Studio', reason: 'a build project' },
          }
        : { say: 'Great.', action: { type: 'select', optionId: 'tue-dec-15-0900am-utc' } },
    );
    await call.hears('I am Sam Example from Example Studio, about a build project. Is tomorrow or Wednesday free?');
    expect(await call.hears('The first one is good.')).toContain('What email address should I use');
  });

  it('never says an option id aloud', async () => {
    const call = await conversation(() => ({
      say: 'I have slot-1 on Tuesday, December 15 at 9:00 AM, or slot-2: Wednesday, December 16 at 12:00 PM.',
      action: null,
    }));
    expect(await call.hears('Tomorrow or Wednesday?')).toBe(
      'I have Tuesday, December 15 at 9:00 AM, or Wednesday, December 16 at 12:00 PM.',
    );
  });

  it('says the times again when the choice is not on offer, and never refuses', async () => {
    const call = await conversation(() => ({ say: 'Great.', action: { type: 'select', optionId: 'slot-99' } }));
    const reply = await call.hears('The first one is good.');
    expect(reply).toContain('Which one works for you?');
    expect(reply).toContain('Tuesday, December 15 at 9:00 AM');
    expect(reply).not.toContain('cannot help');
  });
});
