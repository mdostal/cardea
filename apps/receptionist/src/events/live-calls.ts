// What the operations read about live calls (ui-event-store-ops): the sessions of one receptionist
// with their channel, runtime, takeover mode, recording state and controls, and each session's
// events from the live journal. `wait` is the long poll behind `calls.events` with `wait_ms`: it
// resolves when a newer event arrives or the time passes. Operator-side only, in memory only.
import type { ConversationEventBus } from './bus.js';
import type { JournalGap, LiveJournal } from './journal.js';
import type { ConversationEvent, SESSION_CONTROLS, SessionRef, UntrustedText } from './types.js';

export interface LiveCallInfo {
  sessionId: string;
  startedAt: string;
  channel: SessionRef['channel'];
  runtimeId: string | null;
  takeover: 'model' | 'operator';
  recording: 'recording' | 'stopped';
  /** Whether audio is recorded, or a transcript only; null when the host did not say. */
  recordingMode: 'audio' | 'transcript_only' | null;
  controls: (typeof SESSION_CONTROLS)[number][];
  /** The caller label as the channel gave it: untrusted text. */
  caller: UntrustedText | null;
  /** True while the session has unlocked internal knowledge levels (PANT-2677). */
  elevated: boolean;
  lastSeq: number;
}

export interface LiveEventsRead {
  events: ConversationEvent[];
  gap?: JournalGap;
  /** The session has ended; its events stay readable here until the journal's grace time passes. */
  ended: boolean;
  /** Recording had been stopped before the first of `events`. */
  stoppedBefore?: boolean;
}

/** One receptionist's live calls. A mail that is only read opens a session too, but nobody is on it: no live call. */
export interface LiveCallsAccess {
  list(): LiveCallInfo[];
  /** Also the sessions that only keep messages Cardea read and answers to nobody. */
  all(): LiveCallInfo[];
  /** The session's journal events with `seq > afterSeq`; undefined when the journal has no such session. */
  read(sessionId: string, afterSeq: number): LiveEventsRead | undefined;
  /** Resolves when the session has an event with `seq > afterSeq`, or after `ms`. */
  wait(sessionId: string, afterSeq: number, ms: number): Promise<void>;
}

export interface LiveCallTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realTimers: LiveCallTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

interface SessionState {
  scopeId: string;
  runtimeId: string | null;
  takeover: 'model' | 'operator';
  recording: 'recording' | 'stopped';
  /** Whether audio is recorded, or a transcript only; null when the host did not say. */
  recordingMode: 'audio' | 'transcript_only' | null;
  controls: (typeof SESSION_CONTROLS)[number][];
  caller: UntrustedText | null;
  elevated: boolean;
  /** Its messages are only read (`channel.note` `observed`), until something is heard that is not, or answered. */
  observed: boolean;
  ended: boolean;
}

export interface LiveCalls {
  /** The live calls of the receptionist whose events carry `scopeId`. */
  access(scopeId: string): LiveCallsAccess;
  /** Stops listening to the bus; pending waits resolve. */
  close(): void;
}

export function createLiveCalls(deps: {
  bus: ConversationEventBus;
  journal: LiveJournal;
  timers?: LiveCallTimers;
}): LiveCalls {
  const { bus, journal } = deps;
  const timers = deps.timers ?? realTimers;
  const states = new Map<string, SessionState>();
  const waiters = new Set<{ scopeId: string; sessionId: string; afterSeq: number; done(): void }>();

  const unsubscribe = bus.subscribeAll((event) => {
    let state = states.get(event.sessionId);
    if (state === undefined) {
      state = {
        scopeId: event.scopeId,
        runtimeId: null,
        takeover: 'model',
        recording: 'recording',
        recordingMode: null,
        controls: [],
        caller: null,
        elevated: false,
        observed: false,
        ended: false,
      };
      states.set(event.sessionId, state);
    }
    if (state.scopeId === event.scopeId) {
      switch (event.type) {
        case 'session.started':
          state.runtimeId = event.data.runtimeId ?? null;
          state.controls = [...event.data.controls];
          state.recordingMode = event.data.recording ?? null;
          state.caller = event.untrusted?.caller ?? null;
          break;
        case 'channel.note':
          if (event.data.note === 'observed') state.observed = true;
          break;
        // The note comes after what was heard. Until then, or without one, it is being answered: no restart cuts it.
        case 'turn.heard':
        case 'reply.spoken':
          state.observed = false;
          break;
        case 'takeover.state':
          state.takeover = event.data.mode;
          break;
        case 'recording.state':
          state.recording = event.data.to === 'stopped' ? 'stopped' : 'recording';
          if (event.data.to === 'transcript_only') state.recordingMode = 'transcript_only';
          else if (event.data.to === 'recording') state.recordingMode = 'audio';
          break;
        case 'elevation.state':
          if (event.data.state === 'elevated') state.elevated = true;
          else if (event.data.state === 'relocked' || event.data.state === 'locked_out') state.elevated = false;
          break;
        case 'session.ended':
          state.ended = true;
          state.elevated = false;
          break;
      }
    }
    for (const waiter of waiters) {
      if (waiter.scopeId === event.scopeId && waiter.sessionId === event.sessionId && event.seq > waiter.afterSeq) {
        waiter.done();
      }
    }
  });

  /** Forgets sessions the journal no longer holds. */
  const prune = () => {
    for (const [sessionId, state] of states) {
      if (state.ended && journal.since(state.scopeId, sessionId, Number.MAX_SAFE_INTEGER) === undefined) {
        states.delete(sessionId);
      }
    }
  };

  const access = (scopeId: string): LiveCallsAccess => ({
    list() {
      return access(scopeId)
        .all()
        .filter((call) => states.get(call.sessionId)?.observed !== true);
    },
    all() {
      prune();
      return journal.liveSessions(scopeId).map((s) => {
        const state = states.get(s.sessionId);
        return {
          sessionId: s.sessionId,
          startedAt: s.startedAt,
          channel: s.channel,
          runtimeId: state?.runtimeId ?? null,
          takeover: state?.takeover ?? 'model',
          recording: state?.recording ?? 'recording',
          recordingMode: state?.recordingMode ?? null,
          controls: [...(state?.controls ?? [])],
          caller: state?.caller ?? null,
          elevated: state?.elevated ?? false,
          lastSeq: s.lastSeq,
        };
      });
    },
    read(sessionId, afterSeq) {
      const read = journal.since(scopeId, sessionId, afterSeq);
      if (read === undefined) return undefined;
      const state = states.get(sessionId);
      const ended = state?.ended ?? read.events.some((e) => e.type === 'session.ended');
      return { ...read, ended };
    },
    wait(sessionId, afterSeq, ms) {
      const now = journal.since(scopeId, sessionId, afterSeq);
      if (now === undefined || now.events.length > 0 || ms <= 0 || states.get(sessionId)?.ended) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        const waiter = {
          scopeId,
          sessionId,
          afterSeq,
          done: () => {
            waiters.delete(waiter);
            timers.clearTimeout(handle);
            resolve();
          },
        };
        const handle = timers.setTimeout(() => waiter.done(), ms);
        waiters.add(waiter);
      });
    },
  });

  return {
    access,
    close() {
      unsubscribe();
      for (const waiter of [...waiters]) waiter.done();
    },
  };
}
