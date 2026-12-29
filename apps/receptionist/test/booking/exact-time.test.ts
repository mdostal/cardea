// PANT-3423 — scripted conversations: the caller hears the exact time before it is taken, a held request keeps
// its time away from everybody else, times are offered only for a meeting, and a message without a way back
// gets one more ask.
// Given a caller who names a day or part of a day, When the model takes a time they never heard, Then the
// reply says up to two exact times that fit and takes none; when one alone fits, it is said with the email
// question. Given a request waiting for the operator's yes, Then its time is not offered until it is refused
// or expires, and with no other time free, none is offered. Given a caller with a message or a lost item,
// Then the notice and the rules tell the model to offer no times. Given a caller who leaves a message with
// no number or email, Then they are asked once more, and a no is accepted.
import { defaultLimits, type LlmAdapter, type LlmRequest, type ReplyEvent, type Turn } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { type BookingSession, createBookingSession } from '../../src/booking/index.js';
import type { BookingStore } from '../../src/booking/store.js';
import { createConversationHost } from '../../src/channels/host.js';
import type { BookingAdapter, BookingSlot } from '../../src/contracts/booking.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { NO_FREE_TIMES } from '../../src/screening/free-times.js';
import { createScreeningPolicy } from '../../src/screening/index.js';
import { baseConfig } from '../screening/fixtures.js';
import { bookingDb } from '../support/booking-store.js';

// Monday 2026-12-14 08:00 UTC.
const NOW = Date.parse('2026-12-14T08:00:00.000Z');

const slot = (start: string): BookingSlot => ({
  start,
  end: new Date(Date.parse(start) + 30 * 60_000).toISOString(),
  eventTypeId: 'google-secondary-30m',
});

/** Every half hour from 09:00 to 16:30 UTC, Monday to Friday of that week. */
function freeWeek(): BookingSlot[] {
  const out: BookingSlot[] = [];
  for (let day = 14; day <= 18; day++)
    for (let half = 18; half < 34; half++) {
      const h = String(Math.floor(half / 2)).padStart(2, '0');
      out.push(slot(`2026-12-${day}T${h}:${half % 2 === 0 ? '00' : '30'}:00.000Z`));
    }
  return out;
}

function calendar(slots: readonly BookingSlot[] = freeWeek()): BookingAdapter {
  return {
    async eventTypes() {
      return [{ id: 'google-secondary-30m', slug: 'meeting', title: 'Meeting', lengthMinutes: 30 }];
    },
    async slots() {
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
  };
}

const contact = { contactId: '+15550100123', assurance: 'carrier_attested' as const };

function sessionWith(adapter: BookingAdapter, store: BookingStore): BookingSession {
  return createBookingSession({
    adapter,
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

const partyTurn = (text: string): Turn => ({
  sessionId: 'sess-exact',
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

/** What the scripted model does on one turn: it may read the notice for the id of an offered time. */
type Step = (notice: string) => { say: string; action: unknown; facts?: Record<string, string> };

/** The option id the notice gives `label`, as `- slot-3: Wednesday, December 16 at 2:00 PM`. */
function idOf(notice: string, label: string): string {
  const line = notice.split('\n').find((l) => l.startsWith('- ') && l.endsWith(label));
  if (line === undefined) throw new Error(`no offer "${label}" in:\n${notice}`);
  return line.slice(2, line.indexOf(':'));
}

function scriptedModel(steps: readonly Step[]): { llm: LlmAdapter; notices: string[] } {
  const notices: string[] = [];
  const llm: LlmAdapter = {
    id: 'llm.scripted',
    async generate<T>(req: LlmRequest<T>) {
      const notice = req.input.context
        .filter((p) => p.type === 'text' && p.origin === 'system_notice')
        .map((p) => (p.type === 'text' ? p.text : ''))
        .join('\n');
      notices.push(notice);
      const step = steps[Math.min(notices.length - 1, steps.length - 1)];
      if (step === undefined) throw new Error('no scripted step');
      const decided = step(notice);
      const value = { pitch: false, facts: {}, ...decided };
      return {
        value: (req.schema.safeParse(value).success ? value : decided) as T,
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: 'stop',
        model: 'scripted',
      };
    },
  };
  return { llm, notices };
}

function hostWith(llm: LlmAdapter, booking?: () => Promise<BookingSession>) {
  const clock = { now: () => NOW };
  const safety = createSafetyFactories({ limits: defaultLimits, clock });
  return createConversationHost({
    loadConfig: async () => baseConfig(),
    llm: async () => llm,
    clock,
    newId: () => 'sess-exact',
    outcomeSink: { record: async () => {} },
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits: defaultLimits,
    ...(booking === undefined ? {} : { booking }),
  });
}

const WHO = { name: 'Sam Sample', company: 'Example Books' };
const ASKS_FOR_EMAIL = /What email address/;

describe('PANT-3423 the caller hears the exact time before it is taken', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (closers.length > 0) await closers.pop()?.();
  });

  async function store(): Promise<BookingStore> {
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());
    return store;
  }

  it('"Wednesday afternoon" gets two exact times, and a time is taken only after the caller agrees to one', async () => {
    const bookings = await store();
    const { llm, notices } = scriptedModel([
      // The model jumps at a time the caller never heard.
      (n) => ({
        say: 'Done!',
        action: { type: 'select', optionId: idOf(n, 'Wednesday, December 16 at 2:00 PM') },
        facts: WHO,
      }),
      (n) => ({ say: 'Great.', action: { type: 'select', optionId: idOf(n, 'Wednesday, December 16 at 2:00 PM') } }),
    ]);
    const host = hostWith(llm, async () => {
      const session = sessionWith(calendar(), bookings);
      await session.refreshOffers(AbortSignal.timeout(5_000));
      return session;
    });
    const live = await host.begin({ channelSessionRef: 'ch-1', contact, mode: 'screen' });

    const first = await replies(
      live.handler(
        partyTurn('This is Sam Sample from Example Books. Do you have something Wednesday afternoon?'),
        AbortSignal.timeout(5_000),
      ),
    );
    // Up to two times that fit, with the day, and a question; nothing is held yet.
    const offered = (notices[0] ?? '').split('\n').filter((l) => l.startsWith('- slot-'));
    expect(offered).toHaveLength(2);
    expect(notices[0]).toContain('say up to two of these times that fit, with the day');
    expect(first).toEqual(['Wednesday I have 12:00 PM or 2:00 PM. Which one suits you?']);
    expect(await bookings.list()).toEqual([]);

    // The caller agrees to one exact time: now it is taken, and the email question follows.
    const second = await replies(live.handler(partyTurn('2:00 PM, please.'), AbortSignal.timeout(5_000)));
    expect(second.join(' ')).toMatch(ASKS_FOR_EMAIL);
    expect(second.join(' ')).not.toContain('Which one');
  });

  it('a single exact time that fits is said back with the email question', async () => {
    const bookings = await store();
    const only = [slot('2026-12-14T10:00:00.000Z'), slot('2026-12-16T14:30:00.000Z'), slot('2026-12-17T09:00:00.000Z')];
    const { llm } = scriptedModel([
      (n) => ({
        say: 'Booked it.',
        action: { type: 'select', optionId: idOf(n, 'Wednesday, December 16 at 2:30 PM') },
        facts: WHO,
      }),
    ]);
    const host = hostWith(llm, async () => {
      const session = sessionWith(calendar(only), bookings);
      await session.refreshOffers(AbortSignal.timeout(5_000));
      return session;
    });
    const live = await host.begin({ channelSessionRef: 'ch-1', contact, mode: 'screen' });
    const said = await replies(
      live.handler(
        partyTurn('This is Sam Sample from Example Books. Wednesday afternoon would suit me.'),
        AbortSignal.timeout(5_000),
      ),
    );
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^Wednesday at 2:30 PM\. What email address/);
    expect(await bookings.list()).toEqual([]);
  });

  it('a time the caller named exactly is taken at once', async () => {
    const bookings = await store();
    const { llm } = scriptedModel([
      (n) => ({
        say: 'Lovely.',
        action: { type: 'select', optionId: idOf(n, 'Wednesday, December 16 at 2:00 PM') },
        facts: WHO,
      }),
    ]);
    const host = hostWith(llm, async () => {
      const session = sessionWith(calendar(), bookings);
      await session.refreshOffers(AbortSignal.timeout(5_000));
      session.heard('Wednesday afternoon?');
      return session;
    });
    const live = await host.begin({ channelSessionRef: 'ch-1', contact, mode: 'screen' });
    const said = await replies(
      live.handler(
        partyTurn('This is Sam Sample from Example Books. Wednesday at 2:00 PM, please.'),
        AbortSignal.timeout(5_000),
      ),
    );
    expect(said.join(' ')).toMatch(/^What email address/);
  });
});

describe('PANT-3423 a held request keeps its time from everybody else', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (closers.length > 0) await closers.pop()?.();
  });

  const WEDNESDAY_NOON = '2026-12-16T12:00:00.000Z';

  async function heldAtNoon() {
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());
    const request = await store.create({
      contactId: '+15550100999',
      eventTypeId: 'google-secondary-30m',
      slotStart: WEDNESDAY_NOON,
      slotEnd: '2026-12-16T12:30:00.000Z',
      state: 'requested',
      attendeeName: 'Another Caller',
      attendeeTimeZone: 'UTC',
      now: new Date(NOW).toISOString(),
    });
    return { store, request };
  }

  async function wednesdayAfternoon(store: BookingStore, slots?: readonly BookingSlot[]): Promise<BookingSession> {
    const session = sessionWith(calendar(slots), store);
    await session.refreshOffers(AbortSignal.timeout(5_000));
    session.heard('Do you have something Wednesday afternoon?');
    await session.refreshOffers(AbortSignal.timeout(5_000));
    session.heard('Do you have something Wednesday afternoon?');
    return session;
  }

  it('is never offered to another caller while it waits for the operator', async () => {
    const { store } = await heldAtNoon();
    expect(await store.heldTimes(new Date(NOW).toISOString())).toEqual([
      { start: WEDNESDAY_NOON, end: '2026-12-16T12:30:00.000Z' },
    ]);
    const session = await wednesdayAfternoon(store);
    const starts = session.offered().map((o) => o.slot.start);
    expect(starts.length).toBeGreaterThan(0);
    expect(starts).not.toContain(WEDNESDAY_NOON);
    for (const start of starts) expect(start.startsWith('2026-12-16')).toBe(true);
  });

  it('comes back when the operator refuses the request', async () => {
    const { store, request } = await heldAtNoon();
    await store.markRefused(request.id, new Date(NOW).toISOString());
    const session = await wednesdayAfternoon(store);
    expect(session.offered().map((o) => o.slot.start)).toContain(WEDNESDAY_NOON);
  });

  it('comes back when the request expires', async () => {
    const { store } = await heldAtNoon();
    expect(await store.expirePast('2026-12-16T12:00:00.000Z')).toBe(1);
    const session = await wednesdayAfternoon(store);
    expect(session.offered().map((o) => o.slot.start)).toContain(WEDNESDAY_NOON);
  });

  it('with every other time taken, says there is none rather than offering the held one', async () => {
    const { store } = await heldAtNoon();
    const session = sessionWith(calendar([slot(WEDNESDAY_NOON)]), store);
    await session.refreshOffers(AbortSignal.timeout(5_000));
    expect(session.offered()).toEqual([]);
    expect(noticeOf(session)).toContain(NO_FREE_TIMES);
  });
});

describe('PANT-3423 times are offered only for a meeting', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (closers.length > 0) await closers.pop()?.();
  });

  it('the notice and the rules say never to offer times for a message or a lost item', async () => {
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());
    const { llm, notices } = scriptedModel([
      () => ({ say: 'I am sorry to hear that. I will let them know. What does the scarf look like?', action: null }),
    ]);
    const host = hostWith(llm, async () => {
      const session = sessionWith(calendar(), store);
      await session.refreshOffers(AbortSignal.timeout(5_000));
      return session;
    });
    const live = await host.begin({ channelSessionRef: 'ch-1', contact, mode: 'screen' });
    const said = await replies(
      live.handler(partyTurn('I left a scarf at your studio yesterday.'), AbortSignal.timeout(5_000)),
    );
    expect(notices[0]).toContain(
      'Offer them only when the caller wants a meeting or asks something a meeting answers, never for a message, a lost or forgotten item',
    );
    expect(said).toEqual(['I am sorry to hear that. I will let them know. What does the scarf look like?']);

    const rules = createScreeningPolicy(baseConfig(), { booking: true }).rules().text;
    expect(rules).toContain('Never offer times for a message, a lost or forgotten item or a question you can answer.');
    expect(rules).toContain('When the caller names a day or part of a day, say up to two listed times that fit');
    expect(rules).toContain('When the caller agrees to one exact time they heard');
  });
});

describe('PANT-3423 a message without a way back gets one more ask', () => {
  const ASK = 'Before I pass this on, what is the best number or email to reach you on?';

  it('asks once more for a number or email, then accepts a no', async () => {
    const { llm } = scriptedModel([
      () => ({ say: 'Of course. What should I pass on, and how can they reach you?', action: null }),
      () => ({
        say: 'Thank you, I will pass that on. Goodbye.',
        action: { type: 'take_message', message: { note: 'The delivery will be a day late.' } },
      }),
      () => ({
        say: 'All right, I will pass it on as it is. Goodbye.',
        action: { type: 'take_message', message: { note: 'The delivery will be a day late.' } },
      }),
    ]);
    const live = await hostWith(llm).begin({ channelSessionRef: 'ch-1', contact, mode: 'screen' });
    await replies(live.handler(partyTurn('Could you leave them a message?'), AbortSignal.timeout(5_000)));
    const asked = await replies(
      live.handler(partyTurn('Tell them the delivery will be a day late.'), AbortSignal.timeout(5_000)),
    );
    expect(asked).toEqual([ASK]);
    const closed = await replies(live.handler(partyTurn('No, they know who I am.'), AbortSignal.timeout(5_000)));
    expect(closed).toEqual(['All right, I will pass it on as it is. Goodbye.']);
  });

  it('does not ask when nobody asked how they can be reached', async () => {
    const { llm } = scriptedModel([
      () => ({
        say: 'Thank you, I will pass that on. Goodbye.',
        action: { type: 'take_message', message: { note: 'The delivery will be a day late.' } },
      }),
    ]);
    const live = await hostWith(llm).begin({ channelSessionRef: 'ch-1', contact, mode: 'screen' });
    const said = await replies(
      live.handler(partyTurn('Tell them the delivery will be a day late.'), AbortSignal.timeout(5_000)),
    );
    expect(said).toEqual(['Thank you, I will pass that on. Goodbye.']);
  });

  it('does not ask again when the message holds a number', async () => {
    const { llm } = scriptedModel([
      () => ({ say: 'Of course. What should I pass on, and how can they reach you?', action: null }),
      () => ({
        say: 'Thank you, I will pass that on. Goodbye.',
        action: {
          type: 'take_message',
          message: { note: 'The delivery will be a day late.', callbackNumber: '+44 20 7946 0123' },
        },
      }),
    ]);
    const live = await hostWith(llm).begin({ channelSessionRef: 'ch-1', contact, mode: 'screen' });
    await replies(live.handler(partyTurn('Could you leave them a message?'), AbortSignal.timeout(5_000)));
    const said = await replies(
      live.handler(
        partyTurn('Tell them the delivery will be a day late, they can call me on +44 20 7946 0123.'),
        AbortSignal.timeout(5_000),
      ),
    );
    expect(said).toEqual(['Thank you, I will pass that on. Goodbye.']);
  });
});
