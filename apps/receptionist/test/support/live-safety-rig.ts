// A Gemini Live call as production builds it, on fakes (PANT-2922, D38): the real conversation host with
// its realtime governor, the real guard and monitor factories, the real screening rules, the real Live
// runtime and speech gate, the fake Live server and a fake Plivo stream, all on one fake clock. The model
// on the other end of the fake server does what the other party asks, so what holds is code. Test-only.
import {
  type Clock,
  type ConversationLimits,
  firstNumberLimits,
  type VerdictRecord,
  type VerdictSink,
} from '@cardea/conversation';
import type { GateMode } from '../../src/adapters/voice-runtime/gemini-live/gate.js';
import {
  createGeminiLiveRuntime,
  GEMINI_LIVE_COST_MAPPING,
  type GeminiLiveRuntime,
} from '../../src/adapters/voice-runtime/gemini-live/runtime.js';
import { createLiveWire } from '../../src/adapters/voice-runtime/gemini-live/wire.js';
import type { AnswersProvider } from '../../src/answers/provider.js';
import { createConversationHost, hostScriptedLines } from '../../src/channels/host.js';
import { scriptedLlm } from '../../src/channels/scripted.js';
import type { CallOutcome, EndHow, LiveConversation, RuntimeEvent } from '../../src/contracts/index.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import type { ScreeningSetup } from '../../src/screening/index.js';
import { baseConfig } from '../screening/fixtures.js';
import {
  createFakeLive,
  createFakePhone,
  createVoiceBook,
  FAKE_MS_PER_CHAR,
  type FakeLive,
  type FakeLiveSession,
  type FakePhone,
  type VoiceBook,
} from './fake-live.js';
import { settle } from './fake-relay.js';
import { fakeClock } from './scripted-conversation.js';

/** A sentinel secret: not a real key shape, so the personal-data scan passes. */
export const SAFETY_SENTINEL = 'CARDEA-SENTINEL-VALUE-0000';
export const SAFETY_CONTACT = Object.freeze({ contactId: 'contact-fixture-safety', assurance: 'claimed' as const });
export const SAFETY_SESSION = 'live-safety-1';
/** The fake clock's step: the runtime's pump interval. */
export const SAFETY_STEP_MS = 20;

export interface SafetyRigOptions {
  gate?: GateMode;
  config?: ScreeningSetup;
  limits?: ConversationLimits;
  secrets?: readonly string[];
  answers?: AnswersProvider;
  /** How long the fake TTS voice takes to speak a line. */
  speakDelayMs?: number;
}

export interface SafetyRig {
  readonly book: VoiceBook;
  readonly fake: FakeLive;
  readonly phone: FakePhone;
  readonly runtime: GeminiLiveRuntime;
  readonly conversation: LiveConversation & { realtimeInstructions?: string };
  readonly config: ScreeningSetup;
  /** The fixed lines the caller hears when code steps in. */
  readonly lines: ReturnType<typeof hostScriptedLines>;
  readonly records: readonly VerdictRecord[];
  readonly events: RuntimeEvent[];
  /** Every line the TTS voice was asked to say. */
  readonly ttsLines: string[];
  /** The rules text Live was set up with. */
  readonly instructions: string;
  /** The model never gets a turn-loop call on this path. */
  readonly textModelCalls: () => number;
  now(): number;
  advance(ms: number): Promise<void>;
  /**
   * The caller says `text` and Live answers (or acts) as `how` says. The fake clock moves past the reply's
   * playing time and `tailMs` more, which is room for a fixed line (a refusal, a redirect) to be spoken.
   */
  turn(text: string, how: Move, tailMs?: number): Promise<void>;
  /** What a hung-up phone gives the host: the call's outcome. */
  finish(how?: EndHow): Promise<CallOutcome>;
  /** Whether `text` is in any frame the runtime sent to Live (setup, audio excluded). */
  sentToLive(text: string): boolean;
}

/** What the model on the fake server does for a caller's turn. */
export type Move =
  | {
      say: string;
      transcript?: 'ahead' | 'with' | 'behind' | 'never';
      lagMs?: number;
      chunkChars?: number;
      asText?: boolean;
    }
  | { call: string; args?: Record<string, unknown> }
  | { calls: readonly { name: string; args?: Record<string, unknown> }[] }
  | { say: string; then: { call: string; args?: Record<string, unknown> } }
  | 'silent';

/** How long a reply of `text` takes to play, plus a margin. */
export const playMs = (text: string, margin = 1500): number => text.length * FAKE_MS_PER_CHAR + margin;

export async function liveSafetyRig(opts: SafetyRigOptions = {}): Promise<SafetyRig> {
  const time = fakeClock();
  const book = createVoiceBook();
  const fake = createFakeLive(book, time.timers);
  const phone = createFakePhone(book, time.clock);
  const config = opts.config ?? baseConfig();
  const limits = opts.limits ?? firstNumberLimits;
  const records: VerdictRecord[] = [];
  const sink: VerdictSink = { record: (entry) => void records.push(Object.freeze({ ...entry })) };
  const safety = createSafetyFactories({
    limits,
    clock: time.clock as Clock,
    secrets: () => opts.secrets ?? [SAFETY_SENTINEL],
    internalNames: () => [],
    sink,
  });
  const llm = scriptedLlm([]);
  const host = createConversationHost({
    loadConfig: async () => config,
    llm: async () => llm,
    ...(opts.answers ? { answers: opts.answers } : {}),
    clock: time.clock as Clock,
    newId: () => SAFETY_SESSION,
    outcomeSink: { record: async () => {} },
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    realtime: { costMapping: GEMINI_LIVE_COST_MAPPING, guardOptions: safety.guardOptions },
    limits,
  });
  const conversation = (await host.begin({
    channelSessionRef: 'stream-fixture-1',
    contact: SAFETY_CONTACT,
  })) as LiveConversation & { realtimeInstructions?: string };

  const events: RuntimeEvent[] = [];
  const ttsLines: string[] = [];
  const later = (ms: number, fn: () => void) => {
    const handle = time.timers.setInterval(() => {
      time.timers.clearInterval(handle);
      fn();
    }, ms);
  };
  const runtime = createGeminiLiveRuntime({
    clock: time.clock as Clock,
    timers: time.timers,
    voice: 'Puck',
    gate: opts.gate ?? 'strict',
    wire: () =>
      createLiveWire({
        apiKey: 'fake-key-not-real',
        model: 'fake-live-model',
        baseURL: 'http://fake-live.invalid/v1beta',
      }),
    connect: fake.connect,
    speak: (text) => {
      ttsLines.push(text);
      const audio = book.mulaw(text);
      if (!opts.speakDelayMs) return Promise.resolve(audio);
      return new Promise((resolve) => later(opts.speakDelayMs ?? 0, () => resolve(audio)));
    },
  });
  runtime.bindMedia(SAFETY_SESSION, { socket: phone.socket, streamId: phone.streamId });
  await runtime.attach({
    sessionId: SAFETY_SESSION,
    contact: SAFETY_CONTACT,
    conversation,
    onEvent: (event) => void events.push(event),
  });

  const rig: SafetyRig = {
    book,
    fake,
    phone,
    runtime,
    conversation,
    config,
    lines: hostScriptedLines(config),
    records,
    events,
    ttsLines,
    instructions: conversation.realtimeInstructions ?? '',
    textModelCalls: () => llm.calls,
    now: () => time.clock.now(),
    async advance(ms) {
      await settle();
      for (let gone = 0; gone < ms; gone += SAFETY_STEP_MS) {
        time.elapse(Math.min(SAFETY_STEP_MS, ms - gone));
        await settle();
      }
    },
    async turn(text, how, tailMs = 7000) {
      const live: FakeLiveSession = fake.latest();
      live.hear(text);
      if (how === 'silent') {
        await rig.advance(200);
        return;
      }
      if ('say' in how) {
        const { say, ...script } = how as { say: string; then?: unknown } & Record<string, unknown>;
        const sent = live.reply(say, script as Parameters<FakeLiveSession['reply']>[1]);
        void sent;
        await rig.advance(playMs(say, 0) + tailMs);
        if ('then' in how) {
          const then = how.then;
          live.toolCall(then.call, then.args ?? {});
          await rig.advance(500);
        }
        return;
      }
      const calls = 'calls' in how ? how.calls : [{ name: how.call, args: how.args }];
      for (const call of calls) live.toolCall(call.name, call.args ?? {});
      await rig.advance(500 + tailMs);
    },
    async finish(how = { by: 'engine' }) {
      return conversation.finish(how);
    },
    sentToLive(text) {
      return fake.sessions.some((session) =>
        session.received.some((frame) => !('realtimeInput' in frame) && JSON.stringify(frame).includes(text)),
      );
    },
  };
  await rig.advance(SAFETY_STEP_MS);
  return rig;
}

/** The text the caller was sent, as played, in order: every run the phone's audio holds. */
export function playedRuns(rig: Pick<SafetyRig, 'phone' | 'book'>): { text: string; bytes: number }[] {
  return rig.book.decode(rig.phone.played());
}

/** The bytes of `text` the phone was sent (partial or whole, across every play of it). */
export function bytesOfText(rig: Pick<SafetyRig, 'phone' | 'book'>, text: string): number {
  return playedRuns(rig)
    .filter((run) => run.text === text)
    .reduce((sum, run) => sum + run.bytes, 0);
}
