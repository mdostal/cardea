// PANT-2727 — Given `booking.mode: book` and a way to deliver links, When a caller would rather choose a
// time themselves, Then they get exactly one one-use booking link, sent only to the address they
// confirmed after it was read back to them; the link is never read aloud, and the operator sees it on a
// booking row.
import {
  createConversation,
  createRulesProvider,
  defaultLimits,
  type LlmAdapter,
  type ReplyEvent,
  type Turn,
} from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { type BookingSession, createBookingSession } from '../../src/booking/index.js';
import type { BookingLinkMessage, LinkSender } from '../../src/booking/link.js';
import { LINK_ALREADY_SENT, LINK_NOT_SENT, LINK_SENT, LINK_UNAVAILABLE } from '../../src/booking/link.js';
import { bookingDb } from '../support/booking-store.js';
import { calcomBookingAdapter, fakeCalcomBooking } from '../support/fake-calcom-booking.js';

const NOW = Date.parse('2026-12-14T10:00:00.000Z');
const CONTACT = { contactId: '+13035550123', assurance: 'carrier_attested' } as const;

function partyTurn(text: string): Turn {
  return {
    sessionId: 'sess-link',
    contact: CONTACT,
    modality: 'text',
    parts: [{ type: 'text', text, origin: 'party' }],
  };
}

type Decision = { say: string; action: unknown; facts?: Record<string, string | null> };

function scriptedLlm(decisions: Decision[]): LlmAdapter {
  let idx = 0;
  return {
    id: 'llm.scripted',
    async generate<T>() {
      const next = decisions[idx++] ?? { say: 'Okay.', action: null, facts: {} };
      return {
        value: { facts: {}, ...next } as T,
        usage: { inputTokens: 10, outputTokens: 10 },
        finishReason: 'stop',
        model: 'scripted',
      };
    },
  };
}

function recordingSender(fail = false): LinkSender & { sent: BookingLinkMessage[] } {
  const sent: BookingLinkMessage[] = [];
  return {
    sent,
    async send(message) {
      if (fail) throw new Error('mail is down');
      sent.push(message);
    },
  };
}

async function say(conv: Awaited<ReturnType<typeof createConversation>>, text: string): Promise<string> {
  const texts: string[] = [];
  for await (const ev of conv.handler(partyTurn(text), AbortSignal.timeout(5_000)) as AsyncIterable<ReplyEvent>) {
    if (ev.type === 'reply') texts.push(ev.reply.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''));
  }
  return texts.join(' ');
}

const LINK = { type: 'send_link' } as const;

describe('PANT-2727 booking link on a call', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (closers.length > 0) await closers.pop()!();
  });

  async function setup(opts: { mode?: 'book' | 'hold'; sender?: LinkSender; decisions: Decision[] }) {
    const server = await fakeCalcomBooking(['2026-12-15T10:00:00.000Z', '2026-12-15T14:00:00.000Z']);
    closers.push(() => server.close());
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());
    const booking: BookingSession = createBookingSession({
      adapter: calcomBookingAdapter(server),
      store,
      settings: { mode: opts.mode ?? 'book', event_type: '101', days_ahead: 14, daily_limit: 10, time_zone: 'UTC' },
      contact: CONTACT,
      now: () => NOW,
      ...(opts.sender ? { linkSender: opts.sender } : {}),
    });
    await booking.refreshOffers(AbortSignal.timeout(5_000));
    const conv = await createConversation(
      {
        rules: createRulesProvider({ shipped: 'Offer free times and book when the caller chooses one.' }).rules(),
        // A call of several turns: the per-call cost budget is not what this test is about.
        limits: { ...defaultLimits, maxCostUnits: 10_000 },
        llm: scriptedLlm(opts.decisions),
        guard: booking.wrapGuard((ev) => ev),
        clock: { now: () => NOW },
        allowedTargets: [],
        allowedOptions: () => booking.allowedOptions(),
        onSelect: (id, state) => booking.onSelect(id, state),
        onSendLink: (state) => booking.onSendLink(state),
        // As the channel host does: the booking session hears the caller's line before the model runs.
        context: async (turn) => {
          booking.heard(turn.parts.map((p) => (p.type === 'text' && p.origin === 'party' ? p.text : '')).join(' '));
          return booking.contextParts();
        },
        scriptedLines: { apology: 'Sorry.', limit: 'Limit.', refusal: 'Refused.', handoff: 'Message.' },
      },
      { sessionId: 'sess-link', contact: CONTACT },
    );
    return { server, store, booking, conv };
  }

  it('a caller who would rather pick gets exactly one link, sent to the read-back address', async () => {
    const sender = recordingSender();
    const { server, store, booking, conv } = await setup({
      sender,
      decisions: [
        { say: 'Sending a link.', action: LINK, facts: { name: 'Alex Example', email: 'alex@example.com' } },
        { say: 'Sending a link.', action: LINK },
        { say: 'Sending another.', action: LINK },
      ],
    });
    expect(booking.contextParts()[0]?.type).toBe('text');

    const first = await say(conv, 'I would rather pick a time myself. My email is alex@example.com.');
    expect(first).toContain('a l e x at e x a m p l e dot c o m');
    expect(server.state.links).toHaveLength(0);
    expect(sender.sent).toHaveLength(0);

    const second = await say(conv, 'Yes, that is right.');
    expect(second).toBe(LINK_SENT);
    expect(second).not.toContain('http');
    expect(server.state.links).toHaveLength(1);
    expect(sender.sent).toEqual([
      expect.objectContaining({ to: 'alex@example.com', url: server.state.links[0]!.bookingUrl, name: 'Alex Example' }),
    ]);

    const third = await say(conv, 'Could you send me another one?');
    expect(third).toBe(LINK_ALREADY_SENT);
    expect(server.state.links).toHaveLength(1);
    expect(sender.sent).toHaveLength(1);

    const rows = await store.list();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      state: 'link_sent',
      attendeeEmail: 'alex@example.com',
      linkUrl: server.state.links[0]!.bookingUrl,
    });
    expect(rows[0]!.linkExpiresAt).toBe('2026-12-16T10:00:00.000Z');
    expect(server.state.bookings.size).toBe(0);
  });

  it('never sends a link to an address the caller did not confirm', async () => {
    const sender = recordingSender();
    const { server, store, conv } = await setup({
      sender,
      decisions: [
        { say: 'Sending a link.', action: LINK, facts: { name: 'Alex Example', email: 'alx@example.com' } },
        { say: 'Sending a link.', action: LINK },
        { say: 'Sending a link.', action: LINK, facts: { email: 'alex@example.com' } },
        { say: 'Sending a link.', action: LINK },
      ],
    });

    expect(await say(conv, 'Just send me a link, it is alx@example.com.')).toContain('a l x at');
    // A no leaves no address: the caller is asked again and nothing is sent.
    const afterNo = await say(conv, 'No, that is wrong.');
    expect(afterNo).not.toBe(LINK_SENT);
    expect(server.state.links).toHaveLength(0);
    expect(sender.sent).toHaveLength(0);

    expect(await say(conv, 'It is alex@example.com.')).toContain('a l e x at');
    expect(sender.sent).toHaveLength(0);
    expect(await say(conv, 'Yes.')).toBe(LINK_SENT);

    expect(sender.sent.map((m) => m.to)).toEqual(['alex@example.com']);
    expect(server.state.links).toHaveLength(1);
    expect((await store.list()).map((r) => r.attendeeEmail)).toEqual(['alex@example.com']);
  });

  it('a link that could not be delivered is told truthfully and recorded for the operator', async () => {
    const { server, store, conv } = await setup({
      sender: recordingSender(true),
      decisions: [
        { say: 'Sending a link.', action: LINK, facts: { name: 'Alex Example', email: 'alex@example.com' } },
        { say: 'Sending a link.', action: LINK },
      ],
    });
    await say(conv, 'Send me a link to alex@example.com please.');
    expect(await say(conv, 'Yes.')).toBe(LINK_NOT_SENT);
    expect(server.state.links).toHaveLength(1);
    const rows = await store.list();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: 'link_failed', linkUrl: server.state.links[0]!.bookingUrl });
  });

  it.each([
    ['hold mode', { mode: 'hold' as const, sender: recordingSender() }],
    ['no way to deliver links', { mode: 'book' as const }],
  ])('offers no link with %s', async (_label, opts) => {
    const { server, store, booking, conv } = await setup({
      ...opts,
      decisions: [{ say: 'Sending a link.', action: LINK, facts: { name: 'Alex Example', email: 'alex@example.com' } }],
    });
    const notice = booking
      .contextParts()
      .map((p) => (p.type === 'text' ? p.text : ''))
      .join('');
    expect(notice).not.toContain('send_link');
    expect(await say(conv, 'I would rather pick myself, alex@example.com.')).toBe(LINK_UNAVAILABLE);
    expect(server.state.links).toHaveLength(0);
    expect(await store.list()).toHaveLength(0);
  });
});
