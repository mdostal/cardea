// S11.16 on Plivo (PANT-3090, PANT-4151): the operator is rung on a call of its own while the caller stays on the
// stream. When nobody takes it the caller is told so on that same stream and can only leave a message; the call's one
// outcome is `message_taken` why `forward_failed`, and `cardea messages list` shows it.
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
  'We have another phase of our current book design project, starting next month.',
];
const MESSAGE_LINE = 'Please ask them to call me back about the book project.';
const TAKES_MESSAGE: TurnDecision = {
  say: 'Thank you, I will pass that on. Goodbye.',
  action: { type: 'take_message', message: { callerName: 'Riley Sample', reason: 'book design project' } },
  facts: { name: 'Riley Sample', company: 'Example Publishing', reason: 'book design project next month' },
};

interface CallRow {
  id: string;
  outcome: { kind: string; why?: string; reached?: string };
  number_check: string | null;
}

/** A started Plivo install, one call screened up to its forward, with the operator's phone ringing. */
async function screenedToForward(
  run: (call: Awaited<ReturnType<typeof setUp>>) => Promise<void>,
  after: { says: string[]; decides: TurnDecision[]; calendar?: FakeCalcomBookingServer; recorded?: boolean } = {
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
    expect(
      (
        await h.run([
          'init',
          '--answers',
          plivoAnswers(h, { ...booking, ...(after.recorded ? { 'recording.audio_default': true } : {}) }),
        ])
      ).err,
    ).toBe('');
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
    /** Opens the stream an answer names; the caller says a line with `say` and hears one back. */
    const open = async (body: string) => {
      const ticket = body.match(/extraHeaders="([^"]+)"/)?.[1];
      const path = new URL(body.match(/>(wss:[^<]+)/)?.[1] ?? '').pathname;
      const streamId = randomUUID();
      const socket = new WebSocket(local.replace(/^http/, 'ws') + path, { headers: wsHeaders(path) });
      sockets.push(socket);
      let heard = 0;
      socket.on('message', (data) => {
        const message = JSON.parse(data.toString());
        // The sound of a line is three bytes here; whatever is longer is music.
        if (message.event === 'playAudio' && message.media.payload.length <= 8) heard++;
        if (message.event === 'checkpoint')
          socket.send(JSON.stringify({ event: 'playedStream', streamId, name: message.name }));
      });
      await waitFor(() => socket.readyState === WebSocket.OPEN);
      socket.send(JSON.stringify({ event: 'start', start: { callId: id, streamId }, extra_headers: ticket }));
      const hearsMoreThan = (before: number) => waitFor(() => heard > before);
      return {
        heard: () => heard,
        hearsMoreThan,
        async say(turns = 1) {
          for (let n = 0; n < turns; n++) {
            const before = heard;
            socket.send(JSON.stringify({ event: 'media', streamId, media: { track: 'inbound', payload: 'AQID' } }));
            await hearsMoreThan(before);
          }
        },
        isOpen: () => socket.readyState === WebSocket.OPEN,
        hangsUp: () => socket.close(),
        closes: () => waitFor(() => socket.readyState === WebSocket.CLOSED),
      };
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
    const stream = await open(answer.body);
    await stream.say(CALLER_LINES.length);
    // The operator is rung on a call of its own from the line's number, and the caller is still on the stream.
    await waitFor(() => fake.dials.length === 1);
    expect(fake.dials[0]).toMatchObject({ from: PLIVO_NUMBER, to: FORWARD_NUMBER.slice(1), ring_timeout: '25' });
    expect(stream.isOpen()).toBe(true);
    const leg = {
      CallUUID: randomUUID(),
      RequestUUID: fake.dials[0]?.request_uuid ?? '',
      From: PLIVO_NUMBER,
      To: FORWARD_NUMBER.slice(1),
    };
    /** What the phone company posts about the operator's call. */
    const operator = (more: Record<string, string> = {}) => post('ring', { ...leg, ...more });
    /** The operator's phone rings out; the caller hears that nobody came. */
    const nobody = async () => {
      const before = stream.heard();
      expect((await operator({ Event: 'Hangup', HangupCause: 'NO_ANSWER' })).status).toBe(200);
      await stream.hearsMoreThan(before);
    };
    return { h, post, operator, nobody, stream, stored, recordings: fake.recordings, close: () => transport.close() };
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
  await screenedToForward(async ({ h, post, nobody, stream, stored }) => {
    await nobody();
    await stream.say();
    await stream.closes();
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
    // The record says what the caller heard, not the opening of a new call (PANT-4151).
    const shown = (await h.run(['calls', 'show', SLUG, calls[0]?.id ?? '', '--json'])).out;
    expect(shown).toContain('could not take your call just now. I can take a message');
    expect(shown).not.toContain('Hello, you have reached');
    // The stream that took the message is over: the redirect after it ends the call.
    expect((await post('action')).body).toContain('<Hangup/>');
  });
});

it('while the phone rings and the message is left, the recording goes on (PANT-4151)', async () => {
  await screenedToForward(
    async ({ nobody, stream, stored, recordings }) => {
      const ends = () => recordings.log.filter((one) => one === 'DELETE Call/{id}/Record/').length;
      expect(recordings.log).toEqual(['POST Call/{id}/Record/']);
      await nobody();
      expect(ends()).toBe(0);
      await stream.say();
      await stream.closes();
      expect((await stored(1))[0]?.outcome).toMatchObject({ kind: 'message_taken', why: 'forward_failed' });
      // One recording for the whole call, not a second one for the message.
      expect(recordings.log.filter((one) => one === 'POST Call/{id}/Record/')).toHaveLength(1);
    },
    { says: [MESSAGE_LINE], decides: [TAKES_MESSAGE], recorded: true },
  );
});

it('a caller who gives the details and hangs up at once has left a message all the same (PANT-4102)', async () => {
  const words = 'Have them call me on 512 555 0148 extension 4417. Bye!';
  await screenedToForward(
    async ({ h, nobody, stream, stored }) => {
      await nobody();
      await stream.say();
      stream.hangsUp();
      expect((await stored(1))[0]?.outcome).toMatchObject({ kind: 'message_taken', why: 'forward_failed' });
      const { messages } = JSON.parse((await h.run(['messages', 'list', SLUG, '--json'])).out);
      expect(messages).toHaveLength(1);
      expect(messages[0].caller_name).toBe('Riley Sample');
      expect(messages[0].callback_number).toBe('512 555 0148 extension 4417');
      expect(JSON.stringify(messages[0])).toContain('Example Publishing. They said: Have them call me');
      expect(JSON.stringify(messages[0])).toContain('512 555 0148 extension 4417');
    },
    { says: [words], decides: [{ say: 'Thank you. Is there anything else?', action: null, facts: {} }] },
  );
});

it('the service stops while the message is left: the words are kept (PANT-4292)', async () => {
  await screenedToForward(
    async ({ h, nobody, stream, stored }) => {
      await nobody();
      await stream.say();
      await h.started.splice(0)[0]?.close();
      expect((await stored(1))[0]?.outcome).toMatchObject({ kind: 'message_taken', why: 'forward_failed' });
      const { messages } = JSON.parse((await h.run(['messages', 'list', SLUG, '--json'])).out);
      expect(messages).toHaveLength(1);
      expect(messages[0].note).toContain('The gate code has changed.');
    },
    { says: ['The gate code has changed.'], decides: [{ say: 'All right. What else?', action: null, facts: {} }] },
  );
});

it('a caller who only declines a message has still left what they said before (PANT-4295)', async () => {
  await screenedToForward(
    async ({ h, nobody, stream, stored }) => {
      await nobody();
      await stream.say();
      stream.hangsUp();
      expect((await stored(1))[0]?.outcome).toMatchObject({ kind: 'message_taken', why: 'forward_failed' });
      const { messages } = JSON.parse((await h.run(['messages', 'list', SLUG, '--json'])).out);
      expect(messages).toHaveLength(1);
      expect(messages[0].note).toContain('another phase of our current book design project');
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
      async ({ h, nobody, stream, stored }) => {
        await nobody();
        await stream.say(4);
        await stream.closes();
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

it('a caller who hangs up while the phone rings: it stops ringing, and what they said is kept (PANT-4295)', async () => {
  await screenedToForward(async ({ h, operator, stream, stored }) => {
    stream.hangsUp();
    const calls = await stored(1);
    expect(calls[0]?.outcome).toMatchObject({ kind: 'message_taken', why: 'forward_failed' });
    const { messages } = JSON.parse((await h.run(['messages', 'list', SLUG, '--json'])).out);
    expect(messages).toHaveLength(1);
    expect(messages[0].note).toContain('They were not asked to confirm this.');
    expect((await operator()).body).not.toContain('<Conference');
  });
});

it('voicemail that answers and presses nothing does not get the caller (PANT-3653)', async () => {
  await screenedToForward(async ({ operator, nobody, stream, stored }) => {
    const offer = await operator();
    expect(offer.body).toContain(
      '<Speak>Call from Riley Sample with Example Publishing about book design project next month. Press 1 to take it, or 2 to pass.</Speak>',
    );
    expect((await operator({ Event: 'MachineDetection', Machine: 'true' })).body).toBe('<Response></Response>');
    await nobody();
    await stream.say();
    expect((await stored(1))[0]?.outcome).toMatchObject({ kind: 'message_taken', why: 'forward_failed' });
  });
});

it('the operator presses 1: both are sent into one room, and it is recorded as put through (PANT-4151)', async () => {
  await screenedToForward(async ({ post, operator, stream, stored }) => {
    await operator();
    const room = (await operator({ Digits: '1' })).body.match(/>([0-9a-f]{32})<\/Conference>/)?.[1];
    expect(room).toBeDefined();
    await stream.closes();
    const caller = (await post('action')).body;
    expect(caller).toContain(`>${room}</Conference>`);
    expect(caller).toContain('endConferenceOnExit="true"');
    // They talk; four seconds together are enough to say so.
    await new Promise((resolve) => setTimeout(resolve, 4300));
    expect(await stored(0)).toEqual([]);
    expect((await post('result', { CallStatus: 'completed' })).body).toContain('<Hangup/>');
    expect((await stored(1))[0]?.outcome).toMatchObject({ kind: 'forwarded', reached: 'yes' });
  });
});

it('nobody outside can take a call: a post that is not signed, or about another call, gets nothing', async () => {
  await screenedToForward(async ({ operator, stream }) => {
    const other = { CallUUID: randomUUID(), RequestUUID: randomUUID(), Digits: '1' };
    expect((await operator(other)).body).toBe('<Response><Hangup/></Response>');
    expect((await operator({ From: '14155550123' })).status).toBe(403);
    expect(stream.isOpen()).toBe(true);
  });
});
