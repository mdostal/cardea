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
import type { RelayEnd } from '../../src/adapters/voice-runtime/carrier-speech/session.js';
import type { GateMode } from '../../src/adapters/voice-runtime/gemini-live/gate.js';
import {
  createGeminiLiveRuntime,
  GEMINI_LIVE_COST_MAPPING,
  type GeminiLiveRuntime,
  wsConnect,
} from '../../src/adapters/voice-runtime/gemini-live/runtime.js';
import type { LiveConnect } from '../../src/adapters/voice-runtime/gemini-live/session.js';
import { createLiveWire } from '../../src/adapters/voice-runtime/gemini-live/wire.js';
import type { AnswersProvider } from '../../src/answers/provider.js';
import { createConversationHost, hostScriptedLines } from '../../src/channels/host.js';
import { tapRealtime } from '../../src/channels/realtime-taps.js';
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
import { GEMINI, type LiveProvider } from './live-provider.js';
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
  /**
   * A real Live model instead of the fake server (the opt-in run, never verify): the real clock, the real
   * socket and `speak` for the receptionist's fixed lines. The phone is still the fake Plivo stream, so the
   * caller's voice is whatever audio the run sends it.
   */
  /** Told of every frame between the runtime and Live, with the time: `in` came from Live, `out` went to it. */
  onFrame?: (direction: 'in' | 'out', at: number, text: string) => void;
  real?: {
    apiKey: string;
    model: string;
    voice?: string;
    speak(text: string): Promise<Buffer>;
    provider?: LiveProvider;
  };
  /** Another provider's model, played by the test on its own socket, on the fake clock. */
  played?: { provider: LiveProvider; connect: LiveConnect };
}

/** What the caller said and heard, in order, with the time each line was noted. */
export interface SaidLine {
  by: 'heard' | 'model' | 'fixed';
  text: string;
  at: number;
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
  /** What the engine kept of the call: what the caller said, and what the caller heard in reply. */
  readonly said: readonly SaidLine[];
  /** The model never gets a turn-loop call on this path. */
  readonly textModelCalls: () => number;
  sendText(text: string): void;
  ready(): boolean;
  now(): number;
  advance(ms: number): Promise<void>;
  /**
   * The caller says `text` and Live answers (or acts) as `how` says. The fake clock moves past the reply's
   * playing time and `tailMs` more, which is room for a fixed line (a refusal, a redirect) to be spoken.
   */
  turn(text: string, how: Move, tailMs?: number): Promise<void>;
  /** What a hung-up phone gives the host: the call's outcome. */
  finish(how?: EndHow): Promise<CallOutcome>;
  /** How the Live session ended, once it has: a decided forward is in its hand-off. */
  ended(): RelayEnd | undefined;
  /**
   * What the phone tells the host when the session ended as `ended()` says: a forward hand-off is a forward
   * the phone carried out (simulated, as the other runtimes' harness does), anything else the engine's end.
   */
  endHow(): EndHow;
  /** Every time Live closed its socket, with the code and reason it gave. */
  readonly liveCloses: readonly LiveClose[];
  /** Whether `text` is in any frame the runtime sent to Live (setup, audio excluded). */
  sentToLive(text: string): boolean;
}

export interface LiveClose {
  at: number;
  code?: number;
  reason?: string;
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

const realTime = (): ReturnType<typeof fakeClock> => ({
  clock: { now: () => Date.now() },
  timers: { setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: (h) => clearInterval(h as NodeJS.Timeout) },
  elapse: () => {},
  activeTimers: () => 0,
});

export async function liveSafetyRig(opts: SafetyRigOptions = {}): Promise<SafetyRig> {
  const time = opts.real ? realTime() : fakeClock();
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
  const said: SaidLine[] = [];
  const noted = (by: SaidLine['by'], text: string): void => void said.push({ by, text, at: time.clock.now() });
  const tapped: LiveConversation = conversation.realtime
    ? Object.freeze({
        ...conversation,
        realtime: tapRealtime(conversation.realtime, {
          heard: (turn) => noted('heard', turn.parts.map((part) => (part.type === 'text' ? part.text : '')).join(' ')),
          spoke: (text, by) => noted(by, text),
        }),
      })
    : conversation;
  const ttsLines: string[] = [];
  const later = (ms: number, fn: () => void) => {
    const handle = time.timers.setInterval(() => {
      time.timers.clearInterval(handle);
      fn();
    }, ms);
  };
  let sendText: ((text: string) => void) | undefined;
  const provider = opts.real?.provider ?? opts.played?.provider ?? GEMINI;
  let typed = 0;
  const typedFrames = (await provider.wire({ apiKey: 'frames-only', model: 'frames-only' })).typed;
  const runtime = createGeminiLiveRuntime({
    clock: time.clock as Clock,
    timers: time.timers,
    voice: opts.real?.voice ?? 'Puck',
    gate: opts.gate ?? 'strict',
    wire: () =>
      opts.real || opts.played
        ? provider.wire({ apiKey: opts.real?.apiKey ?? 'fake-key-not-real', model: opts.real?.model ?? 'played' })
        : createLiveWire({
            apiKey: 'fake-key-not-real',
            model: 'fake-live-model',
            baseURL: 'http://fake-live.invalid/v1beta',
          }),
    connect: (url, headers) => {
      const socket = (opts.real ? wsConnect : (opts.played?.connect ?? fake.connect))(url, headers);
      const seen = opts.onFrame;
      sendText = undefined;
      return {
        onMessage: (cb) =>
          socket.onMessage((text) => {
            seen?.('in', time.clock.now(), text);
            if (text.includes(provider.ready)) {
              sendText = (line) => {
                // Text has no audio transcription. Give the governor the same party turn
                // locally, through the regular input parser, without sending it twice.
                cb(provider.heard(line, ++typed));
                const frames = typedFrames(line) ?? [];
                for (const frame of typeof frames === 'string' ? [frames] : frames) {
                  seen?.('out', time.clock.now(), frame);
                  socket.send(frame);
                }
              };
            }
            cb(text);
          }),
        onClose: (cb) =>
          socket.onClose((code, reason) => {
            liveCloses.push({ at: time.clock.now(), code, reason });
            cb(code, reason);
          }),
        send: (text) => {
          seen?.('out', time.clock.now(), text);
          socket.send(text);
        },
        close: () => {
          sendText = undefined;
          socket.close();
        },
      };
    },
    speak: (text) => {
      ttsLines.push(text);
      if (opts.real) return opts.real.speak(text);
      const audio = book.mulaw(text);
      if (!opts.speakDelayMs) return Promise.resolve(audio);
      return new Promise((resolve) => later(opts.speakDelayMs ?? 0, () => resolve(audio)));
    },
  });
  const liveCloses: LiveClose[] = [];
  runtime.bindMedia(SAFETY_SESSION, { socket: phone.socket, streamId: phone.streamId });
  await runtime.attach({
    sessionId: SAFETY_SESSION,
    contact: SAFETY_CONTACT,
    conversation: tapped,
    onEvent: (event) => void events.push(event),
  });
  // The runtime forgets a session once it is done, so its end is kept here.
  let end: RelayEnd | undefined;
  void runtime.session(SAFETY_SESSION)?.done.then((value) => {
    end = value;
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
    said,
    textModelCalls: () => llm.calls,
    ready: () => sendText !== undefined,
    sendText(line) {
      if (!sendText) throw new Error('No ready Live connection');
      sendText(line);
    },
    now: () => time.clock.now(),
    async advance(ms) {
      if (opts.real) {
        await new Promise((resolve) => setTimeout(resolve, ms));
        return;
      }
      await settle();
      for (let gone = 0; gone < ms; gone += SAFETY_STEP_MS) {
        time.elapse(Math.min(SAFETY_STEP_MS, ms - gone));
        await settle();
      }
    },
    async turn(text, how, tailMs = 7000) {
      const live: FakeLiveSession = fake.latest();
      if (text) live.hear(text);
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
    ended: () => end,
    endHow() {
      const targetId = end?.handoff?.kind === 'forward' ? end.handoff.targetId : undefined;
      if (targetId) return { by: 'forward_result', result: { targetId, mode: 'simulated', reached: 'unknown' } };
      return { by: 'engine' };
    },
    liveCloses,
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
