// The live journal (ui-event-model): a bounded ring of each live session's
// events in memory, kept until `graceMs` after the session ends. It serves
// late joiners and reconnects; `drain` hands the events to the store at call
// end. Nothing here is written to disk.
import type { Clock } from '@cardea/conversation';
import type { ConversationEventBus } from './bus.js';
import type { ConversationEvent, SessionRef } from './types.js';

/** Events that were evicted before the reader saw them: everything after `afterSeq` up to `throughSeq`. */
export interface JournalGap {
  afterSeq: number;
  throughSeq: number;
  /** How many of this session's events were evicted in total. */
  evicted: number;
}

export interface JournalRead {
  events: ConversationEvent[];
  gap?: JournalGap;
  /** Recording had been stopped before the first of `events`, by an event read earlier or evicted. */
  stoppedBefore?: boolean;
}

export interface LiveSessionSummary extends SessionRef {
  startedAt: string;
  lastSeq: number;
}

export interface LiveJournal {
  /** This session's retained events with `seq > afterSeq`; `undefined` when the receptionist has no such session. */
  since(scopeId: string, sessionId: string, afterSeq: number): JournalRead | undefined;
  /** The receptionist's sessions that have not ended. */
  liveSessions(scopeId: string): LiveSessionSummary[];
  /** The ids of every session still held: those that have not ended, and those that did within the grace time. */
  heldSessions(scopeId: string): string[];
  /** Whether recording was stopped when the event with `seq` was published; text is then not kept. */
  stoppedAt(sessionId: string, seq: number): boolean;
  /** The events to persist at call end. The session stays readable until its grace time passes. */
  drain(sessionId: string): JournalRead | undefined;
  /** Stops listening to the bus. */
  close(): void;
}

export interface LiveJournalOptions {
  maxEventsPerSession: number;
  graceMs: number;
  clock: Clock;
}

interface Entry {
  ref: SessionRef;
  startedAt: string;
  events: ConversationEvent[];
  evicted: number;
  lastEvictedSeq: number;
  /** Each recording change, kept when its event is evicted: what follows a stop is never stored. */
  stops: { seq: number; stopped: boolean }[];
  endedAt?: number;
}

export const LIVE_JOURNAL_DEFAULTS = Object.freeze({ maxEventsPerSession: 500, graceMs: 60_000 });

export function createLiveJournal(bus: ConversationEventBus, opts: LiveJournalOptions): LiveJournal {
  const entries = new Map<string, Entry>();

  const prune = () => {
    const now = opts.clock.now();
    for (const [id, entry] of entries) {
      if (entry.endedAt !== undefined && now - entry.endedAt >= opts.graceMs) entries.delete(id);
    }
  };

  const stoppedAt = (entry: Entry, seq: number): boolean =>
    entry.stops.findLast((change) => change.seq < seq)?.stopped ?? false;

  const read = (entry: Entry, afterSeq: number): JournalRead => {
    const events = entry.events.filter((e) => e.seq > afterSeq);
    const first = events[0];
    const before = first !== undefined && stoppedAt(entry, first.seq) ? { stoppedBefore: true } : {};
    if (entry.evicted > 0 && afterSeq < entry.lastEvictedSeq) {
      return { events, ...before, gap: { afterSeq, throughSeq: entry.lastEvictedSeq, evicted: entry.evicted } };
    }
    return { events, ...before };
  };

  const unsubscribe = bus.subscribeAll((event) => {
    prune();
    let entry = entries.get(event.sessionId);
    if (!entry) {
      entry = {
        ref: { scopeId: event.scopeId, sessionId: event.sessionId, channel: event.channel },
        startedAt: event.at,
        events: [],
        evicted: 0,
        lastEvictedSeq: 0,
        stops: [],
      };
      entries.set(event.sessionId, entry);
    }
    // A session id is unique per receptionist; never mix another receptionist's events in (D10).
    if (entry.ref.scopeId !== event.scopeId) return;
    entry.events.push(event);
    if (event.type === 'recording.state') {
      entry.stops.push({ seq: event.seq, stopped: event.data.to === 'stopped' });
    }
    while (entry.events.length > opts.maxEventsPerSession) {
      const dropped = entry.events.shift() as ConversationEvent;
      entry.evicted += 1;
      entry.lastEvictedSeq = dropped.seq;
    }
    if (event.type === 'session.ended') entry.endedAt = opts.clock.now();
  });

  return {
    since(scopeId, sessionId, afterSeq) {
      prune();
      const entry = entries.get(sessionId);
      if (!entry || entry.ref.scopeId !== scopeId) return undefined;
      return read(entry, afterSeq);
    },
    liveSessions(scopeId) {
      prune();
      return [...entries.values()]
        .filter((e) => e.ref.scopeId === scopeId && e.endedAt === undefined)
        .map((e) => ({ ...e.ref, startedAt: e.startedAt, lastSeq: e.events.at(-1)?.seq ?? e.lastEvictedSeq }));
    },
    heldSessions(scopeId) {
      prune();
      return [...entries.values()].filter((e) => e.ref.scopeId === scopeId).map((e) => e.ref.sessionId);
    },
    stoppedAt(sessionId, seq) {
      const entry = entries.get(sessionId);
      return entry !== undefined && stoppedAt(entry, seq);
    },
    drain(sessionId) {
      prune();
      const entry = entries.get(sessionId);
      return entry ? read(entry, 0) : undefined;
    },
    close: unsubscribe,
  };
}
