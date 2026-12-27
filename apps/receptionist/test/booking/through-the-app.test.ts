// Booking through the receptionist as `cardea start` builds it: the stored settings, the resolver, the
// real host, engine, gate and guard, and the operator's side in its own process (D4.14, D4.15, D4.16).
// Only the model, the provider and the clock are fakes. Nothing here hands the session a fact: what it
// books with is what the caller said and the model noted under the keys it was given.
import { firstNumberLimits, type LlmAdapter, type LlmRequest, type TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { NO_EVENT_TYPE } from '../../src/booking/index.js';
import type { BookingLinkMessage, LinkSender } from '../../src/booking/link.js';
import { storedSettings } from '../../src/cli/services.js';
import type { BookingAdapter } from '../../src/contracts/booking.js';
import { BookingError } from '../../src/contracts/booking.js';
import type { HomeRuntime } from '../../src/core/adapters.js';
import { createBookingServices } from '../../src/core/booking.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { machineTimeZone } from '../../src/meetings/chat/time.js';
import { partyTurn } from '../calls/support.js';
import { channelsHome } from '../channels/harness.js';
import { baseInput } from '../screening/fixtures.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { calcomBookingAdapter, fakeCalcomBooking } from '../support/fake-calcom-booking.js';
import { fakeGoogle } from '../support/fake-google-booking.js';
import { runTurn } from '../support/record-events.js';

const NOW = Date.parse('2026-12-14T10:00:00.000Z');
const TEN = '2026-12-15T10:00:00.000Z';
const CALLER = { contactId: 'ct_aaaaaaaaaaaaaaaaaaaaaaaa', assurance: 'carrier_attested' } as const;

type Note = Partial<Record<'name' | 'company' | 'email', string>>;
/** What the model answers to one line of the caller: what it noted, and whether it picks the first time. */
interface Step {
  caller: string;
  note?: Note;
  pick?: boolean;
  link?: boolean;
  say?: string;
  /** The model's reply names the first offered time (PANT-3423: a time is taken only once the caller heard it). */
  offer?: boolean;
}

/** The label of the first offered time in a model request's notices, if any. */
function firstOffer(req: LlmRequest<TurnDecision>): string | undefined {
  const notices = req.input.context.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
  return /- slot-1: (.+)/.exec(notices)?.[1];
}

async function receptionist(
  mode: 'hold' | 'book' | undefined,
  given: BookingAdapter,
  options: { sender?: LinkSender; eventType?: string | null } = {},
) {
  // The call waits until the times have been fetched, not a fixed time, so a loaded machine does not
  // start the caller's turns before the offer exists.
  let fetched = 0;
  const adapter: BookingAdapter = {
    ...given,
    slots: async (...args: Parameters<BookingAdapter['slots']>) => {
      try {
        return await given.slots(...args);
      } finally {
        fetched += 1;
      }
    },
  };
  const h = await channelsHome([]);
  onCleanup(() => h.close());
  const { operatorSegments: _segments, ...screening } = baseInput();
  await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });
  const settings = {
    'recording.audio_default': 'false',
    ...(mode ? { 'booking.mode': mode } : {}),
    // `null`: no meeting type is chosen (PANT-3418).
    ...(options.eventType === null ? {} : { 'booking.event_type': options.eventType ?? '101' }),
  };
  for (const [key, value] of Object.entries(settings)) {
    const set = await h.run(['settings', 'set', 'studio', key, value], h.person);
    if (set.err !== '') throw new Error(set.err);
  }
  const opened = h.mechanism.open(h.home);
  onCleanup(() => opened.close());
  const runtime = {
    ...opened,
    resolver: {
      ...opened.resolver,
      get: async (name: string, capability: string) =>
        capability === 'booking'
          ? { ok: true, instance: adapter }
          : capability === 'email' && options.sender
            ? { ok: true, instance: options.sender }
            : opened.resolver.get(name as never, capability as never),
    },
  } as unknown as HomeRuntime;

  let decide: (req: LlmRequest<TurnDecision>) => unknown = () => ({ say: 'Yes?', action: null });
  const asked: LlmRequest<TurnDecision>[] = [];
  const llm: LlmAdapter = {
    id: 'llm.test',
    async generate<T>(req: LlmRequest<T>) {
      asked.push(req as never);
      // Like a real adapter: an answer is read with the schema, which drops a fact nobody asked for.
      const after = [{ summary: 'They called.' }, { changes: [] }].find((one) => req.schema.safeParse(one).success);
      // A turn also says whether the caller is pitching (the seller limits): never here.
      const decided = after ?? (decide(req as never) as object);
      const value = req.schema.parse(
        after ??
          [decided, { ...decided, pitch: false }, { ...decided, brings: 'work' }].find(
            (one) => req.schema.safeParse(one).success,
          ) ??
          decided,
      );
      return { value, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'test' };
    },
  };
  const app = await openReceptionistRuntime({
    home: h.home,
    slug: slug('studio'),
    runtime,
    registry: h.mechanism.registry,
    settings: storedSettings,
    path: { channelId: 'channel.phone-twilio', runtimeId: 'test', runtimeAudioRecording: false },
    limits: firstNumberLimits,
    clock: { now: () => NOW },
    llm,
    warn: () => {},
  });
  onCleanup(() => app.close());
  const services = createBookingServices({
    open: () => ({ ...runtime, close: async () => {} }) as never,
    now: () => NOW,
  });

  return {
    asked,
    list: () => services.list(h.home, 'studio'),
    cannotBook: () => services.cannotBook?.(h.home, 'studio'),
    approve: (id: string, email?: string) => services.approve(h.home, 'studio', id, email),
    refuse: (id: string) => services.refuse(h.home, 'studio', id),
    begin: () => app.host.begin({ channelSessionRef: 'line-1', contact: CALLER }),
    async call(steps: readonly Step[], waitForTimes = true): Promise<string[]> {
      const live = await app.host.begin({ channelSessionRef: 'line-1', contact: CALLER });
      // The greeting: the times arrive meanwhile.
      for (const until = Date.now() + 20_000; waitForTimes && fetched === 0 && Date.now() < until; ) {
        await new Promise((done) => setTimeout(done, 10));
      }
      await new Promise((done) => setTimeout(done, 20));
      const said: string[] = [];
      for (const step of steps) {
        decide = (req) => ({
          say:
            step.say ??
            (step.offer && firstOffer(req) !== undefined
              ? `I have ${firstOffer(req)}. Does that suit you?`
              : 'One moment.'),
          action: step.link ? { type: 'send_link' } : step.pick ? { type: 'select', optionId: 'slot-1' } : null,
          facts: { ...step.note },
        });
        const events = await runTurn(live.handler, partyTurn(live.sessionId, CALLER, step.caller));
        said.push(
          events
            .flatMap((event) => (event.type === 'reply' ? event.reply.parts : []))
            .map((part) => (part.type === 'text' ? part.text : ''))
            .join(''),
        );
      }
      await live.finish({ by: 'caller_hung_up' });
      return said;
    },
  };
}

async function provider(slots = [TEN, '2026-12-16T11:00:00.000Z']) {
  const server = await fakeCalcomBooking(slots);
  onCleanup(() => server.close());
  return { server, adapter: calcomBookingAdapter(server) };
}

const WHO: Step = {
  caller: 'This is Alex Example from Example Retail. Can I come by?',
  note: { name: 'Alex Example', company: 'Example Retail' },
  offer: true,
};
const PICK: Step = { caller: 'The first one, please.', pick: true };
const ADDRESS: Step = {
  caller: 'alex at example dot com',
  note: { email: 'alex at example dot com' },
  pick: true,
};

describe('booking through the app', () => {
  it('sends one private link to the address read back and confirmed on the phone', async () => {
    const { server, adapter } = await provider();
    const sent: BookingLinkMessage[] = [];
    const r = await receptionist('book', adapter, {
      sender: {
        async send(message) {
          sent.push(message);
        },
      },
    });
    const said = await r.call([
      WHO,
      { caller: 'Send a link to pat at example dot com', note: { email: 'pat@example.com' }, link: true },
      { caller: 'No.', link: true },
      { caller: ADDRESS.caller, note: { email: 'alex at example dot com' }, link: true },
      { caller: 'Yes.', link: true },
      { caller: 'Can you send it again?', link: true },
    ]);
    expect(said[3]).toContain('a l e x at e x a m p l e dot c o m');
    expect(said[4]).toContain('I have sent a booking link');
    expect(said[5]).toContain('already sent');
    expect(server.state.links).toHaveLength(1);
    const url = server.state.links[0]?.bookingUrl;
    expect(sent).toMatchObject([{ to: 'alex@example.com', url }]);
    expect(JSON.stringify([said, r.asked])).not.toContain(url);
    expect(await r.list()).toMatchObject([{ state: 'link_sent', attendeeEmail: 'alex@example.com' }]);
  });

  it('the phone default invites the confirmed caller to one Google Meet only after approval', async () => {
    const { adapter, calls } = fakeGoogle();
    const r = await receptionist(undefined, adapter, { eventType: 'google-secondary-30m' });
    const inserts = () => calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/events'));
    await r.call([WHO, PICK, ADDRESS, { caller: 'Yes.', pick: true }]);
    const [request] = await r.list();
    expect(request).toMatchObject({ state: 'requested', attendeeEmail: 'alex@example.com' });
    expect(inserts()).toHaveLength(0);
    const id = request?.id ?? '';
    expect(await r.approve(id)).toMatchObject({
      ok: true,
      booking: { state: 'booked', meetingUrl: 'https://meet.google.com/abc-defg-hij' },
    });
    expect(await r.approve(id)).toMatchObject({ ok: false });
    expect(inserts()).toHaveLength(1);
    const [invite] = inserts();
    expect(invite?.url.searchParams.get('sendUpdates')).toBe('all');
    expect(invite?.url.searchParams.get('conferenceDataVersion')).toBe('1');
    expect(invite?.body).toMatchObject({
      attendees: [{ email: 'alex@example.com' }],
      conferenceData: { createRequest: { conferenceSolutionKey: { type: 'hangoutsMeet' } } },
    });
  });

  it('PANT-3418: Google booking with no meeting type chosen uses its one type and books', async () => {
    const { adapter } = fakeGoogle();
    const r = await receptionist(undefined, adapter, { eventType: null });
    await r.call([WHO, PICK, ADDRESS, { caller: 'Yes.', pick: true }]);
    expect(await r.list()).toMatchObject([{ state: 'requested', attendeeEmail: 'alex@example.com' }]);
    expect(await r.cannotBook()).toBeNull();
  });

  it('PANT-3418: Cal.com with no meeting type chosen offers no times', async () => {
    const { server, adapter } = await provider();
    const r = await receptionist('book', adapter, { eventType: null });
    await r.call([WHO], false);
    const notices = JSON.stringify(r.asked.map((req) => req.input.context));
    expect(notices).not.toContain('Available appointment times');
    expect(await r.list()).toEqual([]);
    expect(server.state.bookings.size).toBe(0);
    // The app says so (booking.list `cannot_book`).
    expect(await r.cannotBook()).toBe(NO_EVENT_TYPE);
  });

  it('PANT-3418: with a meeting type chosen, the app does not say it cannot book', async () => {
    const { adapter } = await provider();
    const r = await receptionist('book', adapter);
    expect(await r.cannotBook()).toBeNull();
  });

  it('D4.14: a caller picks a time, says an address, confirms it, and is booked', async () => {
    const { server, adapter } = await provider();
    const r = await receptionist('book', adapter);
    const said = await r.call([WHO, PICK, ADDRESS, { caller: 'Yes, that is right.', pick: true }]);
    expect(said[1]).toContain('What email address should I use');
    expect(said[2]).toContain('a l e x at e x a m p l e dot c o m');
    expect(said[3]).toContain('You are booked for Tuesday, December 15');
    const [booked, ...more] = [...server.state.bookings.values()];
    expect(more).toEqual([]);
    expect(booked?.attendee).toEqual({ name: 'Alex Example', email: 'alex@example.com', timeZone: machineTimeZone() });
    expect((await r.list()).map(({ state }) => state)).toEqual(['booked']);
  });

  it('an address the caller turned down is never used, whatever the model does', async () => {
    const { server, adapter } = await provider();
    const r = await receptionist('book', adapter);
    const said = await r.call([
      WHO,
      PICK,
      ADDRESS,
      { caller: 'No, that is wrong.', pick: true }, // The model picks again as if it had been a yes.
      { caller: 'It is alex.b at example dot com', note: { email: 'alex.b@example.com' }, pick: true },
      { caller: 'Hm, what did you say?', pick: true },
      { caller: 'Correct.', pick: true },
    ]);
    expect(said[3]).not.toContain('booked');
    expect(said[5]).toContain('a l e x dot b at'); // Neither yes nor no: it is read again.
    expect([...server.state.bookings.values()].map(({ attendee }) => attendee.email)).toEqual(['alex.b@example.com']);
  });

  it('without an address the time is held, and the operator books it with one', async () => {
    const { server, adapter } = await provider();
    const r = await receptionist('book', adapter);
    const said = await r.call([WHO, PICK, { caller: 'I do not have one.', pick: true }]);
    expect(said[2]).toContain('I have requested Tuesday, December 15');
    const [held] = await r.list();
    expect(held).toMatchObject({ state: 'requested', attendeeName: 'Alex Example', attendeeEmail: null });
    expect(server.state.bookings.size).toBe(0);

    expect(await r.approve(held?.id ?? '')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('no email address'),
    });
    expect(await r.approve(held?.id ?? '', 'alex@example.com')).toMatchObject({ ok: true });
    expect(server.state.bookings.size).toBe(1);
  });

  it('D4.16: in hold mode nothing is booked until the operator approves', async () => {
    const { server, adapter } = await provider();
    const r = await receptionist('hold', adapter);
    await r.call([WHO, PICK, ADDRESS, { caller: 'Yes.', pick: true }]);
    expect(server.state.bookings.size).toBe(0);
    const [held] = await r.list();
    expect(held).toMatchObject({ state: 'requested', attendeeEmail: 'alex@example.com' });
    const both = await Promise.all([r.approve(held?.id ?? ''), r.approve(held?.id ?? '')]);
    expect(both.filter(({ ok }) => ok)).toHaveLength(1);
    expect(server.state.bookings.size).toBe(1);
  });

  it('a caller who answered no required question books nothing', async () => {
    const { server, adapter } = await provider();
    const r = await receptionist('book', adapter);
    const said = await r.call([PICK]);
    expect(said[0]).toBe('May I have your name?');
    expect(await r.list()).toEqual([]);
    expect(server.state.bookings.size).toBe(0);
  });

  it('the caller is answered at once when the provider does not answer', async () => {
    const { adapter } = await provider();
    const silent = { ...adapter, slots: () => new Promise<never>(() => {}) };
    const r = await receptionist('book', silent);
    // Only the opening line is timed, not building the provider and the receptionist above, so a busy
    // machine does not fail this test. Waiting for the times (which never come) would hit this bound.
    let bound: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<never>((_, reject) => {
      bound = setTimeout(() => reject(new Error('the opening line waited for the booking provider')), 4_000);
    });
    const live = await Promise.race([r.begin(), waited]).finally(() => clearTimeout(bound));
    expect(live.openingLine).toContain('Example Studio');
    await live.finish({ by: 'caller_hung_up' });
    expect(await r.call([WHO], false)).toEqual(['One moment.']);
  }, 60_000);

  it.each(['book', 'approve'] as const)(
    'a provider that may have booked is not asked a second time (%s)',
    async (where) => {
      const { adapter } = await provider();
      let asked = 0;
      const unsure: BookingAdapter = {
        ...adapter,
        async book() {
          asked += 1;
          throw new BookingError('timeout');
        },
      };
      const r = await receptionist(where === 'book' ? 'book' : 'hold', unsure);
      const said = await r.call([WHO, PICK, ADDRESS, { caller: 'Yes.', pick: true }]);
      expect(said[3]).toContain('I have requested');
      const [held] = await r.list();
      const id = held?.id ?? '';
      if (where === 'approve') expect(await r.approve(id)).toMatchObject({ ok: false });
      expect(await r.approve(id)).toMatchObject({ ok: false, reason: expect.stringContaining('not known whether') });
      expect(asked).toBe(1);
      expect((await r.list())[0]?.state).toBe('booking');
    },
  );
});
