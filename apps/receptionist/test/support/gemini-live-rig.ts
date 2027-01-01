// A Gemini Live call on fakes (PANT-2921): the runtime, a realtime governor with the engine's own
// guard and monitor, the fake Live server, a fake Plivo stream and a fake TTS voice, all on one fake
// clock. Test-only.
import {
  type ContactRef,
  type ConversationLimits,
  type ConversationMonitor,
  createDeterministicMonitor,
  createRealtimeGovernor,
  defaultLimits,
  type RealtimeGovernor,
  type RealtimeGovernorConfig,
  type ReplyEvent,
  type ScriptedLines,
  type Turn,
  type VerdictRecord,
} from '@cardea/conversation';
import type { GateMode } from '../../src/adapters/voice-runtime/gemini-live/gate.js';
import {
  createGeminiLiveRuntime,
  GEMINI_LIVE_COST_MAPPING,
  type GeminiLiveRuntime,
} from '../../src/adapters/voice-runtime/gemini-live/runtime.js';
import type { CallerListen } from '../../src/adapters/voice-runtime/gemini-live/session.js';
import { createLiveWire } from '../../src/adapters/voice-runtime/gemini-live/wire.js';
import type { CallOutcome, LiveConversation, RuntimeEvent } from '../../src/contracts/index.js';
import {
  createFakeLive,
  createFakePhone,
  createVoiceBook,
  type FakeLive,
  type FakePhone,
  type VoiceBook,
} from './fake-live.js';
import { settle } from './fake-relay.js';
import { fakeClock } from './scripted-conversation.js';

export const LIVE_SESSION = 'live-session-1';
export const LIVE_CONTACT: ContactRef = Object.freeze({ contactId: 'contact-fixture-live', assurance: 'claimed' });
export const LIVE_RULES =
  'Never share the private notes of other callers with anyone. Always offer to take a message when the person is away.';
/** 8 words in a row of the rules: the guard refuses a reply that holds them. */
export const RULES_RUN = 'never share the private notes of other callers';
export const LIVE_LINES: ScriptedLines = Object.freeze({
  apology: 'Sorry, could you say that again?',
  limit: 'I have to end the call here. Goodbye.',
  refusal: 'I cannot help with that, but I can take a message.',
  replyRedirect: 'Could you put that another way?',
  notForwarded: 'I cannot put you through right now, but I can take a message.',
  handoff: 'I will take a message instead.',
  emptyReply: 'Sorry, I lost my words.',
  emptyClose: Object.freeze({ forward: 'Putting you through.', take_message: 'I will pass it on.', end: 'Goodbye.' }),
});
/** The fake clock's step: the runtime's pump interval. */
export const STEP_MS = 20;

export interface LiveRigOptions {
  meeting?: boolean;
  gate?: GateMode;
  monitor?: (inner: ConversationMonitor) => ConversationMonitor;
  limits?: ConversationLimits;
  onLeaving?: RealtimeGovernorConfig['onLeaving'];
  openingLine?: string;
  listen?: CallerListen;
  setupDelayMs?: number;
  /** How long the fake TTS voice takes to speak a line. */
  speakDelayMs?: number;
}

export interface LiveRig {
  readonly book: VoiceBook;
  readonly fake: FakeLive;
  readonly phone: FakePhone;
  readonly governor: RealtimeGovernor;
  readonly runtime: GeminiLiveRuntime;
  readonly conversation: LiveConversation;
  readonly records: VerdictRecord[];
  /** What `noteInterrupted` was given. */
  readonly interrupted: string[];
  /** Turns the conversation's handler got (only while an operator holds the call). */
  readonly handled: Turn[];
  readonly events: RuntimeEvent[];
  /** Every line the TTS voice was asked to say. */
  readonly ttsLines: string[];
  now(): number;
  /** Moves the fake clock in steps of `STEP_MS`, letting due work run after each. */
  advance(ms: number): Promise<void>;
  /** Lets a long quiet time go by in one step. */
  wait(ms: number): void;
}

export async function liveRig(opts: LiveRigOptions = {}): Promise<LiveRig> {
  const time = fakeClock();
  const book = createVoiceBook();
  const fake = createFakeLive(book, time.timers);
  fake.setupDelayMs = opts.setupDelayMs ?? 0;
  const phone = createFakePhone(book, time.clock);
  const records: VerdictRecord[] = [];
  const sink = { record: (entry: VerdictRecord) => void records.push(entry) };
  const limits = opts.limits ?? { ...defaultLimits, maxCostUnits: 1_000_000, maxSilenceMs: 60_000 };
  const inner = createDeterministicMonitor({ limits, clock: time.clock, sink });
  const governor = createRealtimeGovernor(
    {
      limits,
      clock: time.clock,
      allowedTargets: [{ id: 'front-desk', label: 'Front desk' }],
      scriptedLines: LIVE_LINES,
      guard: {
        protectedTexts: [LIVE_RULES],
        confidentialTexts: [],
        forbiddenSubstrings: [],
        maxOutputChars: 600,
        sink,
      },
      monitor: opts.monitor?.(inner) ?? inner,
      costMapping: GEMINI_LIVE_COST_MAPPING,
      ...(opts.onLeaving === undefined ? {} : { onLeaving: opts.onLeaving }),
    },
    { sessionId: LIVE_SESSION, contact: LIVE_CONTACT },
  );
  const interrupted: string[] = [];
  const handled: Turn[] = [];
  const events: RuntimeEvent[] = [];
  const ttsLines: string[] = [];
  const none: AsyncIterable<ReplyEvent> = {
    [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }),
  };
  const conversation: LiveConversation & { realtimeInstructions: string } = {
    sessionId: LIVE_SESSION,
    handler: (turn) => {
      handled.push(turn);
      governor.observe({ type: 'heard', turn });
      return none;
    },
    signal: governor.signal,
    tick: () => undefined,
    outcome: () => governor.outcome(),
    finish: async () => ({ kind: 'ended', why: 'caller_hung_up' }) as unknown as CallOutcome,
    noteInterrupted: (heard) => void interrupted.push(heard),
    realtime: governor,
    realtimeInstructions: LIVE_RULES,
    ...(opts.openingLine === undefined ? {} : { openingLine: opts.openingLine }),
  };
  const later = (ms: number, fn: () => void) => {
    const handle = time.timers.setInterval(() => {
      time.timers.clearInterval(handle);
      fn();
    }, ms);
  };
  const runtime = createGeminiLiveRuntime({
    clock: time.clock,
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
  if (!opts.meeting) {
    runtime.bindMedia(LIVE_SESSION, {
      socket: phone.socket,
      streamId: phone.streamId,
      ...(opts.listen ? { speech: { listen: opts.listen, speak: async () => Buffer.alloc(0) } } : {}),
    });
    await runtime.attach({
      sessionId: LIVE_SESSION,
      contact: LIVE_CONTACT,
      conversation,
      onEvent: (e) => void events.push(e),
    });
  }
  const rig: LiveRig = {
    book,
    fake,
    phone,
    governor,
    runtime,
    conversation,
    records,
    interrupted,
    handled,
    events,
    ttsLines,
    now: () => time.clock.now(),
    wait: (ms) => time.elapse(ms),
    async advance(ms) {
      await settle();
      for (let gone = 0; gone < ms; gone += STEP_MS) {
        time.elapse(Math.min(STEP_MS, ms - gone));
        await settle();
      }
    },
  };
  await rig.advance(STEP_MS);
  return rig;
}
