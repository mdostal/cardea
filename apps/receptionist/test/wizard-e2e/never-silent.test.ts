// Never silent (PANT-2780): a caller who gets an empty reply, a failed turn, a model that fails twice,
// a slow model or a speech failure still hears a line, on every runtime. A scripted caller rings the
// real host and engine through each runtime's fake (the carrier-speech relay, the LiveKit worker, the
// Plivo media stream), and the tests assert the exact lines that caller heard, in order, and that no
// call ended without one. No network.
import { createHmac, randomUUID } from 'node:crypto';
import {
  type ContactRef,
  type LlmAdapter,
  LlmError,
  type LlmRequest,
  type LlmResponse,
  type TurnDecision,
} from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { plivoChannel, settingsSchema } from '../../src/adapters/channel/phone-plivo/adapter.js';
import type { Speech } from '../../src/adapters/channel/phone-plivo/media.js';
import { createCarrierSpeechRuntime } from '../../src/adapters/voice-runtime/carrier-speech/runtime.js';
import { createLiveKitRuntime } from '../../src/adapters/voice-runtime/livekit/runtime.js';
import { hostScriptedLines } from '../../src/channels/host.js';
import { createScriptedHost, SCRIPTED_USAGE, scriptedLlm } from '../../src/channels/scripted.js';
import {
  type ConversationHost,
  NEVER_SILENT_LINES,
  type PublicSocket,
  WAIT_LINE_AFTER_MS,
  WAIT_LINES,
  waitLines,
} from '../../src/contracts/index.js';
import { phoneRig } from '../adapters/phone/helpers.js';
import { baseConfig } from '../screening/fixtures.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { waitFor } from '../support/fake-carrier-net.js';
import { CARRIER_TOKEN } from '../support/fake-providers.js';
import { settle } from '../support/fake-relay.js';
import { FakeVoiceWorker, fakeRoomService } from '../support/fake-voice-link.js';
import { fakeClock } from '../support/scripted-conversation.js';

const CONFIG = baseConfig();
const LINES = hostScriptedLines(CONFIG);
const CONTACT: ContactRef = Object.freeze({ contactId: 'contact-never-silent-1', assurance: 'claimed' });
const REPLY = 'We can look at that for you. What is it about?';
const reply = (say: string, action: TurnDecision['action'] = null): TurnDecision => ({ say, action, facts: {} });

/** A model that is down: every call fails. */
const failingLlm = (): LlmAdapter => ({
  id: 'llm.down',
  async generate(): Promise<never> {
    throw new LlmError('unavailable', false, 'the model is down');
  },
});

/** A model that answers only once `release` is called. */
function slowLlm(decision: TurnDecision): { llm: LlmAdapter; release(): void } {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    release,
    llm: {
      id: 'llm.slow',
      async generate<T>(_req: LlmRequest<T>): Promise<LlmResponse<T>> {
        await gate;
        return {
          value: structuredClone(decision) as T,
          usage: { ...SCRIPTED_USAGE },
          finishReason: 'stop',
          model: 'scripted',
        };
      },
    },
  };
}

/** The real host and engine over `llm`. */
function hostOver(llm: LlmAdapter): ConversationHost {
  return createScriptedHost(
    { name: 'never-silent', caller: [], model: [], expect: { outcome: 'ended' } },
    { config: CONFIG, write: () => {}, llm },
  ).host;
}

/** The same host, with every conversation's turn handler throwing: a turn that fails outright. */
function breaking(host: ConversationHost): ConversationHost {
  return {
    ...host,
    async begin(init) {
      const live = await host.begin(init);
      const broken = (): AsyncIterable<never> => ({
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            throw new Error('the turn broke');
          },
        }),
      });
      return new Proxy(live, { get: (target, key) => (key === 'handler' ? broken : Reflect.get(target, key)) });
    },
  };
}

/** One call from the scripted caller, on one runtime. */
interface Line {
  /** The caller says one thing. */
  say(text: string): void;
  /** Every line the caller heard after the greeting, in order. */
  heard(): string[];
  /** True once the call is over. */
  over(): boolean;
  /** Moves the runtime's clock on. */
  elapse(ms: number): Promise<void>;
  close(): Promise<void>;
}

type Ring = (host: ConversationHost) => Promise<Line>;

/** The Twilio phone channel on the carrier-speech runtime; the caller is the fake carrier's relay. */
const carrierSpeech: Ring = async (host) => {
  const rig = phoneRig({ host, config: CONFIG });
  const call = await rig.carrier.call();
  const relay = await call.connect();
  return {
    say: (text) => relay.say(text),
    heard: () => relay.spoken(),
    // The session ends the relay with an `end` message; the carrier then drops the socket.
    over: () => !relay.isOpen() || relay.sent.some((message) => message.type === 'end'),
    async elapse(ms) {
      await settle();
      rig.time.elapse(ms);
      await settle();
    },
    close: () => rig.stop(),
  };
};

/** The LiveKit runtime; the caller is the fake worker job on the voice link. */
const liveKit: Ring = async (host) => {
  const time = fakeClock();
  const runtime = createLiveKitRuntime({ rooms: fakeRoomService(), timers: time.timers });
  const worker = new FakeVoiceWorker();
  const conversation = await host.begin({ channelSessionRef: 'talk-example-1', contact: CONTACT });
  runtime.bindLink(conversation.sessionId, worker.link, 'talk-example-1');
  await runtime.attach({ sessionId: conversation.sessionId, contact: CONTACT, conversation, onEvent: () => {} });
  const session = runtime.session(conversation.sessionId);
  void session?.done.then((end) => conversation.finish(end.how));
  return {
    say: (text) => worker.say(text),
    // The wait line opens the reply stream, so it carries the space that parts it from the reply.
    heard: () => worker.spoken().map((line) => line.trim()),
    over: () => !worker.isOpen(),
    async elapse(ms) {
      await settle();
      time.elapse(ms);
      await settle();
    },
    async close() {
      worker.hangUp();
      await runtime.dispose();
    },
  };
};

const PLIVO_NUMBER = '14155550103';

/** A fake Plivo media stream and speech provider: what `speak` is asked to say is what the caller hears. */
async function plivo(host: ConversationHost, opts: { speakFails?: boolean } = {}) {
  const time = fakeClock();
  const heard: string[] = [];
  let hear: (text: string, last: boolean) => void = () => {};
  let failListening: () => void = () => {};
  const speech: Speech = {
    listen(receive, fail) {
      hear = receive;
      failListening = fail;
      return { audio() {}, close() {} };
    },
    async speak(text) {
      if (opts.speakFails) throw new Error('speech synthesis failed');
      heard.push(text);
      return Buffer.from([1, 2, 3]);
    },
  };
  const channel = plivoChannel(
    'desk',
    settingsSchema.parse({ numberE164: `+${PLIVO_NUMBER}` }),
    {
      clock: time.clock,
      timers: time.timers,
      runtime: createCarrierSpeechRuntime({ clock: time.clock, timers: time.timers }),
      publicBaseUrl: async () => TEST_PUBLIC_URL,
      contactSalt: async () => 'never-silent',
      forwardTargets: { resolve: async () => undefined },
      openingLine: async () => 'Hello.',
      resolveLine: async () => undefined,
      host,
    },
    speech,
    async () => CARRIER_TOKEN,
  );
  const id = randomUUID();
  /** Plivo fetches one of the call's hooks; the answer is the XML it then runs. */
  const hook = async (suffix: 'voice' | 'action'): Promise<string> => {
    const path = `/hooks/abc/${suffix}`;
    const params = new URLSearchParams({ CallUUID: id, From: '14155550124', To: PLIVO_NUMBER });
    params.sort();
    const signature = createHmac('sha256', CARRIER_TOKEN)
      .update(`${TEST_PUBLIC_URL + path}?${[...params].flat().join('')}.nonce`)
      .digest('base64');
    const response = await channel.routeHandlers.http?.[suffix]?.({
      routeId: 'abc',
      method: 'POST',
      path,
      pathSuffix: suffix,
      query: '',
      headers: { 'x-plivo-signature-v3': signature, 'x-plivo-signature-v3-nonce': 'nonce' },
      rawBody: Buffer.from(params.toString()),
    });
    return String(response?.body ?? '');
  };
  const ticket = /ticket=([0-9a-f]+)/.exec(await hook('voice'))?.[1];
  if (!ticket) throw new Error('the voice hook did not open a stream');

  // The stream socket, as Plivo's end of it: audio it is sent is played at once. Like the public mount's
  // socket, it has one message handler (the last one set) and keeps what arrives before there is one.
  let open = true;
  let closeCode: number | undefined;
  let handler: ((text: string) => void) | undefined;
  let handlers = 0;
  const queued: string[] = [];
  const onClose: Array<() => void> = [];
  const deliver = (frame: object): void => {
    queueMicrotask(() => {
      if (!open) return;
      if (handler) handler(JSON.stringify(frame));
      else queued.push(JSON.stringify(frame));
    });
  };
  const socket: PublicSocket = {
    onMessage(cb) {
      handler = cb;
      handlers += 1;
      for (const text of queued.splice(0)) cb(text);
    },
    onClose: (cb) => void onClose.push(cb),
    isOpen: () => open,
    send(text) {
      const frame = JSON.parse(text);
      if (frame.event === 'checkpoint') deliver({ event: 'playedStream', streamId: 'stream-1', name: frame.name });
    },
    close(code) {
      if (!open) return;
      open = false;
      closeCode = code;
      for (const cb of [...onClose]) cb();
    },
  };
  const wsPath = '/ws/abc/media';
  channel.routeHandlers.ws?.media?.(socket, {
    method: 'GET',
    path: wsPath,
    routeId: 'abc',
    pathSuffix: 'media',
    query: '',
    headers: {
      'x-plivo-signature-v3-nonce': 'socket',
      'x-plivo-signature-v3': createHmac('sha256', CARRIER_TOKEN)
        .update(`${TEST_PUBLIC_URL.replace('https:', 'wss:') + wsPath}.socket`)
        .digest('base64'),
    },
  });
  deliver({ event: 'start', start: { callId: id, streamId: 'stream-1' }, extra_headers: `ticket=${ticket}` });
  // The channel reads the start frame, then the media bridge takes the socket over.
  await waitFor(() => handlers > 1);
  return {
    say: (text: string) => hear(text, true),
    heard: () => [...heard],
    over: () => !open,
    async elapse(ms: number) {
      await settle();
      time.elapse(ms);
      await settle();
    },
    async close() {
      socket.close(1000);
      await channel.dispose();
    },
    closeCode: () => closeCode,
    /** The speech provider's listening side fails mid-call. */
    failListening: () => failListening(),
    /** What Plivo runs once the stream has closed: the redirect that follows it in the answer. */
    afterStream: () => hook('action'),
  };
}

const RUNTIMES: ReadonlyArray<readonly [string, Ring]> = [
  ['carrier-speech', carrierSpeech],
  ['LiveKit', liveKit],
  ['Plivo', plivo],
];

describe.each(RUNTIMES)('never silent on %s', (_name, ring) => {
  it('an empty reply is replaced by a fixed line, and the call goes on', async () => {
    // The second empty reply would repeat the fixed line, so the engine asks the model to rephrase; that
    // answer is empty too, and the caller hears the engine's redirect line instead of nothing.
    const line = await ring(hostOver(scriptedLlm([reply(''), reply('   '), reply(''), reply(REPLY)])));
    try {
      line.say('Can you help me with a sign?');
      await waitFor(() => line.heard().length >= 1);
      line.say('Hello?');
      await waitFor(() => line.heard().length >= 2);
      line.say('It is about a shop sign.');
      await waitFor(() => line.heard().length >= 3);
      expect(line.heard()).toEqual([NEVER_SILENT_LINES.empty, LINES.replyRedirect ?? LINES.refusal, REPLY]);
      expect(line.over()).toBe(false);
    } finally {
      await line.close();
    }
  });

  it('an empty reply that ends the call still says goodbye first', async () => {
    const line = await ring(hostOver(scriptedLlm([reply('', { type: 'end', reason: 'caller_request' })])));
    try {
      line.say('That is all, thank you.');
      await waitFor(() => line.over());
      expect(line.heard()).toEqual([NEVER_SILENT_LINES.farewell]);
    } finally {
      await line.close();
    }
  });

  it('a turn that throws ends the call with the failure line, not with a dropped line', async () => {
    const line = await ring(breaking(hostOver(scriptedLlm([]))));
    try {
      line.say('Can you help me with a sign?');
      await waitFor(() => line.over());
      expect(line.heard()).toEqual([NEVER_SILENT_LINES.failure]);
    } finally {
      await line.close();
    }
  });

  it('a model that fails twice is heard as the apology, then the handoff line, then the call ends', async () => {
    const line = await ring(hostOver(failingLlm()));
    try {
      line.say('Can you help me with a sign?');
      await waitFor(() => line.heard().length >= 1);
      expect(line.heard()).toEqual([LINES.apology]);
      expect(line.over()).toBe(false);
      line.say('Are you there?');
      await waitFor(() => line.over());
      expect(line.heard()).toEqual([LINES.apology, LINES.handoff]);
    } finally {
      await line.close();
    }
  });

  it('a slow model is covered by the wait line, said once, and the reply follows it', async () => {
    const slow = slowLlm(reply(REPLY));
    const line = await ring(hostOver(slow.llm));
    try {
      line.say('Can you help me with a sign?');
      await line.elapse(WAIT_LINE_AFTER_MS - 1);
      expect(line.heard()).toEqual([]);
      await line.elapse(1);
      await waitFor(() => line.heard().length >= 1);
      expect(line.heard()).toEqual([WAIT_LINES[0]]);
      await line.elapse(3 * WAIT_LINE_AFTER_MS);
      slow.release();
      await waitFor(() => line.heard().length >= 2);
      expect(line.heard()).toEqual([WAIT_LINES[0], REPLY]);
      expect(line.over()).toBe(false);
    } finally {
      slow.release();
      await line.close();
    }
  });

  it('a quick model gets no wait line', async () => {
    const line = await ring(hostOver(scriptedLlm([reply(REPLY)])));
    try {
      line.say('Can you help me with a sign?');
      await waitFor(() => line.heard().length >= 1);
      await line.elapse(3 * WAIT_LINE_AFTER_MS);
      expect(line.heard()).toEqual([REPLY]);
    } finally {
      await line.close();
    }
  });
});

// Speech is Cardea's own only on Plivo: Twilio's relay and the LiveKit worker hear and speak themselves.
describe('never silent on Plivo when speech fails', () => {
  const spoken = (xml: string): string[] => [...xml.matchAll(/<Speak>([^<]*)<\/Speak>/g)].map((m) => String(m[1]));

  it('a reply that cannot be synthesised is replaced by the failure line in the carrier voice', async () => {
    const line = await plivo(hostOver(scriptedLlm([reply(REPLY)])), { speakFails: true });
    try {
      line.say('Can you help me with a sign?');
      await waitFor(() => line.over());
      expect(line.closeCode()).toBe(1011);
      const after = await line.afterStream();
      expect(spoken(after)).toEqual([NEVER_SILENT_LINES.speechFailure]);
      expect(after).toContain('<Hangup/>');
    } finally {
      await line.close();
    }
  });

  it('a listening failure mid-call is followed by the failure line in the carrier voice', async () => {
    const line = await plivo(hostOver(scriptedLlm([reply(REPLY)])));
    try {
      line.say('Can you help me with a sign?');
      await waitFor(() => line.heard().length >= 1);
      line.failListening();
      await waitFor(() => line.over());
      expect(line.heard()).toEqual([REPLY]);
      expect(spoken(await line.afterStream())).toEqual([NEVER_SILENT_LINES.speechFailure]);
    } finally {
      await line.close();
    }
  });

  it('a call that ended normally gets no failure line after its stream', async () => {
    const line = await plivo(
      hostOver(scriptedLlm([reply('Goodbye then.', { type: 'end', reason: 'caller_request' })])),
    );
    try {
      line.say('That is all, thank you.');
      await waitFor(() => line.over());
      expect(line.heard()).toEqual(['Goodbye then.']);
      expect(spoken(await line.afterStream())).toEqual([]);
    } finally {
      await line.close();
    }
  });
});

describe('the wait lines (PANT-3610)', () => {
  it('never repeat, and leave the turn after one twice as long', () => {
    const waits = waitLines();
    expect(waits.after(1000)).toBe(1000);
    const first = waits.next();
    expect(waits.after(1000)).toBe(2000);
    expect(waits.next()).not.toBe(first);
    waits.after(1000);
    expect(waits.after(1000)).toBe(1000);
    expect(WAIT_LINES.join(' ')).not.toMatch(/one moment/i);
  });
});
