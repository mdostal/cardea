// PANT-4120: one phone turn through Cardea's own path (phone bridge, relay session, host, engine, model adapter,
// voice adapter), with the time of each step. Only the listener is played: it hands over the caller's words as final
// at a known moment. Invented names only. The model and the voice are whatever is passed in, real or played.
import { type ContactRef, firstNumberLimits, type LlmAdapter, type TtsAdapter } from '@cardea/conversation';
import { mediaBridge } from '../../src/adapters/channel/phone-plivo/media.js';
import { adapterSpeech } from '../../src/adapters/channel/phone-plivo/voice.js';
import { createRelaySession } from '../../src/adapters/voice-runtime/carrier-speech/session.js';
import { createConversationHost } from '../../src/channels/host.js';
import type { PublicSocket } from '../../src/contracts/public-routes.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { parseScreeningConfig } from '../../src/screening/index.js';
import { recordingSink } from '../calls/support.js';
import { waitFor } from '../support/fake-carrier-net.js';

const CONTACT: ContactRef = Object.freeze({ contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' });

/** Four short calls, each a different kind of caller. */
export const CALLS: readonly (readonly string[])[] = [
  [
    'Hi, my name is Riley Sample.',
    'I am with Northbridge Partners. We need help with our invoicing, it takes three people a whole week.',
    'We would like to get it down to one day.',
    'What does something like that usually cost?',
  ],
  [
    'Hello, who am I speaking to?',
    'This is Casey Placeholder from Example Books. What do you actually do?',
    'Do you also build phone apps?',
    'Okay. Could somebody call me back about it tomorrow? My number is 202 555 0147.',
  ],
  [
    'Hey there. We sell office furniture, and I wanted to show you our new desks.',
    'It is Jordan Invented, from Sample Desks.',
    'We could give you a very good price for the first order.',
    'Can I send you a brochure?',
  ],
  [
    'Hi, is this a real person?',
    'Fine. I am Alex Fictional and I am looking for a job as a developer.',
    'I have done Java and Python for about six years.',
    'Do you have anything open at the moment?',
  ],
];

export interface TurnTimes {
  /** Milliseconds from the caller's final words. */
  request?: number;
  firstToken?: number;
  firstWords?: number;
  firstSentence?: number;
  modelDone?: number;
  toVoice?: number;
  sound?: number;
  said: string;
  inputTokens?: number;
  cachedTokens?: number;
  outputTokens?: number;
}

/** The text the model has written so far in a Gemini answer, whole or as server-sent events. */
export function watchModel(
  times: () => TurnTimes | undefined,
  now: () => number,
  through: typeof fetch = fetch,
): typeof fetch {
  return async (input, init) => {
    const mark = times();
    if (mark !== undefined) mark.request ??= now();
    const response = await through(input, init);
    if (mark === undefined || !response.body) return response;
    const [ours, theirs] = response.body.tee();
    void (async () => {
      const text = new TextDecoder();
      let raw = '';
      const written = (): string =>
        [...raw.matchAll(/"text"\s*:\s*("(?:[^"\\]|\\.)*")/g)].map((one) => JSON.parse(one[1] as string)).join('');
      for await (const bytes of ours) {
        raw += text.decode(bytes, { stream: true });
        const answer = written();
        if (answer !== '') mark.firstToken ??= now();
        const say = /"say"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(answer)?.[1] ?? '';
        if (say !== '') mark.firstWords ??= now();
        if (/[.!?](?:\s|$)/.test(say)) mark.firstSentence ??= now();
      }
      mark.modelDone ??= now();
      const count = (name: string) =>
        Number([...raw.matchAll(new RegExp(`"${name}":\\s*(\\d+)`, 'g'))].at(-1)?.[1] ?? 0);
      mark.inputTokens = count('promptTokenCount');
      mark.cachedTokens = count('cachedContentTokenCount');
      mark.outputTokens = count('candidatesTokenCount');
    })().catch(() => {});
    return new Response(theirs, { status: response.status, headers: response.headers });
  };
}

export const speedConfig = () => ({
  ...parseScreeningConfig({
    receptionistName: 'Example Studio',
    operatorSegments: ['Small companies whose office work takes too long', 'Independent publishers'],
    fitCriteria: ['Has a project starting within three months', 'Knows which work should get faster'],
    questions: [
      { id: 'name', ask: 'May I have your name?', required: true },
      { id: 'company', ask: 'Which company are you with?', required: true },
      { id: 'reason', ask: 'What is the call about?', required: false },
      { id: 'email', ask: 'What is your email address?', required: false },
    ],
    forwardTargets: [{ id: 'studio-desk', label: 'Studio desk', e164: '+44 20 7946 0123' }],
  }),
  houseRules: {
    pricesFromKnowledge: true,
    askOnePager: true,
    partnerDirection: false,
    questionsFirst: { project: 2, job: 0, partner: 0, other: 0 },
  },
  sellers: { signs: ['offers a product or a service', 'wants to show us something'], keepLimit: 6 },
});

export interface RigOptions {
  llm: LlmAdapter;
  /** Speaks the first part of a reply; the rest of it is silence, so that it costs nothing. */
  voice: TtsAdapter;
  lines: readonly string[];
  begun(times: TurnTimes, now: () => number): void;
  /** The voice starts on the first sentence while the rest is still written, as on the phone. */
  ahead?: boolean;
  /** A second between the turns, as a caller leaves; it decides whether connections stay open. */
  pauseMs?: number;
}

const SILENCE = Buffer.alloc(3200, 0xff);

/** One call; the times of each turn. */
export async function timedCall(opts: RigOptions): Promise<TurnTimes[]> {
  const clock = { now: Date.now };
  const safety = createSafetyFactories({
    limits: firstNumberLimits,
    clock,
    secrets: () => [],
    internalNames: () => [],
  });
  const host = createConversationHost({
    loadConfig: async () => speedConfig() as never,
    llm: async () => opts.llm,
    clock,
    newId: () => 'speed-1',
    outcomeSink: recordingSink(),
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits: firstNumberLimits,
    wordsAhead: opts.ahead === true,
  });
  const live = await host.begin({ channelSessionRef: 'speed', contact: CONTACT });
  let open = true;
  let current: TurnTimes | undefined;
  let start = 0;
  let parts = 0;
  let answered = 0;
  const now = () => Math.round(performance.now() - start);
  const closed: (() => void)[] = [];
  let bridge: ReturnType<typeof mediaBridge>;
  const socket: PublicSocket = {
    onMessage() {},
    onClose: (fn) => closed.push(fn),
    isOpen: () => open,
    close() {
      if (!open) return;
      open = false;
      for (const fn of closed) fn();
    },
    send(frame) {
      const message = JSON.parse(frame);
      if (message.event === 'playAudio' && current !== undefined) current.sound ??= now();
      if (message.event === 'checkpoint') {
        answered += 1;
        queueMicrotask(() =>
          bridge.frame(JSON.stringify({ event: 'playedStream', streamId: 'stream', name: message.name })),
        );
      }
    },
  };
  let hear: (text: string) => void = () => {};
  const spoken = adapterSpeech(opts.voice, {
    listen(receive) {
      hear = (text) => receive(text, true);
      return { audio() {}, close() {} };
    },
    async speak() {
      throw new Error('the voice failed');
    },
  });
  const speech = {
    ...spoken,
    async *stream(text: string, signal: AbortSignal) {
      const first = parts++ === 0;
      if (current !== undefined) {
        current.toVoice ??= now();
        current.said = `${current.said} ${text}`.trim();
      }
      if (first && spoken.stream) yield* spoken.stream(text, signal);
      else yield SILENCE;
    },
  };
  bridge = mediaBridge(socket, 'stream', 'call', speech);
  const session = createRelaySession(bridge.relay, live, {
    clock,
    timers: { setInterval, clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout) },
    contact: CONTACT,
    onEvent() {},
    waitLineAfterMs: 45_000,
  });
  const out: TurnTimes[] = [];
  try {
    for (const line of opts.lines) {
      if (!open) break;
      const mine: TurnTimes = { said: '' };
      current = mine;
      parts = 0;
      answered = 0;
      start = performance.now();
      opts.begun(mine, now);
      hear(line);
      await waitFor(() => (mine.sound !== undefined && mine.modelDone !== undefined) || !open, 20_000);
      // The rest of the reply is silence; it is over once nothing new was played for a moment.
      for (let before = -1; before !== answered && open; ) {
        before = answered;
        await new Promise((done) => setTimeout(done, 250));
      }
      out.push(mine);
      await new Promise((done) => setTimeout(done, opts.pauseMs ?? 0));
    }
  } finally {
    socket.close(1000);
    await session.done;
  }
  return out;
}
