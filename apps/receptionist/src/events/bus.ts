// The in-process event bus (ui-event-model): a port with a default
// implementation on `node:events`. `publish` numbers, stamps, validates and
// fans out synchronously, then returns; nothing is awaited, so a subscriber
// can never delay or fail a turn. One receptionist's subscribers never see
// another's events (D10).

import { EventEmitter } from 'node:events';
import type { Clock } from '@cardea/conversation';
import { characterPublisher } from '../character/states.js';
import {
  type CompanionEvent,
  CompanionNoteEventSchema,
  CompanionRoomLineEventSchema,
  CompanionStateEventSchema,
  type ConversationEvent,
  ConversationEventSchema,
  type MeetingChatEvent,
  MeetingChatEventSchema,
  type MeetingCoverEvent,
  MeetingCoverEventSchema,
  type MeetingKnockEvent,
  MeetingKnockEventSchema,
  type MeetingPeopleEvent,
  MeetingPeopleEventSchema,
  type MeetingStateEvent,
  MeetingStateEventSchema,
  type NewConversationEvent,
  type NewMeetingStateEvent,
  type ScreenAgendaEvent,
  type ScreenAnswerEvent,
  type ScreenAskEvent,
  type ScreenCandidateEvent,
  type ScreenEvent,
  ScreenEventSchema,
  type ScreenLookupEvent,
  type ScreenNoteEvent,
  type ScreenPointEvent,
  type ScreenStateEvent,
  type SessionRef,
  type ValueRatedEvent,
  ValueRatedEventSchema,
} from './types.js';

export type EventListener = (event: ConversationEvent) => unknown;
export type MeetingStateListener = (event: MeetingStateEvent) => unknown;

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
  /** The highest `seq` given out for a receptionist in this run; 0 before its first event. */
  lastSeq(scopeId: string): number;
  /**
   * Publishes a `meeting.state` (j3-meeting-join-contract): numbered in the receptionist's one
   * sequence, stamped and validated, then sent only to `subscribeMeetings` listeners of that
   * receptionist, never to `subscribe` or `subscribeAll`, so the live-call journal and the live list
   * never see it. Throws only on an invalid event.
   */
  publishMeeting(event: NewMeetingStateEvent): MeetingStateEvent;
  /** The meeting states of one receptionist: the operator's stream. Returns the unsubscribe function. */
  subscribeMeetings(filter: { scopeId: string }, fn: MeetingStateListener): () => void;
  publishKnock(event: Omit<MeetingKnockEvent, 'seq' | 'at'>): void;
  subscribeKnock(filter: { scopeId: string }, fn: (event: MeetingKnockEvent) => unknown): () => void;
  /** Cover for me, ask first (s19-ask-first): to the operator's stream only. Throws only on an invalid event. */
  publishCover(event: Omit<MeetingCoverEvent, 'seq' | 'at'>): void;
  subscribeCover(filter: { scopeId: string }, fn: (event: MeetingCoverEvent) => unknown): () => void;
  publishChat(event: Omit<MeetingChatEvent, 'seq' | 'at'>): void;
  subscribeChat(filter: { scopeId: string }, fn: (event: MeetingChatEvent) => unknown): () => void;
  /** A new value rating (s21-value-rating): to the operator's stream only. Throws only on an invalid event. */
  publishValue(event: Omit<ValueRatedEvent, 'seq' | 'at'>): void;
  subscribeValue(filter: { scopeId: string }, fn: (event: ValueRatedEvent) => unknown): () => void;
  /**
   * A note or state of the inside step (s18-notice): to the operator's stream only, never to `subscribe`
   * or `subscribeAll`. Throws only on an invalid event.
   */
  publishCompanion(event: DistributiveOmit<CompanionEvent, 'seq' | 'at'>): void;
  subscribeCompanion(filter: { scopeId: string }, fn: (event: CompanionEvent) => unknown): () => void;
  /**
   * Who is on a meeting (s24-screen-shell): to the operator's stream only, never to `subscribe` or
   * `subscribeAll`. Throws only on an invalid event.
   */
  publishPeople(event: Omit<MeetingPeopleEvent, 'seq' | 'at'>): void;
  subscribePeople(filter: { scopeId: string }, fn: (event: MeetingPeopleEvent) => unknown): () => void;
  /**
   * The call screen's operator-only channel: where its steps stand (`screen.state`, s24-listening-gate), the
   * operator's own notes (`screen.note`, s24-own-notes) and what its points step wrote (`screen.point`,
   * `screen.agenda`, `screen.candidate`, s24-points), its lookups (`screen.lookup`, s24-research) and the operator's
   * questions with Cardea's answers (`screen.ask`, `screen.answer`, s24-ask-cardea). To the operator's stream only,
   * never to `subscribe` or `subscribeAll`. Returns the published event. Throws only on an invalid event.
   */
  publishScreen(event: Omit<ScreenStateEvent, 'seq' | 'at'>): ScreenStateEvent;
  publishScreen(event: Omit<ScreenNoteEvent, 'seq' | 'at'>): ScreenNoteEvent;
  publishScreen(event: Omit<ScreenPointEvent, 'seq' | 'at'>): ScreenPointEvent;
  publishScreen(event: Omit<ScreenAgendaEvent, 'seq' | 'at'>): ScreenAgendaEvent;
  publishScreen(event: Omit<ScreenCandidateEvent, 'seq' | 'at'>): ScreenCandidateEvent;
  publishScreen(event: Omit<ScreenLookupEvent, 'seq' | 'at'>): ScreenLookupEvent;
  publishScreen(event: Omit<ScreenAskEvent, 'seq' | 'at'>): ScreenAskEvent;
  publishScreen(event: Omit<ScreenAnswerEvent, 'seq' | 'at'>): ScreenAnswerEvent;
  publishScreen(event: DistributiveOmit<ScreenEvent, 'seq' | 'at'>): ScreenEvent;
  subscribeScreen(filter: { scopeId: string }, fn: (event: ScreenEvent) => unknown): () => void;
  stats(): EventBusStats;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

const ALL = Symbol('all');
// Prefixed so a scope id can never be the emitter's special `error` event.
const scopeKey = (scopeId: string) => `scope:${scopeId}`;
const meetingKey = (scopeId: string) => `meeting:${scopeId}`;

/** Builds the default bus. `clock` stamps `at`; tests pass a fake. */
export function createEventBus(opts: { clock: Clock; characterHoldMs?: number }): ConversationEventBus {
  const emitter = new EventEmitter({ captureRejections: false });
  emitter.setMaxListeners(0);
  const seqs = new Map<string, number>();
  const sessions = new Map<string, SessionRef>();
  const counters: EventBusStats = { published: 0, rejected: 0, listenerErrors: 0 };

  // Each listener is guarded on its own: a throw or a rejected promise is
  // counted and swallowed, and the next listener still runs.
  const guard =
    <E>(fn: (event: E) => unknown) =>
    (event: E): void => {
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

  const character =
    opts.characterHoldMs === undefined
      ? undefined
      : characterPublisher(opts.characterHoldMs, (ref, state) => {
          emitSafely(bus, { ...ref, type: 'character.state', data: { state } });
        });
  const bus: ConversationEventBus = {
    publish(input) {
      const seq = (seqs.get(input.scopeId) ?? 0) + 1;
      const candidate = { ...input, seq, at: new Date(opts.clock.now()).toISOString() };
      const parsed = ConversationEventSchema.safeParse(candidate);
      if (!parsed.success) {
        counters.rejected += 1;
        throw new Error(`invalid ${input.type} event: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`);
      }
      const event = parsed.data as unknown as ConversationEvent;
      // Keep goodbye inside the journal, before the terminal frame closes it.
      if (event.type === 'session.ended') {
        character?.(event);
        event.seq = (seqs.get(input.scopeId) ?? 0) + 1;
      }
      seqs.set(input.scopeId, event.seq);
      if (event.type === 'session.started') {
        sessions.set(event.sessionId, { scopeId: event.scopeId, sessionId: event.sessionId, channel: event.channel });
      }
      counters.published += 1;
      emitter.emit(scopeKey(event.scopeId), event);
      emitter.emit(ALL, event);
      if (event.type === 'session.ended') sessions.delete(event.sessionId);
      else character?.(event);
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
    publishKnock(input) {
      const seq = (seqs.get(input.scopeId) ?? 0) + 1;
      const parsed = MeetingKnockEventSchema.safeParse({ ...input, seq, at: new Date(opts.clock.now()).toISOString() });
      if (!parsed.success) {
        counters.rejected++;
        throw new Error('invalid meeting.knock event');
      }
      seqs.set(input.scopeId, seq);
      counters.published++;
      emitter.emit(`knock:${input.scopeId}`, parsed.data);
    },
    subscribeKnock({ scopeId }, fn) {
      const listener = guard(fn);
      emitter.on(`knock:${scopeId}`, listener);
      return () => {
        emitter.off(`knock:${scopeId}`, listener);
      };
    },
    publishCover(input) {
      const seq = (seqs.get(input.scopeId) ?? 0) + 1;
      const parsed = MeetingCoverEventSchema.safeParse({ ...input, seq, at: new Date(opts.clock.now()).toISOString() });
      if (!parsed.success) {
        counters.rejected++;
        throw new Error('invalid meeting.cover event');
      }
      seqs.set(input.scopeId, seq);
      counters.published++;
      emitter.emit(`cover:${input.scopeId}`, parsed.data);
    },
    subscribeCover({ scopeId }, fn) {
      const listener = guard(fn);
      emitter.on(`cover:${scopeId}`, listener);
      return () => {
        emitter.off(`cover:${scopeId}`, listener);
      };
    },
    publishChat(input) {
      const seq = (seqs.get(input.scopeId) ?? 0) + 1;
      const parsed = MeetingChatEventSchema.safeParse({ ...input, seq, at: new Date(opts.clock.now()).toISOString() });
      if (!parsed.success) {
        counters.rejected++;
        throw new Error('invalid meeting.chat event');
      }
      seqs.set(input.scopeId, seq);
      counters.published++;
      emitter.emit(`chat:${input.scopeId}`, parsed.data);
    },
    subscribeChat({ scopeId }, fn) {
      const listener = guard(fn);
      emitter.on(`chat:${scopeId}`, listener);
      return () => {
        emitter.off(`chat:${scopeId}`, listener);
      };
    },
    publishValue(input) {
      const seq = (seqs.get(input.scopeId) ?? 0) + 1;
      const parsed = ValueRatedEventSchema.safeParse({ ...input, seq, at: new Date(opts.clock.now()).toISOString() });
      if (!parsed.success) {
        counters.rejected++;
        throw new Error('invalid value.rated event');
      }
      seqs.set(input.scopeId, seq);
      counters.published++;
      emitter.emit(`value:${input.scopeId}`, parsed.data);
    },
    subscribeValue({ scopeId }, fn) {
      const listener = guard(fn);
      emitter.on(`value:${scopeId}`, listener);
      return () => {
        emitter.off(`value:${scopeId}`, listener);
      };
    },
    publishCompanion(input) {
      const seq = (seqs.get(input.scopeId) ?? 0) + 1;
      const candidate = { ...input, seq, at: new Date(opts.clock.now()).toISOString() };
      const parsed =
        input.type === 'companion.note'
          ? CompanionNoteEventSchema.safeParse(candidate)
          : input.type === 'companion.room_line'
            ? CompanionRoomLineEventSchema.safeParse(candidate)
            : CompanionStateEventSchema.safeParse(candidate);
      if (!parsed.success) {
        counters.rejected++;
        throw new Error(`invalid ${input.type} event`);
      }
      seqs.set(input.scopeId, seq);
      counters.published++;
      emitter.emit(`companion:${input.scopeId}`, parsed.data);
    },
    subscribeCompanion({ scopeId }, fn) {
      const listener = guard(fn);
      emitter.on(`companion:${scopeId}`, listener);
      return () => {
        emitter.off(`companion:${scopeId}`, listener);
      };
    },
    publishPeople(input) {
      const seq = (seqs.get(input.scopeId) ?? 0) + 1;
      const parsed = MeetingPeopleEventSchema.safeParse({
        ...input,
        seq,
        at: new Date(opts.clock.now()).toISOString(),
      });
      if (!parsed.success) {
        counters.rejected++;
        throw new Error('invalid meeting.people event');
      }
      seqs.set(input.scopeId, seq);
      counters.published++;
      emitter.emit(`people:${input.scopeId}`, parsed.data);
    },
    subscribePeople({ scopeId }, fn) {
      const listener = guard(fn);
      emitter.on(`people:${scopeId}`, listener);
      return () => {
        emitter.off(`people:${scopeId}`, listener);
      };
    },
    // One body for every overload: the schema picks the event by `type`, and returns the same kind it was given.
    publishScreen(input: DistributiveOmit<ScreenEvent, 'seq' | 'at'>): never {
      const seq = (seqs.get(input.scopeId) ?? 0) + 1;
      const parsed = ScreenEventSchema.safeParse({ ...input, seq, at: new Date(opts.clock.now()).toISOString() });
      if (!parsed.success) {
        counters.rejected++;
        throw new Error(`invalid ${input.type} event`);
      }
      seqs.set(input.scopeId, seq);
      counters.published++;
      emitter.emit(`screen:${input.scopeId}`, parsed.data);
      return parsed.data as never;
    },
    subscribeScreen({ scopeId }, fn) {
      const listener = guard(fn);
      emitter.on(`screen:${scopeId}`, listener);
      return () => {
        emitter.off(`screen:${scopeId}`, listener);
      };
    },
    publishMeeting(input) {
      const seq = (seqs.get(input.scopeId) ?? 0) + 1;
      const parsed = MeetingStateEventSchema.safeParse({ ...input, seq, at: new Date(opts.clock.now()).toISOString() });
      if (!parsed.success) {
        counters.rejected += 1;
        throw new Error(`invalid meeting.state event: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`);
      }
      seqs.set(input.scopeId, seq);
      const event = parsed.data as MeetingStateEvent;
      counters.published += 1;
      emitter.emit(meetingKey(event.scopeId), event);
      return event;
    },
    subscribeMeetings(filter, fn) {
      const listener = guard(fn);
      emitter.on(meetingKey(filter.scopeId), listener);
      return () => {
        emitter.off(meetingKey(filter.scopeId), listener);
      };
    },
    session: (sessionId) => sessions.get(sessionId),
    lastSeq: (scopeId) => seqs.get(scopeId) ?? 0,
    stats: () => ({ ...counters }),
  };
  return bus;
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
