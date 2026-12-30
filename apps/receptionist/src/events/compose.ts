// The one place the event decorators are applied (ui-event-model). The
// composition root calls it where the real host is built (one line, once
// s1-console-channel is on dev); until then the tests call it on the stub
// host. The outcome sink is decorated first because the host passes each
// call's outcome to it inside `finish`, so `message.taken` lands before
// `session.ended`.
//
// With `record` (ui-event-store-ops), the outcome sink is the receptionist's SQLite file and the
// call is written after `session.ended`: the sink only takes the outcome, and the finish wrapper
// writes the call, its message and the session's journal (`journal.drain`) in the call's one
// end-of-call transaction, with its usage facts (`call_usage`). `finish` still waits for the write, and a failed write still fails it.

import type { RecordingControl } from '@cardea/conversation';
import { missedKindOf } from '../calls/missed.js';
import { type CallFacts, type InCallTransaction, markMissed, recordCall } from '../calls/sqlite-store.js';
import { usageOf, writeUsage } from '../calls/usage.js';
import { type PhoneEnds, storedEnds } from '../contracts/caller-number.js';
import type {
  CallOutcome,
  ConversationHost,
  LiveChannelAdapter,
  LiveConversation,
  NumberCheck,
  OutcomeSink,
  RuntimeEvent,
} from '../contracts/index.js';
import { recordConversation } from '../outgoing/calls.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { Store } from '../store/sqlite.js';
import type { ConversationEventBus } from './bus.js';
import {
  type EventingHost,
  type EventingRecordingControl,
  type HostEventMeta,
  outcomeEvents,
  runtimeEventSink,
  withEvents,
  withForwardEvents,
  withRecordingEvents,
} from './instrument.js';
import type { LiveJournal } from './journal.js';
import { createSqliteEventStore } from './sqlite-event-store.js';
import type { SessionRef } from './types.js';

type OutcomeEntry = Parameters<OutcomeSink['record']>[0];

/** Where finished calls and their events are written. */
export interface RecordCallsDeps {
  store: ReceptionistStore;
  journal: LiveJournal;
  /** What the host gathered in memory about the session. */
  facts(sessionId: string): CallFacts;
  now(): string;
  /** True when the call is not this program's to write any more. */
  skip?(): boolean;
  /** Told of each outcome once its call is written; a rejection fails the finish, as a failed write does. */
  onStored?(entry: OutcomeEntry): Promise<void>;
}

export interface ComposeEventsDeps<C extends LiveChannelAdapter, S extends OutcomeSink> {
  bus: ConversationEventBus;
  meta: HostEventMeta;
  /** The host, or a factory that builds it around the decorated outcome sink. */
  host: ConversationHost | ((wired: { outcomeSink?: S }) => ConversationHost);
  outcomeSink?: S;
  channel?: C;
  recording?: RecordingControl;
  /** Write each finished call with its events; the outcome sink is then the store's (no `outcomeSink`). */
  record?: RecordCallsDeps;
}

export interface ComposedEvents<C extends LiveChannelAdapter, S extends OutcomeSink> {
  host: EventingHost;
  outcomeSink?: S;
  channel?: C;
  recording?: EventingRecordingControl;
  /** The `onEvent` to attach a voice runtime with. */
  runtimeSink(ref: SessionRef | string, next?: (e: RuntimeEvent) => void): (e: RuntimeEvent) => void;
}

export function composeEvents<C extends LiveChannelAdapter, S extends OutcomeSink>(
  deps: ComposeEventsDeps<C, S>,
): ComposedEvents<C, S> {
  const { bus } = deps;
  if (deps.record && deps.outcomeSink) throw new TypeError('composeEvents: pass record or outcomeSink, not both');
  const recorder = deps.record ? endOfCallRecorder(deps.record) : undefined;
  const sink = (recorder?.sink as S | undefined) ?? deps.outcomeSink;
  const outcomeSink = sink ? outcomeEvents(sink, bus) : undefined;
  const inner = typeof deps.host === 'function' ? deps.host({ outcomeSink }) : deps.host;
  const host = withEvents(inner, bus, deps.meta);
  return {
    host: recorder ? recorder.wrap(host) : host,
    outcomeSink,
    channel: deps.channel ? withForwardEvents(deps.channel, bus) : undefined,
    recording: deps.recording ? withRecordingEvents(deps.recording, bus) : undefined,
    runtimeSink: (ref, next) => runtimeEventSink(bus, ref, next),
  };
}

/**
 * The deferred store sink and the finish wrapper that writes the call once `session.ended` is
 * published, so the stored events include it and the outcome's `message.taken`.
 */
function endOfCallRecorder(deps: RecordCallsDeps): { sink: OutcomeSink; wrap(host: EventingHost): EventingHost } {
  const pending = new Map<string, { entry: OutcomeEntry; endedAt: string }>();
  // What the phone network said about each live call's number (PANT-3622), as its channel began it.
  const checks = new Map<string, NumberCheck>();
  // The name each live call's number is listed under (PANT-3641): outside text, kept for the operator only.
  const listed = new Map<string, string>();
  // The two numbers of each live phone call (PANT-3747, D157): for the operator's record and nothing else.
  const phoneEnds = new Map<string, PhoneEnds>();
  const events = createSqliteEventStore(deps.store);
  const writeEvents =
    (beganStopped: boolean, heard: (tx: Store, spoke: boolean) => Promise<void>): InCallTransaction =>
    async (tx, sessionId, continued) => {
      const kept = deps.journal.drain(sessionId);
      const callId = continued?.callId ?? sessionId;
      const stoppedBefore = beganStopped || kept?.stoppedBefore === true;
      await events.writeAll(tx, callId, kept?.events ?? [], stoppedBefore, continued?.eventsAfter);
      // The usage facts go with the call (PANT-2889), whatever the journal kept of the transcript.
      await writeUsage(tx, callId, usageOf(kept?.events ?? []));
      // A phone caller who got nobody and left no word is a missed call (PANT-3654), as its end said.
      const ended = kept?.events.find((e) => e.type === 'session.ended');
      const missed = ended?.type === 'session.ended' ? missedKindOf(ended) : undefined;
      if (missed !== undefined) await markMissed(tx, callId, missed);
      await heard(tx, kept?.events.some((e) => e.type === 'turn.heard') === true);
    };

  const persist = async (sessionId: string) => {
    const found = pending.get(sessionId);
    if (found === undefined) return;
    pending.delete(sessionId);
    const { entry, endedAt } = found;
    const numberCheck = checks.get(sessionId);
    const listedName = listed.get(sessionId);
    const ends = await storedEnds(phoneEnds.get(sessionId));
    const facts = deps.facts(entry.sessionId);
    if (deps.skip?.() === true) return;
    await recordCall(
      deps.store,
      {
        callId: entry.sessionId,
        contactId: entry.contactId,
        callerAssurance: entry.callerAssurance,
        ...(numberCheck === undefined ? {} : { numberCheck }),
        ...(listedName === undefined ? {} : { listedName }),
        ...(ends === undefined ? {} : { ends }),
        outcome: entry.outcome,
        endedAt,
        facts,
        ...(entry.message ? { message: entry.message } : {}),
        ...(entry.summary !== undefined ? { summary: entry.summary } : {}),
        ...(entry.memory !== undefined ? { memory: entry.memory } : {}),
      },
      'system',
      writeEvents(facts.beganStopped === true, async (tx, spoke) =>
        recordConversation(tx, deps.store.contactSalt ?? (await ensureContactSalt(tx)), {
          ...entry,
          endedAt,
          facts,
          spoke,
        }),
      ),
    );
    await deps.onStored?.(entry);
  };

  // Every other member (the opening line, the contact, the mode) passes through as the host built it.
  const wrapConversation = (inner: LiveConversation): LiveConversation => ({
    ...inner,
    get sessionId() {
      return inner.sessionId;
    },
    get signal() {
      return inner.signal;
    },
    handler: (turn, signal) => inner.handler(turn, signal),
    tick: () => inner.tick(),
    outcome: () => inner.outcome(),
    async finish(how): Promise<CallOutcome> {
      try {
        const outcome = await inner.finish(how);
        await persist(inner.sessionId);
        return outcome;
      } finally {
        pending.delete(inner.sessionId);
        checks.delete(inner.sessionId);
        listed.delete(inner.sessionId);
        phoneEnds.delete(inner.sessionId);
      }
    },
  });

  return {
    sink: {
      async record(entry) {
        pending.set(entry.sessionId, { entry, endedAt: deps.now() });
      },
    },
    wrap: (host) => ({
      async begin(init) {
        const conversation = await host.begin(init);
        if (init.numberCheck !== undefined) checks.set(conversation.sessionId, init.numberCheck);
        if (init.listedName !== undefined) listed.set(conversation.sessionId, init.listedName);
        if (init.ends !== undefined) phoneEnds.set(conversation.sessionId, init.ends);
        return wrapConversation(conversation);
      },
    }),
  };
}
