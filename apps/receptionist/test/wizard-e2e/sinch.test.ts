// PANT-3027: Sinch for calls and numbers, against a fake Sinch. The numbers conformance suite runs on
// it; setup rents and binds a number; a signed call is answered with a bridge and a stream; the
// operator's leg hears the whisper and joins on 1; a forward nobody takes asks for a message on a new
// stream; and a stream that drops ends the call cleanly, once, since Sinch never reconnects it.
import type { TurnDecision } from '@cardea/conversation';
import * as vitest from 'vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import * as speech from '../../src/adapters/channel/phone-plivo/media.js';
import { SINCH_STREAM_PREVIEW } from '../../src/adapters/channel/phone-sinch/descriptor.js';
import { sinchSignature } from '../../src/adapters/channel/phone-sinch/protocol.js';
import { sinchNumbers } from '../../src/adapters/numbers/sinch/adapter.js';
import { SINCH_PRICES } from '../../src/adapters/numbers/sinch/descriptor.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { fixtureDecisions } from '../adapters/phone/helpers.js';
import { numbersConformance } from '../conformance/numbers.suite.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import { FIT_CRITERIA, FORWARD_NUMBER, fakeInstall, MODEL_KEY, SLUG, SPEECH_KEY } from '../support/fake-providers.js';
import { SINCH_KEYS, SINCH_NUMBER, sinchAnswers, sinchServer, sinchWebhook, ulid } from '../support/fake-sinch.js';
import { scriptedPrompter } from '../wizard/support.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

numbersConformance(
  { id: 'numbers.sinch (fake HTTP)', create: async () => sinchNumbers(SINCH_KEYS, sinchServer().fetch) },
  vitest,
);

describe('Sinch webhook signature', () => {
  it('matches the example Sinch documents', () => {
    const body = '{"event":"call.incoming","call":{"callId":"01AN4Z07BY79KA1307SR9X4MV3"}}';
    expect(
      sinchSignature('F5wrP9SKYU6w8sbZXkp7GA==', {
        body: Buffer.from(body),
        contentType: 'application/json; charset=utf-8',
        timestamp: '2026-04-01T12:00:00.0000000Z',
        path: '/voice-webhooks',
      }),
    ).toBe('EWFtVTrykdhMTdyYSbn40GBJpf5UBeggO9T99sdwLyY=');
  });
});

it('refuses an unconfirmed rent, pages owned numbers and points the service at the line once', async () => {
  const fake = sinchServer();
  const numbers = sinchNumbers(SINCH_KEYS, fake.fetch);
  await expect(numbers.buy(SINCH_NUMBER, { e164: '+14155550199' })).rejects.toMatchObject({ kind: 'confirmation' });
  expect(fake.calls).toEqual([]);
  for (const offer of (await numbers.search({ country: 'US', limit: 3 })).offers.map((o) => o.e164))
    await numbers.buy(offer, { e164: offer });
  expect(await numbers.search({ country: 'US', limit: 3 })).toEqual({ offers: [] });
  const url = 'https://cardea.example.com/hooks/abc/voice';
  for (let n = 0; n < 2; n++) await numbers.bind(SINCH_NUMBER, { voiceUrl: url });
  const patched = fake.calls.filter((c) => c.startsWith('PATCH'));
  // The rent attached the number to the service already; only the service's webhook changed, once.
  expect(patched).toEqual([
    `PATCH voice.api.sinch.com /v2/projects/${SINCH_KEYS.projectId}/services/${SINCH_KEYS.serviceId}`,
  ]);
  const owned = await numbers.list();
  expect(owned.map((o) => o.e164)).toEqual([SINCH_NUMBER, '+14155550108', '+14155550109']);
  expect(owned.every((o) => o.boundTo === url)).toBe(true);
  // A search never shows a price Sinch did not give.
  expect(
    (await sinchNumbers(SINCH_KEYS, sinchServer().fetch).search({ country: 'US', limit: 1 })).offers[0],
  ).not.toHaveProperty('monthlyPrice');
  await expect(sinchNumbers({ ...SINCH_KEYS, keySecret: 'wrong' }, fake.fetch).connect()).rejects.toMatchObject({
    kind: 'auth',
  });
});

const CALLER_LINES = [
  'Hello, my name is Riley Sample.',
  'I am calling from Example Publishing.',
  'We have another phase of our current book design project, starting next month.',
];
const TAKES_MESSAGE: TurnDecision = {
  say: 'Thank you, I will pass that on. Goodbye.',
  action: { type: 'take_message', message: { callerName: 'Riley Sample', reason: 'book design project' } },
  facts: { name: 'Riley Sample', company: 'Example Publishing', reason: 'book design project next month' },
};
const WHISPER =
  'A call from Riley Sample with Example Publishing about book design project next month; press 1 to take it.';

interface Command {
  command: string;
  callName?: string;
  to?: { type: string; phone?: { number: string }; stream?: { endpoint: string; callHeaders: { value: string }[] } };
  from?: { phone?: { number: string } };
  events?: Record<string, Command[]>;
  menus?: Record<string, { prompt: { messages: { say: { text: string } }[] } }>;
}
interface Hook {
  callName?: string;
  session?: string;
  menu?: string;
  secret?: string;
}
interface CallRow {
  outcome: { kind: string; why?: string; reached?: string };
}

/** A started Sinch install, and one call on it from the caller's first webhook. */
async function sinchCall(run: (call: Awaited<ReturnType<typeof setUp>>) => Promise<void>) {
  const fake = sinchServer().stub();
  const h = fakeInstall();
  const sockets: WebSocket[] = [];
  const lines = [...CALLER_LINES, 'Please ask them to call me back about the book project.'];
  vi.spyOn(speech, 'deepgram').mockImplementation(() => ({
    listen(receive) {
      return {
        audio() {
          receive(lines.shift() ?? '', true);
        },
        close() {},
      };
    },
    async speak() {
      return Buffer.from([1, 2, 3]);
    },
  }));
  async function setUp() {
    const init = await h.run(['init', '--answers', sinchAnswers(h)]);
    expect(init.err).toBe('');
    expect(init.out).toContain('phone: ready');
    expect((await h.run(['start'])).err).toBe('');
    const voice = fake.service.callBehavior.webhook.url;
    expect(voice).toMatch(/^https:\/\/cardea\.example\.com\/hooks\/[^/]+\/voice$/);
    expect(fake.active.get(SINCH_NUMBER)?.voiceConfiguration).toEqual({ type: 'RTC', appId: SINCH_KEYS.serviceId });
    const hooks = new URL(voice).pathname.replace(/\/voice$/, '');
    const local = h.started[0]?.publicUrl ?? '';
    const transport = loopbackTransport(local);
    const session = ulid();
    /** Sinch's webhook `event` for the leg `callName`: parsed SVAML, or only the status when refused. */
    const post = async (suffix: string, event: string, opts: Hook = {}) => {
      const request = sinchWebhook(
        `${hooks}/${suffix}`,
        {
          event,
          call: {
            callId: ulid(),
            sessionId: opts.session ?? session,
            serviceId: SINCH_KEYS.serviceId,
            ...(opts.callName ? { callName: opts.callName } : {}),
            from: { type: 'PHONE', phone: { number: '+14155550123' } },
            to: { type: 'PHONE', phone: { number: SINCH_NUMBER } },
          },
          ...(opts.menu ? { menu: { input: opts.menu } } : {}),
        },
        opts.secret,
      );
      const response = await transport.post({ ...request, pathSuffix: suffix });
      return { status: response.status, svaml: response.status === 200 ? JSON.parse(response.body) : undefined };
    };
    /** What a leg's webhook command reports. */
    const leg = (callName: string, name: string, menu?: string) =>
      post('event', `call.webhook.${name}`, { callName, ...(menu ? { menu } : {}) }).then((r) => r.svaml?.commands);
    /** Opens the stream a dial names and says `turns` lines into it; `drop` cuts it after them. */
    const stream = async (dial: Command, turns: number, drop = false) => {
      const endpoint = dial.to?.stream?.endpoint ?? '';
      const ticket = dial.to?.stream?.callHeaders[0]?.value ?? '';
      expect(endpoint).toMatch(/^wss:\/\/cardea\.example\.com\/ws\/[^/]+\/media$/);
      const socket = new WebSocket(local.replace(/^http/, 'ws') + new URL(endpoint).pathname);
      sockets.push(socket);
      let heard = 0;
      const said: string[] = [];
      socket.on('message', (data, binary) => {
        if (binary) {
          // Mu-law 1, 2, 3 back as 16-bit PCM.
          expect((data as Buffer).length).toBe(6);
          heard++;
        } else said.push(JSON.parse(data.toString()).command);
      });
      await waitFor(() => socket.readyState === WebSocket.OPEN);
      socket.send(
        JSON.stringify({
          command: 'connect',
          callId: ulid(),
          codec: 'PCM',
          sampleRate: 8000,
          callHeaders: [{ key: 'ticket', value: ticket }],
        }),
      );
      await waitFor(() => said.includes('answer'));
      for (let n = 0; n < turns; n++) {
        const before = heard;
        socket.send(Buffer.alloc(320));
        await waitFor(() => heard > before);
      }
      if (drop) socket.terminate();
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
    return { h, fake, local, post, leg, stream, stored, close: () => transport.close() };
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

/** The caller's call answered: a bridge, and the receptionist's stream dialled into it. */
async function answered(post: Awaited<Parameters<Parameters<typeof sinchCall>[0]>[0]>['post']) {
  const { status, svaml } = await post('voice', 'call.incoming');
  expect(status).toBe(200);
  expect(svaml.callName).toBe('caller');
  const commands = svaml.commands as Command[];
  expect(commands.map((c) => c.command)).toEqual(['answer', 'bridgeCall', 'dial']);
  expect(svaml.events.onHangup[0]).toMatchObject({ command: 'webhook', webhookName: 'caller.ended' });
  return commands[2] as Command;
}

const forwardToOperator = async () =>
  (await fixtureDecisions('fit-forward.convo.yaml')).map((d) =>
    d.action?.type === 'forward' ? { ...d, action: { ...d.action, targetId: 'operator' } } : d,
  );

describe('Sinch calls', () => {
  it('answers a signed call, streams the screening and joins the operator who presses 1', async () => {
    await sinchCall(async ({ h, post, leg, stream, stored, local }) => {
      expect((await post('voice', 'call.incoming', { secret: Buffer.from('wrong').toString('base64') })).status).toBe(
        403,
      );
      h.script(await forwardToOperator());
      const dial = await answered(post);
      // A stream whose ticket is not a waiting call's is rejected.
      const forged = new WebSocket(local.replace(/^http/, 'ws') + new URL(dial.to?.stream?.endpoint ?? '').pathname);
      await waitFor(() => forged.readyState === WebSocket.OPEN);
      forged.send(JSON.stringify({ command: 'connect', callId: 'x', codec: 'PCM', sampleRate: 8000, callHeaders: [] }));
      expect(await new Promise<number>((resolve) => forged.once('close', resolve))).toBe(1008);
      await stream(dial, CALLER_LINES.length);

      const operator = ((await leg('agent', 'stream.ended')) as Command[])[0] as Command;
      expect(operator).toMatchObject({
        command: 'dial',
        callName: 'operator',
        to: { type: 'PHONE', phone: { number: FORWARD_NUMBER } },
        from: { phone: { number: SINCH_NUMBER } },
      });
      const menu = operator.events?.onAnswer?.[0];
      expect(menu?.menus?.whisper?.prompt.messages[0]?.say.text).toBe(WHISPER);
      // A key other than 1 joins nobody.
      expect(await leg('operator', 'operator.accept', '2')).toEqual([{ command: 'hangup' }]);
      expect(await leg('operator', 'operator.accept', '1')).toEqual([{ command: 'bridgeCall', bridgeName: 'desk' }]);
      const calls = await stored(1);
      expect(calls[0]?.outcome).toMatchObject({ reached: 'yes' });
      // The operator hangs up after talking: the caller's leg goes too.
      expect(await leg('operator', 'operator.ended')).toEqual([{ command: 'hangup', callName: 'caller' }]);
    });
  });

  it('a forward nobody takes asks for a message on a new stream (S11.16)', async () => {
    await sinchCall(async ({ h, post, leg, stream, stored }) => {
      h.script([...(await forwardToOperator()), TAKES_MESSAGE]);
      const ticket = await stream(await answered(post), CALLER_LINES.length);
      expect((await leg('agent', 'stream.ended'))[0].callName).toBe('operator');
      const again = ((await leg('operator', 'operator.ended')) as Command[])[0] as Command;
      expect(again).toMatchObject({ command: 'dial', callName: 'message', to: { type: 'STREAM' } });
      expect(await stream(again, 1)).not.toBe(ticket);
      const calls = await stored(1);
      expect(calls[0]?.outcome).toMatchObject({ kind: 'message_taken', why: 'forward_failed' });
      // The message stream ended by itself: its end and the caller's only hang up what is left.
      expect(await leg('message', 'stream.ended')).toEqual([{ command: 'hangup', callName: 'caller' }]);
      expect(await leg('caller', 'caller.ended')).toEqual([{ command: 'hangup' }]);
      expect(await stored(1)).toHaveLength(1);
    });
  });

  it('the service stops while the message is left: the words are kept (PANT-4292)', async () => {
    await sinchCall(async ({ h, post, leg, stream, stored }) => {
      const decisions = await forwardToOperator();
      h.script([...decisions, { say: 'All right. What else?', action: null, facts: {} }]);
      await stream(await answered(post), CALLER_LINES.length);
      await leg('agent', 'stream.ended');
      const again = ((await leg('operator', 'operator.ended')) as Command[])[0] as Command;
      const asked = h.asked.length;
      const message = stream(again, 1);
      await waitFor(() => h.asked.length > asked);
      await new Promise((resolve) => setTimeout(resolve, 50));
      await h.started.splice(0)[0]?.close();
      await message;
      expect((await stored(1))[0]?.outcome).toMatchObject({ kind: 'message_taken', why: 'forward_failed' });
      const { messages } = JSON.parse((await h.run(['messages', 'list', SLUG, '--json'])).out);
      expect(messages).toHaveLength(1);
      expect(messages[0].note).toContain('call me back about the book project');
    });
  });

  it('a stream that drops ends the call cleanly, once', async () => {
    await sinchCall(async ({ h, post, leg, stream, stored, fake }) => {
      h.script(await forwardToOperator());
      await stream(await answered(post), 1, true);
      const calls = await stored(1);
      expect(calls).toHaveLength(1);
      // What they said is kept, once (PANT-4295).
      expect(calls[0]?.outcome.kind).toBe('message_taken');
      // Sinch reports the dropped leg and then the caller's; neither dials anyone nor starts a stream.
      expect(await leg('agent', 'stream.ended')).toEqual([{ command: 'hangup', callName: 'caller' }]);
      expect(await leg('caller', 'caller.ended')).toEqual([{ command: 'hangup' }]);
      expect(await stored(1)).toHaveLength(1);
      expect(fake.patches).toEqual([]);
      // The line is free again: the next call on the same number is answered.
      expect((await post('voice', 'call.incoming', { session: ulid() })).status).toBe(200);
    });
  });
});

it('the terminal says prices are on request and streams are a preview, then buys only the typed number', async () => {
  const fake = sinchServer().stub();
  const h = fakeInstall();
  try {
    const prompter = scriptedPrompter({
      slug: SLUG,
      brand: 'Example Studio',
      blurb: 'Design consulting.',
      'where.skip': false,
      'adapters.llm': 'llm.openai',
      'llm.openai.API_KEY': MODEL_KEY,
      'screening.fit_criteria': FIT_CRITERIA,
      'forward.number': FORWARD_NUMBER,
      // Enter skips the phone section (B6.6); this person sets it up (PANT-3162).
      'phone.skip': false,
      'reach.phone': true,
      'reach.carrier': 'sinch',
      'numbers.sinch.PROJECT_ID': SINCH_KEYS.projectId,
      'numbers.sinch.KEY_ID': SINCH_KEYS.keyId,
      'numbers.sinch.KEY_SECRET': SINCH_KEYS.keySecret,
      'numbers.sinch.SERVICE_ID': SINCH_KEYS.serviceId,
      'numbers.sinch.number_choice': 'search_and_buy',
      'channel.phone-sinch.DEEPGRAM_API_KEY': SPEECH_KEY,
      // "Buy a new number" asks for no number before the review (PANT-3162); it is picked from the list.
      'phone.number': SINCH_NUMBER,
      'phone.confirm': SINCH_NUMBER,
    });
    const init = await h.run(['init'], {
      collect: (answers) => collectAnswers({ registry: h.registry, prompter, answers }),
    });
    expect(init.err).toBe('');
    const shown = prompter.shown.join(' ');
    expect(shown).toContain(SINCH_PRICES);
    expect(shown).toContain(SINCH_STREAM_PREVIEW);
    expect(init.out).toContain('phone: ready');
    expect([...fake.active.keys()]).toEqual([SINCH_NUMBER]);
  } finally {
    await h.close();
  }
});
