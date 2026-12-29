// S11.16 on Plivo (PANT-3090): a fit caller whose forward nobody takes is told so on a new stream that
// can only take a message; the call's one outcome is `message_taken` why `forward_failed`, and
// `cardea messages list` shows it. A caller who is gone by then is not streamed back.
import { createHmac, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { TurnDecision } from '@cardea/conversation';
import { afterEach, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { bookingCalcomDescriptor } from '../../src/adapters/booking/calcom/descriptor.js';
import * as speech from '../../src/adapters/channel/phone-plivo/media.js';
import { fixtureDecisions } from '../adapters/phone/helpers.js';
import {
  calcomBookingAdapter,
  type FakeCalcomBookingServer,
  fakeCalcomBooking,
} from '../support/fake-calcom-booking.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import { carrier, PLIVO_NUMBER, plivoAnswers, wsHeaders } from '../support/fake-plivo.js';
import { CARRIER_TOKEN, FORWARD_NUMBER, fakeInstall, SLUG } from '../support/fake-providers.js';
import { fakeDeepgramStt } from '../support/fake-stt.js';

afterEach(() => {
  vi.restoreAllMocks();
});

const CALLER_LINES = [
  'Hello, my name is Riley Sample.',
  'I am calling from Example Publishing, on 512 555 0177 ext. 4417.',
  'We have a book design project starting next month.',
];
const MESSAGE_LINE = 'Please ask them to call me back about the book project.';
const TAKES_MESSAGE: TurnDecision = {
  say: 'Thank you, I will pass that on. Goodbye.',
  action: { type: 'take_message', message: { callerName: 'Riley Sample', reason: 'book design project' } },
  facts: { name: 'Riley Sample', company: 'Example Publishing', reason: 'book design project next month' },
};

interface CallRow {
  outcome: { kind: string; why?: string; reached?: string };
  number_check: string | null;
}

/** A started Plivo install, one call screened up to its forward, and the dial Cardea answers with. */
async function screenedToForward(
  run: (call: Awaited<ReturnType<typeof setUp>>) => Promise<void>,
  after: { says: string[]; decides: TurnDecision[]; calendar?: FakeCalcomBookingServer } = {
    says: [MESSAGE_LINE],
    decides: [TAKES_MESSAGE],
  },
) {
  const fake = carrier();
  const { calendar } = after;
  const lines = [...CALLER_LINES, ...after.says];
  // Callers are heard by `stt.deepgram`, which the wizard sets up on a Plivo line (PANT-2932).
  const ears = fakeDeepgramStt(() => lines.shift());
  const h = fakeInstall({
    adapters: [
      ears.adapter,
      ...(calendar === undefined
        ? []
        : [{ ...bookingCalcomDescriptor(), create: async () => calcomBookingAdapter(calendar) }]),
    ],
  });
  const sockets: WebSocket[] = [];
  vi.spyOn(speech, 'deepgram').mockImplementation(() => ({
    listen() {
      throw new Error('the line listens through its stt adapter');
    },
    async speak() {
      return Buffer.from([1, 2, 3]);
    },
  }));
  async function setUp() {
    const booking =
      calendar === undefined
        ? {}
        : {
            'adapters.booking': 'booking.calcom',
            'booking.calcom.API_KEY_FILE': join(h.scratch, 'speech.key'),
            'booking.time_zone': 'America/Chicago',
            'booking.event_type': '101',
          };
    expect((await h.run(['init', '--answers', plivoAnswers(h, booking)])).err).toBe('');
    expect((await h.run(['start'])).err).toBe('');
    const hooks = new URL(fake.application().answer_url ?? '').pathname.replace(/\/voice$/, '');
    const local = h.started[0]?.publicUrl ?? '';
    const transport = loopbackTransport(local);
    const id = randomUUID();
    const post = (suffix: string, more: Record<string, string> = {}) => {
      const params = new URLSearchParams({ CallUUID: id, To: PLIVO_NUMBER, From: '14155550123', ...more });
      params.sort();
      const path = `${hooks}/${suffix}`;
      const canonical = `${TEST_PUBLIC_URL + path}?${[...params].flat().join('')}.nonce`;
      return transport.post({
        path,
        pathSuffix: suffix,
        query: '',
        body: params.toString(),
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-plivo-signature-v3': createHmac('sha256', CARRIER_TOKEN).update(canonical).digest('base64'),
          'x-plivo-signature-v3-nonce': 'nonce',
        },
      });
    };
    /** Opens the stream an answer names and says `turns` lines into it; resolves once Cardea closes it. */
    const stream = async (body: string, turns: number, hangsUp = false) => {
      const ticket = body.match(/extraHeaders="([^"]+)"/)?.[1];
      const path = new URL(body.match(/>(wss:[^<]+)/)?.[1] ?? '').pathname;
      const streamId = randomUUID();
      const socket = new WebSocket(local.replace(/^http/, 'ws') + path, { headers: wsHeaders(path) });
      sockets.push(socket);
      let heard = 0;
      socket.on('message', (data) => {
        const message = JSON.parse(data.toString());
        if (message.event === 'playAudio') heard++;
        if (message.event === 'checkpoint')
          socket.send(JSON.stringify({ event: 'playedStream', streamId, name: message.name }));
      });
      await waitFor(() => socket.readyState === WebSocket.OPEN);
      socket.send(JSON.stringify({ event: 'start', start: { callId: id, streamId }, extra_headers: ticket }));
      for (let n = 0; n < turns; n++) {
        const before = heard;
        socket.send(JSON.stringify({ event: 'media', streamId, media: { track: 'inbound', payload: 'AQID' } }));
        await waitFor(() => heard > before);
      }
      if (hangsUp) socket.close();
      await waitFor(() => socket.readyState === WebSocket.CLOSED);
      return ticket;
    };
    /** The calls `cardea calls list` shows once `count` of them are stored. */
    const stored = async (count: number) => {
      let calls: CallRow[] = [];
      for (let attempt = 0; attempt < 100 && calls.length < count; attempt++) {
        calls = JSON.parse((await h.run(['calls', 'list', SLUG, '--json'])).out).calls as CallRow[];
        if (calls.length < count) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return calls;
    };
    h.script(
      [...(await fixtureDecisions('fit-forward.convo.yaml')), ...after.decides].map((d) =>
        d.action?.type === 'forward' ? { ...d, action: { ...d.action, targetId: 'operator' } } : d,
      ),
    );
    // The network did not verify the number: the call is still screened, and the record says so (PANT-3622).
    const answer = await post('voice', { STIRVerification: 'Not Verified' });
    const ticket = await stream(answer.body, CALLER_LINES.length);
    const dial = await post('action');
    expect(dial.body).toContain(`<Number>${FORWARD_NUMBER}</Number>`);
    return { h, post, stream, stored, ticket, close: () => transport.close() };
  }
  try {
    const call = await setUp();
    await run(call);
    call.close();
  } finally {
    for (const socket of sockets) socket.terminate();
    await h.close();
  }
}

it('an unanswered forward tells the caller, takes a message and lists it (S11.16)', async () => {
  await screenedToForward(async ({ h, post, stream, stored, ticket }) => {
    const result = await post('result', { DialStatus: 'no-answer', CallStatus: 'in-progress' });
    expect(result.status).toBe(200);
    expect(result.body).toContain('could not take your call just now. I can take a message instead.');
    expect(result.body).not.toContain('<Hangup');
    const again = await stream(result.body, 1);
    expect(again).not.toBe(ticket);
    const calls = await stored(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.outcome).toMatchObject({ kind: 'message_taken', why: 'forward_failed' });
    expect(calls[0]?.number_check).toBe('not_verified');
    const messages = JSON.parse((await h.run(['messages', 'list', SLUG, '--json'])).out).messages as {
      caller_name: string | null;
      callback_number: string | null;
    }[];
    expect(messages).toHaveLength(1);
    expect(messages[0]?.caller_name).toBe('Riley Sample');
    // Said before the put-through, and not asked for again.
    expect(messages[0]?.callback_number).toBe('512 555 0177 ext. 4417');
    // The stream that took the message is over: the redirect after it ends the call.
    expect((await post('action')).body).toContain('<Hangup/>');
  });
});

it('a caller who gives the details and hangs up at once has left a message all the same (PANT-4102)', async () => {
  const words = 'Have them call me on 512 555 0148 extension 4417. Bye!';
  await screenedToForward(
    async ({ h, post, stream, stored }) => {
      const result = await post('result', { DialStatus: 'no-answer', CallStatus: 'in-progress' });
      await stream(result.body, 1, true);
      expect((await stored(1))[0]?.outcome).toMatchObject({ kind: 'message_taken', why: 'forward_failed' });
      const { messages } = JSON.parse((await h.run(['messages', 'list', SLUG, '--json'])).out);
      expect(messages).toHaveLength(1);
      expect(messages[0].caller_name).toBe('Riley Sample');
      expect(messages[0].callback_number).toBe('512 555 0148 extension 4417');
      expect(JSON.stringify(messages[0])).toContain('Example Publishing. They hung up after saying: Have them call me');
      expect(JSON.stringify(messages[0])).toContain('512 555 0148 extension 4417');
    },
    { says: [words], decides: [{ say: 'Thank you. Is there anything else?', action: null, facts: {} }] },
  );
});

it('a caller who only declines before hanging up has left no message (PANT-4102)', async () => {
  await screenedToForward(
    async ({ h, post, stream, stored }) => {
      const result = await post('result', { DialStatus: 'no-answer', CallStatus: 'in-progress' });
      await stream(result.body, 1, true);
      expect((await stored(1))[0]?.outcome.kind).toBe('ended');
      expect(JSON.parse((await h.run(['messages', 'list', SLUG, '--json'])).out).messages).toEqual([]);
    },
    { says: ['No thanks, bye.'], decides: [{ say: 'Is there anything else?', action: null, facts: {} }] },
  );
});

it('with booking on, the caller is offered a time and picks one without saying again who they are (PANT-3738)', async () => {
  const at = new Date(Date.now() + 5 * 86_400_000);
  at.setUTCHours(18, 0, 0, 0);
  const calendar = await fakeCalcomBooking([at.toISOString()]);
  const picks: TurnDecision = { say: 'One moment.', action: { type: 'select', optionId: 'slot-1' }, facts: {} };
  try {
    await screenedToForward(
      async ({ h, post, stream, stored }) => {
        const result = await post('result', { DialStatus: 'no-answer', CallStatus: 'in-progress' });
        expect(result.body).toContain('I can find a time for you to talk, or take a message. Which would you like?');
        await stream(result.body, 4);
        // Recorded like any call that ended with a time: the request waits for the operator.
        expect((await stored(1))[0]?.outcome).toEqual({ kind: 'ended', why: 'completed' });
        expect(JSON.parse((await h.run(['booking', 'list', SLUG, '--json'])).out).bookings).toMatchObject([
          {
            state: 'requested',
            slot_start: at.toISOString(),
            attendee_name: 'Riley Sample',
            note: 'book design project next month',
          },
        ]);
        // The caller's own words from before are given to the model again, as data.
        const asked = h.asked.map(({ input }) => JSON.stringify(input));
        expect(asked.filter((one) => one.includes('Stated by the caller earlier on this call'))).toHaveLength(4);
      },
      {
        says: [
          'A time, please.',
          'The first one.',
          'Yes, that one.',
          'I would rather not give an address.',
          MESSAGE_LINE,
        ],
        decides: [{ say: 'I have one time free. Does that suit you?', action: null, facts: {} }, picks, picks, picks],
        calendar,
      },
    );
  } finally {
    await calendar.close();
  }
});

it('a caller who is gone when the forward fails is not streamed back', async () => {
  await screenedToForward(async ({ h, post, stored }) => {
    const result = await post('result', { DialStatus: 'no-answer', CallStatus: 'completed' });
    expect(result.body).toContain('<Hangup/>');
    expect(result.body).not.toContain('<Stream');
    const calls = await stored(1);
    expect(calls[0]?.outcome.kind).not.toBe('message_taken');
    expect(JSON.parse((await h.run(['messages', 'list', SLUG, '--json'])).out).messages).toEqual([]);
  });
});

it('voicemail that took the dial is not a put-through: the caller is asked for a message (PANT-3653)', async () => {
  await screenedToForward(async ({ post, stream, stored }) => {
    for (const DialAction of ['answer', 'hangup']) expect((await post('dial', { DialAction })).status).toBe(200);
    const result = await post('result', { DialStatus: 'completed', CallStatus: 'in-progress' });
    expect(result.body).toContain('could not take your call just now. I can take a message instead.');
    await stream(result.body, 1);
    const calls = await stored(1);
    expect(calls[0]?.outcome).toMatchObject({ kind: 'message_taken', why: 'forward_failed' });
  });
});

it('a forward the operator accepted with 1 is recorded as put through (PANT-3653)', async () => {
  await screenedToForward(async ({ post, stored }) => {
    for (const DialAction of ['answer', 'connected', 'hangup'])
      expect((await post('dial', { DialAction })).status).toBe(200);
    expect((await post('result', { DialStatus: 'completed', CallStatus: 'in-progress' })).body).toContain('<Hangup/>');
    const calls = await stored(1);
    expect(calls[0]?.outcome).toMatchObject({ kind: 'forwarded', reached: 'yes' });
  });
});
