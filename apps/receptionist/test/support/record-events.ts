// Scripted conversations replayed through the event-decorated stub host
// (ui-event-model). The two recordings are saved as fixtures under
// test/fixtures/events/ for the UI stories; `fixtures.test.ts` in
// test/events fails when they drift, and `CARDEA_RECORD_EVENT_FIXTURES=1`
// rewrites them. Placeholder names, the fictional 555-01xx range and
// example.com only.
import type { ConversationOutcome, RecordingControl, ReplyEvent, Turn } from '@cardea/conversation';
import type {
  CallOutcome,
  ConversationHost,
  ForwardResult,
  LiveChannelAdapter,
  MessageRecord,
  OutcomeSink,
  ResolvedTarget,
  RuntimeEvent,
} from '../../src/contracts/index.js';
import { type ConversationEventBus, composeEvents, createEventBus } from '../../src/events/index.js';
import type { ConversationEvent } from '../../src/events/types.js';
import { createStubHost, type StubScript } from './stub-host.js';

/** A secret the fake channel holds; no event may ever carry it. */
export const EVENT_SECRET_SENTINEL = 'event-secret-sentinel-7c1f0e';

/** The forward target as core resolves it. Its number must never appear in an event. */
export const FORWARD_TARGET: ResolvedTarget = { id: 'front-desk', label: 'Front desk', e164: '+12025550147' };

export const SCOPE_ID = 'rc-events-test';
export const CHANNEL = { id: 'phone-test', kind: 'live' as const };

/** A clock the test moves by hand. */
export function fakeClock(start = Date.parse('2026-12-12T10:00:00.000Z')) {
  let now = start;
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
  };
}

export type FakeClock = ReturnType<typeof fakeClock>;

/** A text turn from the party. */
export function partyTurn(sessionId: string, text: string): Turn {
  return {
    sessionId,
    contact: { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' },
    modality: 'text',
    parts: [{ type: 'text', text, origin: 'party' }],
  };
}

/** A fake live channel: forwarding reaches the target, unless told to fail. */
export function fakeLiveChannel(behaviour: { fail?: boolean; reached?: ForwardResult['reached'] } = {}) {
  const forwarded: { sessionId: string; e164: string }[] = [];
  const channel: LiveChannelAdapter & { apiKey: string; forwarded: typeof forwarded } = {
    apiKey: EVENT_SECRET_SENTINEL,
    forwarded,
    traits: { kind: 'live', features: ['audio', 'dtmf'] },
    async run() {},
    async dispose() {},
    async forward(sessionId, target, mode) {
      forwarded.push({ sessionId, e164: target.e164 });
      if (behaviour.fail) throw new Error('carrier refused the transfer');
      return { targetId: target.id, mode, reached: behaviour.reached ?? 'yes' };
    },
  };
  return channel;
}

/** An outcome sink that keeps what it was given. */
export function memoryOutcomeSink(): OutcomeSink & { entries: Parameters<OutcomeSink['record']>[0][] } {
  const entries: Parameters<OutcomeSink['record']>[0][] = [];
  return {
    entries,
    async record(entry) {
      entries.push(entry);
    },
  };
}

export function fakeRecording(): RecordingControl & { stopped: string[] } {
  const stopped: string[] = [];
  return {
    stopped,
    async stop(sessionId) {
      stopped.push(sessionId);
    },
  };
}

/**
 * Like the real host (s1-console-channel), `finish` passes the call outcome
 * to the `OutcomeSink` before it resolves. `message` builds the record kept
 * for a `message_taken` outcome.
 */
export function hostWithOutcomeSink(
  inner: ConversationHost,
  sink: OutcomeSink | undefined,
  message?: (sessionId: string, outcome: CallOutcome) => MessageRecord | undefined,
): ConversationHost {
  return {
    async begin(init) {
      const conversation = await inner.begin(init);
      return {
        get sessionId() {
          return conversation.sessionId;
        },
        get signal() {
          return conversation.signal;
        },
        handler: conversation.handler,
        tick: () => conversation.tick(),
        outcome: () => conversation.outcome(),
        async finish(how) {
          const outcome = await conversation.finish(how);
          await sink?.record({
            sessionId: conversation.sessionId,
            contactId: init.contact.contactId,
            callerAssurance: init.contact.assurance,
            outcome,
            message: message?.(conversation.sessionId, outcome),
          });
          return outcome;
        },
      };
    },
  };
}

/** Drains a turn, returning the reply events. */
export async function runTurn(
  handler: (turn: Turn, signal: AbortSignal) => AsyncIterable<ReplyEvent>,
  turn: Turn,
): Promise<ReplyEvent[]> {
  const out: ReplyEvent[] = [];
  for await (const event of handler(turn, new AbortController().signal)) out.push(event);
  return out;
}

export interface Scenario {
  name: 'fit-forward' | 'no-fit-message';
  callerLabel: string;
  turns: readonly string[];
  replies: readonly string[];
  outcome: ConversationOutcome;
  runtime: readonly RuntimeEvent[];
}

export const MESSAGE_ID = 'msg-0001';

export const SCENARIOS: readonly Scenario[] = [
  {
    name: 'fit-forward',
    callerLabel: 'Alex Example',
    turns: [
      'Hi, this is Alex from Example Supplies.',
      'I am calling about the order we discussed last week.',
      'Yes, it is about delivery on Friday.',
    ],
    replies: [
      'Hello Alex, thanks for calling. What is this about?',
      'Thanks. Is this about an existing order?',
      'Thank you, I will put you through now.',
    ],
    outcome: { action: { type: 'forward', targetId: FORWARD_TARGET.id }, cause: 'decision' },
    runtime: [{ type: 'first_audio', atMs: 420 }],
  },
  {
    name: 'no-fit-message',
    callerLabel: 'Sam Placeholder',
    turns: [
      'Hello, I would like to talk about a business offer.',
      'It is a partnership idea for your company.',
      'Sure, please ask them to call me back at 555-0123.',
    ],
    replies: [
      'Hello, thanks for calling. How can I help?',
      'Thanks. They are not taking those calls right now; may I take a message?',
      'Got it, I will pass your message on. Goodbye.',
    ],
    outcome: {
      action: {
        type: 'take_message',
        message: {
          callerName: 'Sam Placeholder',
          callbackNumber: '555-0123',
          reason: 'partnership idea',
          note: 'Reach at sam@example.com',
        },
      },
      cause: 'decision',
    },
    runtime: [
      { type: 'first_audio', atMs: 380 },
      { type: 'silence', ms: 2500 },
    ],
  },
];

/** Replays one scenario through the decorated stub host on a fake clock and returns the events published. */
export async function recordScenario(
  scenario: Scenario,
  opts: { bus?: ConversationEventBus; clock?: FakeClock } = {},
): Promise<ConversationEvent[]> {
  const clock = opts.clock ?? fakeClock();
  const bus = opts.bus ?? createEventBus({ clock });
  const events: ConversationEvent[] = [];
  const unsubscribe = bus.subscribe({ scopeId: SCOPE_ID }, (e) => {
    events.push(e);
  });

  const forwarding = scenario.outcome.action.type === 'forward';
  const script: StubScript = {
    replies: scenario.replies,
    outcome: scenario.outcome,
    finish: (how, outcome) => {
      if (how.by === 'forward_result') return { kind: 'forwarded', ...how.result };
      if (outcome?.action.type === 'take_message')
        return { kind: 'message_taken', messageId: MESSAGE_ID, why: 'no_fit' };
      return { kind: 'ended', why: 'completed' };
    },
  };
  const stub = createStubHost(script);
  const message = (_sessionId: string, outcome: CallOutcome): MessageRecord | undefined => {
    if (outcome.kind !== 'message_taken' || scenario.outcome.action.type !== 'take_message') return undefined;
    return {
      id: outcome.messageId,
      contactId: 'ct_0123456789abcdef01234567',
      ...scenario.outcome.action.message,
      summary: 'Caller proposed a partnership and asked for a call back.',
      summaryProvenance: 'summary',
      createdAt: new Date(clock.now()).toISOString(),
    };
  };
  const composed = composeEvents({
    bus,
    meta: {
      scopeId: SCOPE_ID,
      channel: CHANNEL,
      clock,
      runtimeId: 'fake-runtime',
      modelId: 'fake-model',
      speech: () => ({ stt: 'fake-stt', tts: 'fake-tts' }),
      rulesHash: 'a'.repeat(64),
      controls: ['say', 'take', 'release', 'forward_now', 'end'],
    },
    outcomeSink: memoryOutcomeSink(),
    host: ({ outcomeSink }) => hostWithOutcomeSink(stub, outcomeSink, message),
    channel: fakeLiveChannel(),
  });

  const conversation = await composed.host.begin({
    channelSessionRef: `call-${scenario.name}`,
    contact: { contactId: 'ct_0123456789abcdef01234567', assurance: 'carrier_attested' },
    callerLabel: scenario.callerLabel,
  });
  const onEvent = composed.runtimeSink(conversation.sessionId);
  for (const e of scenario.runtime) onEvent(e);
  for (const text of scenario.turns) {
    clock.advance(1500);
    await runTurn(conversation.handler, partyTurn(conversation.sessionId, text));
  }
  conversation.tick();
  clock.advance(500);
  if (forwarding && composed.channel) {
    const result = await composed.channel.forward(conversation.sessionId, FORWARD_TARGET, 'cold');
    await conversation.finish({ by: 'forward_result', result });
  } else {
    await conversation.finish({ by: 'engine' });
  }
  unsubscribe();
  return events;
}

/** Every scenario's events, keyed by fixture file name. */
export async function recordAll(): Promise<Record<string, ConversationEvent[]>> {
  const out: Record<string, ConversationEvent[]> = {};
  for (const scenario of SCENARIOS) out[`${scenario.name}.events.json`] = await recordScenario(scenario);
  return out;
}
