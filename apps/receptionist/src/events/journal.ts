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

  const read = (entry: Entry, afterSeq: number): JournalRead => {
    const events = entry.events.filter((e) => e.seq > afterSeq);
    if (entry.evicted > 0 && afterSeq < entry.lastEvictedSeq) {
      return { events, gap: { afterSeq, throughSeq: entry.lastEvictedSeq, evicted: entry.evicted } };
    }
    return { events };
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
      };
      entries.set(event.sessionId, entry);
    }
    // A session id is unique per receptionist; never mix another receptionist's events in (D10).
    if (entry.ref.scopeId !== event.scopeId) return;
    entry.events.push(event);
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
    drain(sessionId) {
      prune();
      const entry = entries.get(sessionId);
      return entry ? read(entry, 0) : undefined;
    },
    close: unsubscribe,
  };
}
