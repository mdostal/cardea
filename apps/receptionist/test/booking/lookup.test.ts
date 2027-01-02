// PANT-3418 — what the receptionist says while the free times are looked up, and which times it offers.
// Given a slow calendar, When the caller asks for a time before it answers, Then the reply asks on or says it is
// checking, never that the calendar cannot be seen, and the times are offered once they are there.
// Given a calendar that fails, Then and only then the reply says the times cannot be seen.
// Given free mornings and afternoons, Then the offers alternate between them; a stated wish is followed.
import { defaultLimits, type LlmAdapter, type LlmRequest, type ReplyEvent, type Turn } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { type BookingSession, createBookingSession } from '../../src/booking/index.js';
import { CHECKING_LINE } from '../../src/booking/session.js';
import { createConversationHost } from '../../src/channels/host.js';
import type { BookingAdapter, BookingSlot } from '../../src/contracts/booking.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { CHECKING_TIMES, FREE_TIMES, NO_CALENDAR, NO_FREE_TIMES } from '../../src/screening/free-times.js';
import { baseConfig } from '../screening/fixtures.js';
import { bookingDb } from '../support/booking-store.js';

// Monday 2026-12-14 08:00 UTC.
const NOW = Date.parse('2026-12-14T08:00:00.000Z');

const slot = (start: string): BookingSlot => ({
  start,
  end: new Date(Date.parse(start) + 30 * 60_000).toISOString(),
  eventTypeId: 'google-secondary-30m',
});

/** Every half hour from 09:00 to 16:30 UTC, Monday to Friday of that week: a calendar that is all free. */
function freeWeek(): BookingSlot[] {
  const out: BookingSlot[] = [];
  for (let day = 14; day <= 18; day++)
    for (let half = 18; half < 34; half++) {
      const h = String(Math.floor(half / 2)).padStart(2, '0');
      out.push(slot(`2026-12-${day}T${h}:${half % 2 === 0 ? '00' : '30'}:00.000Z`));
    }
  return out;
}

interface FakeCalendar {
  adapter: BookingAdapter;
  /** Lets a slow calendar answer. */
  answer(): void;
}

/** A calendar that answers only when told to, or that fails, or that answers at once. */
function fakeCalendar(kind: 'slow' | 'failing' | 'quick', slots: readonly BookingSlot[] = freeWeek()): FakeCalendar {
  let answer = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  return {
    answer,
    adapter: {
      async eventTypes() {
        return [{ id: 'google-secondary-30m', slug: 'meeting', title: 'Meeting', lengthMinutes: 30 }];
      },
      async slots() {
        if (kind === 'failing') throw new Error('calendar down');
        if (kind === 'slow') await answered;
        return [...slots];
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
    },
  };
}

const contact = { contactId: '+13035550123', assurance: 'carrier_attested' as const };

async function sessionOn(calendar: FakeCalendar, closers: Array<() => Promise<void>>): Promise<BookingSession> {
  const { db, store } = await bookingDb();
  closers.push(async () => db.close());
  return createBookingSession({
    adapter: calendar.adapter,
    store,
    settings: {
      mode: 'hold',
      event_type: 'google-secondary-30m',
      days_ahead: 14,
      daily_limit: 10,
      notice_hours: 0,
      time_zone: 'UTC',
    },
    contact,
    now: () => NOW,
  });
}

const noticeOf = (session: BookingSession): string =>
  session
    .contextParts()
    .map((p) => (p.type === 'text' ? p.text : ''))
    .join('\n');

const partyTurn = (sessionId: string, text: string): Turn => ({
  sessionId,
  contact,
  modality: 'text',
  parts: [{ type: 'text', text, origin: 'party' }],
});

async function replies(gen: AsyncIterable<ReplyEvent>): Promise<string[]> {
  const texts: string[] = [];
  for await (const ev of gen)
    if (ev.type === 'reply') texts.push(ev.reply.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''));
  return texts;
}

/** A model that says the given lines in turn and keeps the notices it was shown. */
function scriptedModel(lines: readonly string[]): { llm: LlmAdapter; notices: string[] } {
  const notices: string[] = [];
  const llm: LlmAdapter = {
    id: 'llm.capture',
    async generate<T>(req: LlmRequest<T>) {
      notices.push(
        req.input.context
          .filter((p) => p.type === 'text' && p.origin === 'system_notice')
          .map((p) => (p.type === 'text' ? p.text : ''))
          .join('\n'),
      );
      return {
        value: { say: lines[Math.min(notices.length - 1, lines.length - 1)], action: null, facts: {} } as T,
        usage: { inputTokens: 10, outputTokens: 10 },
        finishReason: 'stop',
        model: 'capture',
      };
    },
  };
  return { llm, notices };
}

function hostWith(llm: LlmAdapter, booking: () => Promise<BookingSession>) {
  const clock = { now: () => NOW };
  const safety = createSafetyFactories({ limits: defaultLimits, clock });
  return createConversationHost({
    loadConfig: async () => baseConfig(),
    llm: async () => llm,
    clock,
    newId: () => 'sess-lookup',
    outcomeSink: { record: async () => {} },
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits: defaultLimits,
    booking,
  });
}

describe('PANT-3418 while the free times are looked up', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (closers.length > 0) await closers.pop()?.();
  });

  it('a slow calendar: the notice says it is checking, then lists the times once they are there', async () => {
    const calendar = fakeCalendar('slow');
    const session = await sessionOn(calendar, closers);
    expect(session.lookup()).toBe('idle');
    const looking = session.refreshOffers(AbortSignal.timeout(5_000));
    expect(session.lookup()).toBe('pending');
    expect(noticeOf(session)).toContain(CHECKING_TIMES);
    expect(noticeOf(session)).toContain('Never say that you cannot see the calendar');
    expect(noticeOf(session)).not.toContain(NO_CALENDAR);

    calendar.answer();
    await looking;
    expect(session.lookup()).toBe('ready');
    expect(noticeOf(session)).toContain(FREE_TIMES);
    expect(noticeOf(session)).not.toContain(CHECKING_TIMES);
  });

  it('a failing calendar: only then does the notice say the times cannot be seen', async () => {
    const session = await sessionOn(fakeCalendar('failing'), closers);
    await expect(session.refreshOffers(AbortSignal.timeout(5_000))).rejects.toThrow('calendar down');
    expect(session.lookup()).toBe('failed');
    expect(noticeOf(session)).toContain(NO_CALENDAR);
    expect(noticeOf(session)).toContain('Say that you cannot see free times right now');
  });

  it('a calendar with no free time says so', async () => {
    const session = await sessionOn(fakeCalendar('quick', []), closers);
    await session.refreshOffers(AbortSignal.timeout(5_000));
    expect(noticeOf(session)).toContain(NO_FREE_TIMES);
  });

  it('through the host: the first reply never claims the calendar is out of reach while it is slow', async () => {
    const calendar = fakeCalendar('slow');
    let session: BookingSession | undefined;
    const { llm, notices } = scriptedModel([
      "I don't have access to the open calendar times right now.",
      'We have Monday, December 14 at 9:00 AM.',
    ]);
    const host = hostWith(llm, async () => {
      session = await sessionOn(calendar, closers);
      // As the runtime does: the lookup is not awaited.
      session.refreshOffers(AbortSignal.timeout(10_000)).catch(() => {});
      return session;
    });
    const live = await host.begin({ channelSessionRef: 'ch-1', contact, mode: 'screen' });

    const first = await replies(
      live.handler(partyTurn('sess-lookup', 'Can I book a meeting?'), AbortSignal.timeout(5_000)),
    );
    expect(notices[0]).toContain(CHECKING_TIMES);
    expect(first).toEqual([CHECKING_LINE]);

    calendar.answer();
    await replies(live.handler(partyTurn('sess-lookup', 'Sure, go ahead.'), AbortSignal.timeout(5_000)));
    expect(notices[1]).toContain(FREE_TIMES);
    expect(notices[1]).not.toContain(CHECKING_TIMES);
  });

  it('through the host: a lookup that answers within a moment is in the first reply', async () => {
    const calendar = fakeCalendar('slow');
    const { llm, notices } = scriptedModel(['We have Monday, December 14 at 9:00 AM.']);
    const host = hostWith(llm, async () => {
      const session = await sessionOn(calendar, closers);
      session.refreshOffers(AbortSignal.timeout(10_000)).catch(() => {});
      setTimeout(() => calendar.answer(), 50);
      return session;
    });
    const live = await host.begin({ channelSessionRef: 'ch-1', contact, mode: 'screen' });
    await replies(live.handler(partyTurn('sess-lookup', 'Can I book a meeting?'), AbortSignal.timeout(5_000)));
    expect(notices[0]).toContain(FREE_TIMES);
  });

  it('through the host: a failing calendar lets the reply say the times cannot be seen', async () => {
    const { llm, notices } = scriptedModel(['I cannot see free times right now. May I take a message?']);
    const host = hostWith(llm, async () => {
      const session = await sessionOn(fakeCalendar('failing'), closers);
      await session.refreshOffers(AbortSignal.timeout(10_000)).catch(() => {});
      return session;
    });
    const live = await host.begin({ channelSessionRef: 'ch-1', contact, mode: 'screen' });
    const first = await replies(
      live.handler(partyTurn('sess-lookup', 'Can I book a meeting?'), AbortSignal.timeout(5_000)),
    );
    expect(notices[0]).toContain(NO_CALENDAR);
    expect(first).toEqual(['I cannot see free times right now. May I take a message?']);
  });
});

describe('PANT-3418 which times are offered', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (closers.length > 0) await closers.pop()?.();
  });

  const hours = (session: BookingSession) => session.offered().map((o) => new Date(o.slot.start).getUTCHours());

  it('spreads the first offers over mornings and afternoons, not 9:00 AM every day', async () => {
    const session = await sessionOn(fakeCalendar('quick'), closers);
    const offers = await session.refreshOffers(AbortSignal.timeout(5_000));
    expect(offers.map((o) => o.slot.start)).toEqual([
      '2026-12-14T09:00:00.000Z',
      '2026-12-15T12:00:00.000Z',
      '2026-12-16T09:00:00.000Z',
    ]);
    expect(hours(session).some((h) => h >= 12)).toBe(true);
  });

  it('follows "Tuesday afternoon"', async () => {
    const session = await sessionOn(fakeCalendar('quick'), closers);
    await session.refreshOffers(AbortSignal.timeout(5_000));
    session.heard('Do you have something Tuesday afternoon?');
    const offered = session.offered();
    expect(offered.length).toBeGreaterThan(0);
    for (const o of offered) {
      expect(o.slot.start.startsWith('2026-12-15')).toBe(true);
      expect(new Date(o.slot.start).getUTCHours()).toBeGreaterThanOrEqual(12);
    }
  });

  it('follows a wish said while the slow calendar was still being asked', async () => {
    const calendar = fakeCalendar('slow');
    const session = await sessionOn(calendar, closers);
    const looking = session.refreshOffers(AbortSignal.timeout(5_000));
    session.heard('Thursday afternoon would suit me.');
    calendar.answer();
    await looking;
    const offered = session.offered();
    expect(offered.length).toBeGreaterThan(0);
    for (const o of offered) {
      expect(o.slot.start.startsWith('2026-12-17')).toBe(true);
      expect(new Date(o.slot.start).getUTCHours()).toBeGreaterThanOrEqual(12);
    }
  });
});
