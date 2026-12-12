// The in-process event bus (ui-event-model): a port with a default
// implementation on `node:events`. `publish` numbers, stamps, validates and
// fans out synchronously, then returns; nothing is awaited, so a subscriber
// can never delay or fail a turn. One receptionist's subscribers never see
// another's events (D10).
import { EventEmitter } from 'node:events';
import type { Clock } from '@cardea/conversation';
import {
  type ConversationEvent,
  ConversationEventSchema,
  type NewConversationEvent,
  type SessionRef,
} from './types.js';

export type EventListener = (event: ConversationEvent) => unknown;

/** Counters for the bus itself: what was published, rejected by the schema, or thrown by a listener. */
export interface EventBusStats {
  published: number;
  rejected: number;
  listenerErrors: number;
}

export interface ConversationEventBus {
  /** Numbers (`seq` per receptionist), stamps, validates and fans out synchronously. Throws only on an invalid event. */
  publish(event: NewConversationEvent): ConversationEvent;
  /** Events of one receptionist, optionally of one session. Returns the unsubscribe function. */
  subscribe(filter: { scopeId: string; sessionId?: string }, fn: EventListener): () => void;
  /** Every receptionist's events: for in-process infrastructure only (the live journal, the store). */
  subscribeAll(fn: EventListener): () => void;
  /**
   * The ref of a session the bus has seen start and not yet end, so the
   * decorators that only know a session id (channel, recording, outcome)
   * can address their events.
   */
  session(sessionId: string): SessionRef | undefined;
  stats(): EventBusStats;
}

const ALL = Symbol('all');
// Prefixed so a scope id can never be the emitter's special `error` event.
const scopeKey = (scopeId: string) => `scope:${scopeId}`;

/** Builds the default bus. `clock` stamps `at`; tests pass a fake. */
export function createEventBus(opts: { clock: Clock }): ConversationEventBus {
  const emitter = new EventEmitter({ captureRejections: false });
  emitter.setMaxListeners(0);
  const seqs = new Map<string, number>();
  const sessions = new Map<string, SessionRef>();
  const counters: EventBusStats = { published: 0, rejected: 0, listenerErrors: 0 };

  // Each listener is guarded on its own: a throw or a rejected promise is
  // counted and swallowed, and the next listener still runs.
  const guard =
    (fn: EventListener) =>
    (event: ConversationEvent): void => {
      try {
        const result = fn(event);
        if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
          Promise.resolve(result).catch(() => {
            counters.listenerErrors += 1;
          });
        }
      } catch {
        counters.listenerErrors += 1;
      }
    };

  return {
    publish(input) {
      const seq = (seqs.get(input.scopeId) ?? 0) + 1;
      const candidate = { ...input, seq, at: new Date(opts.clock.now()).toISOString() };
      const parsed = ConversationEventSchema.safeParse(candidate);
      if (!parsed.success) {
        counters.rejected += 1;
        throw new Error(`invalid ${input.type} event: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`);
      }
      seqs.set(input.scopeId, seq);
      const event = parsed.data as unknown as ConversationEvent;
      if (event.type === 'session.started') {
        sessions.set(event.sessionId, { scopeId: event.scopeId, sessionId: event.sessionId, channel: event.channel });
      }
      counters.published += 1;
      emitter.emit(scopeKey(event.scopeId), event);
      emitter.emit(ALL, event);
      if (event.type === 'session.ended') sessions.delete(event.sessionId);
      return event;
    },
    subscribe(filter, fn) {
      const guarded = guard(fn);
      const listener = (event: ConversationEvent) => {
        if (filter.sessionId === undefined || event.sessionId === filter.sessionId) guarded(event);
      };
      emitter.on(scopeKey(filter.scopeId), listener);
      return () => {
        emitter.off(scopeKey(filter.scopeId), listener);
      };
    },
    subscribeAll(fn) {
      const listener = guard(fn);
      emitter.on(ALL, listener);
      return () => {
        emitter.off(ALL, listener);
      };
    },
    session: (sessionId) => sessions.get(sessionId),
    stats: () => ({ ...counters }),
  };
}

/**
 * Publishes from a decorator: an event that fails validation is counted by
 * the bus and dropped here, so instrumentation can never fail a call.
 */
export function emitSafely(bus: ConversationEventBus, event: NewConversationEvent): ConversationEvent | undefined {
  try {
    return bus.publish(event);
  } catch {
    return undefined;
  }
}
