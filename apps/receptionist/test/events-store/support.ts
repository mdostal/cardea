// Shared set-up for the event-store tests (ui-event-store-ops): a bus, live journal and live-calls
// view on a fake clock, and a scripted call replayed through `composeEvents` with `record`, so the
// call and its events are written to a receptionist's own file at call end. Placeholder text only.

import type { CallOutcome, MessageRecord } from '../../src/contracts/index.js';
import { type ConversationEventBus, createEventBus } from '../../src/events/bus.js';
import { composeEvents } from '../../src/events/compose.js';
import { createLiveJournal, LIVE_JOURNAL_DEFAULTS, type LiveJournal } from '../../src/events/journal.js';
import { createLiveCalls, type LiveCalls, type LiveCallTimers } from '../../src/events/live-calls.js';
import type { OperationServices } from '../../src/operations/types.js';
import type { ReceptionistStore } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { type Fixture, facts } from '../calls-store/fixtures.js';
import {
  CHANNEL,
  type FakeClock,
  fakeClock,
  fakeLiveChannel,
  fakeRecording,
  hostWithOutcomeSink,
  MESSAGE_ID,
  partyTurn,
  runTurn,
  type Scenario,
} from '../support/record-events.js';
import { createStubHost } from '../support/stub-host.js';

export interface Live {
  clock: FakeClock;
  bus: ConversationEventBus;
  journal: LiveJournal;
  calls: LiveCalls;
  /** One stub host per scenario, so every call gets its own session id (`stub-1`, `stub-2`, …). */
  hosts: Map<Scenario, ReturnType<typeof createStubHost>>;
}

/** Timers the test fires by hand, for the long poll. */
export function fakeTimers() {
  const pending = new Map<number, { at: number; fn: () => void }>();
  let next = 0;
  let now = 0;
  const timers: LiveCallTimers & { advance(ms: number): void; size(): number } = {
    setTimeout(fn, ms) {
      next += 1;
      pending.set(next, { at: now + ms, fn });
      return next;
    },
    clearTimeout(handle) {
      pending.delete(handle as number);
    },
    advance(ms) {
      now += ms;
      for (const [id, t] of [...pending]) {
        if (t.at <= now) {
          pending.delete(id);
          t.fn();
        }
      }
    },
    size: () => pending.size,
  };
  return timers;
}

export function liveSetup(timers?: LiveCallTimers): Live {
  const clock = fakeClock();
  const bus = createEventBus({ clock });
  const journal = createLiveJournal(bus, { ...LIVE_JOURNAL_DEFAULTS, clock });
  const calls = createLiveCalls({ bus, journal, ...(timers ? { timers } : {}) });
  return { clock, bus, journal, calls, hosts: new Map() };
}

/** Services whose `liveCalls` answers from `live`, keyed by each receptionist's id. */
export function withLiveCalls(f: Fixture, live: Live): OperationServices {
  return {
    ...f.services,
    liveCalls: async (_home, slug) => live.calls.access((await f.stores.get(slug as Slug)).receptionistId),
  };
}

export interface CallRun {
  sessionId: string;
  /** Says the next scripted turn; false when the script is done. */
  turn(): Promise<boolean>;
  stopRecording(): Promise<void>;
  finish(): Promise<CallOutcome>;
}

/** Begins a scripted call for `store`, written with its events to `store` at call end. */
export async function beginCall(live: Live, store: ReceptionistStore, scenario: Scenario): Promise<CallRun> {
  const stub =
    live.hosts.get(scenario) ??
    createStubHost({
      replies: scenario.replies,
      outcome: scenario.outcome,
      finish: (_how, outcome) =>
        outcome?.action.type === 'take_message'
          ? { kind: 'message_taken', messageId: MESSAGE_ID, why: 'no_fit' }
          : { kind: 'ended', why: 'completed' },
    });
  live.hosts.set(scenario, stub);
  const message = (_sessionId: string, outcome: CallOutcome): MessageRecord | undefined => {
    if (outcome.kind !== 'message_taken' || scenario.outcome.action.type !== 'take_message') return undefined;
    return {
      id: outcome.messageId,
      contactId: 'ct_0123456789abcdef01234567',
      ...scenario.outcome.action.message,
      summary: 'Caller proposed a partnership and asked for a call back.',
      summaryProvenance: 'summary',
      createdAt: new Date(live.clock.now()).toISOString(),
    };
  };
  const composed = composeEvents({
    bus: live.bus,
    meta: {
      scopeId: store.receptionistId,
      channel: CHANNEL,
      clock: live.clock,
      runtimeId: 'fake-runtime',
      modelId: 'fake-model',
      speech: () => ({ stt: 'fake-stt', tts: 'fake-tts' }),
      rulesHash: 'a'.repeat(64),
      controls: ['say', 'take', 'release', 'forward_now', 'end'],
    },
    record: {
      store,
      journal: live.journal,
      facts: () => facts(),
      now: () => new Date(live.clock.now()).toISOString(),
    },
    host: ({ outcomeSink }) => hostWithOutcomeSink(stub, outcomeSink, message),
    channel: fakeLiveChannel(),
    recording: fakeRecording(),
  });
  const conversation = await composed.host.begin({
    channelSessionRef: `call-${scenario.name}`,
    contact: { contactId: 'ct_0123456789abcdef01234567', assurance: 'carrier_attested' },
    callerLabel: scenario.callerLabel,
  });
  let next = 0;
  return {
    sessionId: conversation.sessionId,
    async turn() {
      const text = scenario.turns[next++];
      if (text === undefined) return false;
      live.clock.advance(1500);
      await runTurn(conversation.handler, partyTurn(conversation.sessionId, text));
      return true;
    },
    stopRecording: () => composed.recording?.stop(conversation.sessionId) ?? Promise.resolve(),
    finish: () => conversation.finish({ by: 'engine' }),
  };
}

/** Plays every turn of the call and finishes it. */
export async function playCall(live: Live, store: ReceptionistStore, scenario: Scenario): Promise<CallRun> {
  const run = await beginCall(live, store, scenario);
  while (await run.turn());
  await run.finish();
  return run;
}
