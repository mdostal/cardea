// Recording state for live sessions, and the one control over it (s1-recording-minimum, D26, D42).
//
// `RecordingSessions` is one receptionist's table: per live session, how it is recorded (carrier
// audio or a transcript only), whether recording has been stopped, the transcript kept so far and
// the carrier's recording handle. A receptionist has its own table, so a session id from another
// receptionist finds nothing here (D10).
//
// `createRecordingControl` builds the engine's `RecordingControl`: its only member is
// `stop(sessionId)`. Stopping is idempotent, and a caller's stop is final for the call: nothing
// starts a recording again or resumes the transcript after it. Only the operator can start one
// mid-call (`resumeAudio`, reached through operator-start.ts and nothing else). Who asked (the caller or the operator,
// and through which surface) is fixed when the control is built, never passed by whoever calls
// `stop`, so nothing said on a call can choose it.
import type { RecordingControl } from '@cardea/conversation';
import type { StoredTurn } from '../calls/records.js';
import type { AuditSurface, CarrierStopReason, RecordingChangeReason } from '../log/audit.js';

export type RecordingMode = 'audio' | 'transcript_only';

/** A carrier recording that is running: its id and the one thing that can be done to it. */
export interface AudioHandle {
  recordingId: string;
  /** When it began, when that was before now: a meeting's recording that is gone on with. */
  beganAtMs?: number;
  stop(): Promise<void>;
  /** Ends it and deletes it, for a stop somebody asked for. Absent, the recording so far is kept. */
  discard?(): Promise<void> | undefined;
  /** Since when nothing is recorded any more. */
  lostAtMs?(): number | undefined;
}

/** What the call record keeps about a session's recording; merged into the call's `CallFacts`. */
export interface RecordingFacts {
  recordingMode: RecordingMode;
  /** `on`: the transcript was kept to the end. `stopped`: kept up to `transcriptStoppedAtTurn` only. */
  recordingState: 'on' | 'stopped';
  transcriptStoppedAtTurn?: number;
  audioRecordingId?: string;
  /** Further carrier recordings of the same call: one for each time the operator started it again. */
  moreAudioRecordingIds?: readonly string[];
  /** How far after the session opened the first carrier recording began, in ms: what a turn's `atMs` is offset by in the audio. */
  audioLeadMs?: number;
  /** When the sound stopped before the session did, in ms from its start; absent when it did not, or is not known. */
  audioEndMs?: number;
  /** Somebody had said "stop recording" before the session began. */
  beganStopped?: true;
  /** The turns kept: every turn up to and including the one that asked to stop, and those after the operator started again. */
  turns: readonly StoredTurn[];
}

/** One real change of recording state: ids and closed words only, never anything that was said. */
export interface RecordingChange {
  sessionId: string;
  /** `transcript_only`: text was kept and no audio. */
  from: 'recording' | 'transcript_only' | 'stopped';
  to: 'recording' | 'stopped';
  /** A carrier reason follows a stop, from and to `stopped`: whether the audio is known to have stopped. */
  reason: RecordingChangeReason | CarrierStopReason;
  surface?: AuditSurface;
  /** ISO 8601. */
  at: string;
}

/** Why the operator cannot start a recording, or what became of the start. */
export type ResumeResult =
  | { result: 'started'; from: 'transcript_only' | 'stopped' }
  /** `unconfirmed`: what had been started was told to stop, and the carrier did not confirm it. */
  | { result: 'already_recording' | 'stopped_by_caller' | 'stopped' | 'not_live'; unconfirmed?: true }
  | { result: 'failed'; audioError: unknown };

/** Told of what a session keeps as it is kept (PANT-4247): synchronous, never awaited, and only what the transcript has. */
export interface RecordingSink {
  /** `openedAt` in the clock's ms: every turn's `atMs` counts from it. Not told of a session that shares another's. */
  opened(sessionId: string, openedAt: number): void;
  turn(sessionId: string, turn: StoredTurn): void;
  /** Nothing from turn `atTurn` on is kept; told again when the caller makes the operator's stop final. */
  stopped(sessionId: string, atTurn: number, by: 'caller' | 'operator'): void;
  /** The operator started recording again: turns are kept from here on. */
  resumed(sessionId: string): void;
}

export interface RecordingSessions {
  /**
   * Starts tracking a session. With `sharedWith`, the session joins that live session's recording (one call, two
   * sessions). `stopped`: somebody had said "stop recording" before it began, so it keeps nothing from the start.
   */
  open(
    sessionId: string,
    init: { mode: RecordingMode; sharedWith?: string; stopped?: 'caller' | 'operator' | undefined },
  ): void;
  /** `recording` or `stopped` for a live session; undefined for one that is not live here. */
  state(sessionId: string): 'recording' | 'stopped' | undefined;
  mode(sessionId: string): RecordingMode | undefined;
  /** True while the recording that was started is not getting any sound. */
  audioLost(sessionId: string): boolean;
  /** Keeps one line of the transcript, stamped with its offset from the session's start; a no-op once recording stopped. */
  noteTurn(sessionId: string, role: StoredTurn['role'], text: string, speaker?: string, saidAt?: number): void;
  /**
   * Starts the carrier recording for a session, once, unless recording already stopped. A start
   * that fails leaves the session transcript only. Resolves when the start settled; never rejects.
   */
  startAudio(sessionId: string, start: () => Promise<AudioHandle>): Promise<void>;
  /**
   * Flips a live session to stopped and stops its carrier recording. Returns `stopped` for the
   * call that made the change (with the carrier failure, if stopping the audio failed),
   * `already_stopped` for any later one, and `not_live` for a session that is not live here.
   * A caller's request (`reason`) is final for the call, also when the operator had stopped first.
   */
  stop(
    sessionId: string,
    reason?: RecordingChangeReason,
  ): Promise<
    | { result: 'stopped'; audioError?: unknown }
    /** `nowFinal`: the operator had stopped it, and the caller asks for the first time. */
    | { result: 'already_stopped'; nowFinal?: true }
    | { result: 'not_live' }
  >;
  /** True while the carrier has not confirmed that a recording of this call stopped. */
  unconfirmed(sessionId: string): boolean;
  /**
   * Tries the unconfirmed stops of a session again, after each of `STOP_RETRY_MS` and once more when
   * the session ends. `onDone` runs once, with `carrier_confirmed` when the last of them is confirmed
   * or `carrier_never_confirmed` when the try at call end fails too, provided recording was not
   * started again meanwhile.
   */
  retryStop(sessionId: string, onDone: (outcome: 'carrier_confirmed' | 'carrier_never_confirmed') => void): void;
  /** True once after a late confirmation, when the caller had asked to stop and is still to be told. */
  takeLateStop(sessionId: string): boolean;
  /** True once the caller asked to stop: nothing starts a recording of this call again. */
  stoppedByCaller(sessionId: string): boolean;
  /**
   * The call leaves for the operator's phone: its sound is recorded no further, while the transcript goes on if the
   * call comes back. Never rejects; a stop the carrier did not confirm is tried again.
   */
  endAudio(sessionId: string): Promise<void>;
  /** Why `resumeAudio` would refuse now; undefined when it would start. */
  resumeRefusal(sessionId: string): 'already_recording' | 'stopped_by_caller' | 'not_live' | undefined;
  /**
   * The operator's start: begins a carrier recording on a session that has none or whose recording
   * the operator stopped, and keeps the transcript from here on. A stop, or the end of the call,
   * while the carrier is asked wins: what was started is stopped again.
   */
  resumeAudio(sessionId: string, start: () => Promise<AudioHandle>): Promise<ResumeResult>;
  /** Why the model should be told recording stopped, once per stop; undefined when there is nothing to tell. */
  takeNotice(sessionId: string): RecordingChange['reason'] | undefined;
  /** Sets the reason the next `takeNotice` reports. */
  noteStopped(sessionId: string, reason: RecordingChange['reason']): void;
  /** The session ended: its carrier recording is stopped and it is no longer live. Its facts stay readable. */
  end(sessionId: string): Promise<void>;
  /** The recording facts of a session, live or ended; undefined for one this table never held. */
  facts(sessionId: string): RecordingFacts | undefined;
  forget(sessionId: string): void;
}

interface Entry {
  mode: RecordingMode;
  state: 'recording' | 'stopped';
  live: boolean;
  turns: StoredTurn[];
  /** When the session opened, in the clock's milliseconds: each turn's `atMs` counts from here. */
  openedAt: number;
  stoppedAtTurn?: number;
  beganStopped?: true;
  audio?: Promise<AudioHandle | undefined>;
  /** Every carrier recording of the call, in order. */
  audioRecordingIds: string[];
  /** The recording last started, for what it knows about itself. */
  handle?: AudioHandle | undefined;
  /** When the first of them started, by the clock. */
  audioStartedAtMs?: number;
  notice?: RecordingChange['reason'];
  /** Recordings that were told to stop and are not known to have stopped. */
  unconfirmed: Set<AudioHandle>;
  /** Set while retries run: reports the confirmation or final failure of the last one. */
  onStopDone?: (outcome: 'carrier_confirmed' | 'carrier_never_confirmed') => void;
  cancelRetry?: () => void;
  lateStop: boolean;
  stoppedByCaller: boolean;
  /** How often a stop was asked for, so one asked while a start is in flight is seen. */
  stopRequests: number;
  resuming: boolean;
  /** Session ids that share this entry; the entry ends when its first (owning) session does. */
  owner: string;
}

/** How many ended sessions keep their facts in memory for a late reader; older ones are dropped. */
export const ENDED_SESSIONS_KEPT = 200;

/** How long after a stop the carrier did not confirm it is asked again. */
export const STOP_RETRY_MS: readonly number[] = Object.freeze([2_000, 5_000, 15_000]);

/** Runs `fn` later and returns what cancels it. A waiting retry never keeps the process up. */
export type Later = (fn: () => void, ms: number) => () => void;

const realLater: Later = (fn, ms) => {
  const timer = setTimeout(fn, ms);
  timer.unref();
  return () => clearTimeout(timer);
};

export function createRecordingSessions(
  opts: {
    /** Test seam for the retries of an unconfirmed stop. */
    later?: Later;
    warn?(error: unknown, message: string): void;
    /** The clock the turn times and the start of the first recording are read from. */
    clock?: { now(): number };
    /** The carrier did not start the recording the call was announced with; it keeps a transcript only. */
    onAudioFailed?(sessionId: string): void;
    /** Where a running meeting's words are written as they are kept; absent for a call. */
    sink?: RecordingSink;
  } = {},
): RecordingSessions {
  const entries = new Map<string, Entry>();
  const ended: string[] = [];
  const warn = opts.warn ?? (() => {});
  const later = opts.later ?? realLater;
  const clock = opts.clock ?? { now: () => Date.now() };
  const noteAudio = (entry: Entry, handle: AudioHandle): void => {
    if (entry.audioRecordingIds.length === 0) entry.audioStartedAtMs = handle.beganAtMs ?? clock.now();
    entry.audioRecordingIds.push(handle.recordingId);
    entry.handle = handle;
  };

  /** Ends one recording. One that was asked to stop is deleted where it can be, and the record names it no more. */
  const endOne = async (entry: Entry, handle: AudioHandle): Promise<void> => {
    if (entry.state !== 'stopped' || handle.discard === undefined) return handle.stop();
    await handle.discard();
    entry.audioRecordingIds = entry.audioRecordingIds.filter((id) => id !== handle.recordingId);
    if (entry.audioRecordingIds.length === 0) entry.audioStartedAtMs = undefined;
    if (entry.handle === handle) entry.handle = undefined;
  };

  const stopAudio = async (entry: Entry): Promise<void> => {
    const handle = await entry.audio;
    if (handle === undefined) return;
    try {
      await endOne(entry, handle);
    } catch (error) {
      entry.unconfirmed.add(handle);
      throw error;
    }
  };

  /** One more try for every stop the carrier has not confirmed. Never rejects. */
  const tryAgain = async (entry: Entry): Promise<void> => {
    for (const handle of [...entry.unconfirmed]) {
      try {
        await endOne(entry, handle);
        entry.unconfirmed.delete(handle);
      } catch (error) {
        warn(error, 'the carrier still did not confirm that a recording stopped');
      }
    }
    if (entry.unconfirmed.size > 0) return;
    const { onStopDone } = entry;
    entry.onStopDone = undefined;
    entry.cancelRetry?.();
    entry.cancelRetry = undefined;
    // Started again meanwhile: the old recording is over, and the call is being recorded all the same.
    if (onStopDone === undefined || entry.state !== 'stopped') return;
    entry.lateStop = entry.stoppedByCaller;
    onStopDone('carrier_confirmed');
  };

  const refusal = (entry: Entry): 'already_recording' | 'stopped_by_caller' | 'not_live' | undefined => {
    if (!entry.live) return 'not_live';
    if (entry.stoppedByCaller) return 'stopped_by_caller';
    if (entry.resuming || (entry.state === 'recording' && entry.mode === 'audio')) return 'already_recording';
    return undefined;
  };

  return {
    open(sessionId, init) {
      const shared = init.sharedWith === undefined ? undefined : entries.get(init.sharedWith);
      if (shared?.live) {
        entries.set(sessionId, shared);
        return;
      }
      const openedAt = clock.now();
      entries.set(sessionId, {
        mode: init.mode,
        state: init.stopped === undefined ? 'recording' : 'stopped',
        ...(init.stopped === undefined ? {} : { stoppedAtTurn: 0, beganStopped: true as const }),
        live: true,
        turns: [],
        openedAt,
        owner: sessionId,
        audioRecordingIds: [],
        stoppedByCaller: init.stopped === 'caller',
        stopRequests: 0,
        resuming: false,
        unconfirmed: new Set(),
        lateStop: false,
      });
      opts.sink?.opened(sessionId, openedAt);
    },
    state: (sessionId) => {
      const entry = entries.get(sessionId);
      return entry?.live ? entry.state : undefined;
    },
    mode: (sessionId) => entries.get(sessionId)?.mode,
    audioLost: (sessionId) => entries.get(sessionId)?.handle?.lostAtMs?.() !== undefined,
    noteTurn(sessionId, role, text, speaker, saidAt) {
      const entry = entries.get(sessionId);
      if (!entry?.live || entry.state !== 'recording' || text === '') return;
      // A line is stamped when it was begun to be said, where the channel knows (captions of a meeting come
      // seconds later), else when the runtime hands it over (a text channel: when it arrived), and never
      // earlier than the line before it, so the times rise with the order even when the clock steps back.
      const last = entry.turns.at(-1)?.atMs ?? 0;
      const atMs = Math.max(
        last,
        Math.round(Math.min(clock.now(), saidAt ?? Number.POSITIVE_INFINITY) - entry.openedAt),
      );
      const turn = { idx: entry.turns.length, role, text, ...(speaker === undefined ? {} : { speaker }), atMs };
      entry.turns.push(turn);
      opts.sink?.turn(entry.owner, turn);
    },
    async startAudio(sessionId, start) {
      const entry = entries.get(sessionId);
      if (!entry?.live || entry.state !== 'recording' || entry.mode !== 'audio' || entry.audio !== undefined) return;
      entry.audio = (async () => {
        let handle: AudioHandle;
        try {
          handle = await start();
        } catch (error) {
          // No audio exists for this call, so the record must not say there is.
          entry.mode = 'transcript_only';
          warn(error, 'the carrier recording could not be started; this call keeps a transcript only');
          if (entry.live && entry.state === 'recording') opts.onAudioFailed?.(sessionId);
          return undefined;
        }
        noteAudio(entry, handle);
        // Stopped, or over, while the start was in flight: the recording must not outlive that.
        if (entry.state === 'stopped' || !entry.live) {
          await endOne(entry, handle).catch((error) => warn(error, 'a carrier recording could not be stopped'));
        }
        return handle;
      })();
      await entry.audio;
    },
    async endAudio(sessionId) {
      const entry = entries.get(sessionId);
      if (!entry?.live || entry.state !== 'recording') return;
      // One that has not started yet never does.
      entry.audio ??= Promise.resolve(undefined);
      try {
        await stopAudio(entry);
      } catch (error) {
        warn(error, 'the recording was not confirmed as stopped before the call was put through');
        this.retryStop(sessionId, () => {});
      }
    },
    stoppedByCaller: (sessionId) => entries.get(sessionId)?.stoppedByCaller ?? false,
    resumeRefusal(sessionId) {
      const entry = entries.get(sessionId);
      return entry === undefined ? 'not_live' : refusal(entry);
    },
    async resumeAudio(sessionId, start) {
      const entry = entries.get(sessionId);
      const refused = entry === undefined ? 'not_live' : refusal(entry);
      if (entry === undefined || refused !== undefined) return { result: refused ?? 'not_live' };
      const asked = entry.stopRequests;
      entry.resuming = true;
      let handle: AudioHandle;
      try {
        handle = await start();
      } catch (audioError) {
        return { result: 'failed', audioError };
      } finally {
        entry.resuming = false;
      }
      noteAudio(entry, handle);
      if (entry.stopRequests !== asked || !entry.live) {
        await endOne(entry, handle).catch((error) => {
          entry.unconfirmed.add(handle);
          warn(error, 'a carrier recording could not be stopped');
        });
        return {
          result: entry.stoppedByCaller ? 'stopped_by_caller' : entry.live ? 'stopped' : 'not_live',
          ...(entry.unconfirmed.has(handle) ? { unconfirmed: true as const } : {}),
        };
      }
      const from = entry.state === 'stopped' ? 'stopped' : 'transcript_only';
      entry.audio = Promise.resolve(handle);
      entry.mode = 'audio';
      entry.state = 'recording';
      entry.stoppedAtTurn = undefined;
      // The stop the model was to be told about no longer holds.
      entry.notice = undefined;
      opts.sink?.resumed(entry.owner);
      return { result: 'started', from };
    },
    unconfirmed: (sessionId) => (entries.get(sessionId)?.unconfirmed.size ?? 0) > 0,
    retryStop(sessionId, onDone) {
      const entry = entries.get(sessionId);
      if (entry === undefined || entry.unconfirmed.size === 0) return;
      entry.onStopDone = onDone;
      entry.cancelRetry?.();
      if (!entry.live) {
        void tryAgain(entry).then(() => {
          if (entry.unconfirmed.size > 0) {
            const done = entry.onStopDone;
            entry.onStopDone = undefined;
            if (done !== undefined && entry.state === 'stopped') done('carrier_never_confirmed');
          }
        });
        return;
      }
      const next = (attempt: number): void => {
        const ms = STOP_RETRY_MS[attempt];
        if (ms === undefined) return;
        entry.cancelRetry = later(() => {
          void tryAgain(entry).then(() => {
            if (entry.live && entry.unconfirmed.size > 0) next(attempt + 1);
          });
        }, ms);
      };
      next(0);
    },
    takeLateStop(sessionId) {
      const entry = entries.get(sessionId);
      if (!entry?.lateStop) return false;
      entry.lateStop = false;
      return true;
    },
    async stop(sessionId, reason) {
      const entry = entries.get(sessionId);
      if (!entry?.live) return { result: 'not_live' };
      entry.stopRequests += 1;
      const nowFinal = reason === 'caller_request' && !entry.stoppedByCaller;
      if (nowFinal) entry.stoppedByCaller = true;
      if (entry.state === 'stopped') {
        if (nowFinal) opts.sink?.stopped(entry.owner, entry.stoppedAtTurn ?? entry.turns.length, 'caller');
        return { result: 'already_stopped', ...(nowFinal ? { nowFinal } : {}) };
      }
      // The state flips before anything is awaited: a second request finds it stopped.
      entry.state = 'stopped';
      entry.stoppedAtTurn = entry.turns.length;
      opts.sink?.stopped(entry.owner, entry.stoppedAtTurn, reason === 'operator' ? 'operator' : 'caller');
      try {
        await stopAudio(entry);
      } catch (audioError) {
        return { result: 'stopped', audioError };
      }
      return { result: 'stopped' };
    },
    noteStopped(sessionId, reason) {
      const entry = entries.get(sessionId);
      if (entry?.live) entry.notice = reason;
    },
    takeNotice(sessionId) {
      const entry = entries.get(sessionId);
      const notice = entry?.notice;
      if (entry) entry.notice = undefined;
      return notice;
    },
    async end(sessionId) {
      const entry = entries.get(sessionId);
      if (entry === undefined) return;
      if (entry.owner !== sessionId) {
        entries.delete(sessionId);
        return;
      }
      if (!entry.live) return;
      entry.live = false;
      ended.push(sessionId);
      entry.cancelRetry?.();
      while (ended.length > ENDED_SESSIONS_KEPT) entries.delete(ended.shift() as string);
      if (entry.state === 'recording') {
        await stopAudio(entry).catch((error) => warn(error, 'a carrier recording could not be stopped at call end'));
      }
      if (entry.unconfirmed.size > 0) {
        await tryAgain(entry);
        if (entry.unconfirmed.size > 0) {
          const done = entry.onStopDone;
          entry.onStopDone = undefined;
          if (done !== undefined && entry.state === 'stopped') done('carrier_never_confirmed');
        }
      }
    },
    facts(sessionId) {
      const entry = entries.get(sessionId);
      if (entry === undefined) return undefined;
      const [firstId, ...moreIds] = entry.audioRecordingIds;
      const lostAtMs = entry.handle?.lostAtMs?.();
      return {
        recordingMode: entry.mode,
        recordingState: entry.state === 'stopped' ? 'stopped' : 'on',
        ...(entry.stoppedAtTurn === undefined ? {} : { transcriptStoppedAtTurn: entry.stoppedAtTurn }),
        ...(entry.beganStopped === undefined ? {} : { beganStopped: entry.beganStopped }),
        ...(firstId === undefined ? {} : { audioRecordingId: firstId }),
        ...(moreIds.length === 0 ? {} : { moreAudioRecordingIds: moreIds }),
        ...(entry.audioStartedAtMs === undefined
          ? {}
          : { audioLeadMs: Math.max(0, Math.round(entry.audioStartedAtMs - entry.openedAt)) }),
        ...(lostAtMs === undefined ? {} : { audioEndMs: Math.max(0, Math.round(lostAtMs - entry.openedAt)) }),
        turns: entry.turns.map((turn) => ({ ...turn })),
      };
    },
    forget(sessionId) {
      entries.delete(sessionId);
    },
  };
}

/** The carrier recording could not be stopped; recording state and the transcript are stopped all the same. */
export class RecordingStopError extends Error {
  override readonly name = 'RecordingStopError';
  constructor() {
    super(
      'Recording was marked stopped and no more text is kept, but the carrier has not confirmed that the audio recording stopped. Cardea asks it again.',
    );
  }
}

export interface RecordingControlDeps {
  sessions: RecordingSessions;
  /** Who this control acts for. Fixed here; `stop` takes a session id and nothing else. */
  reason: RecordingChangeReason;
  /** The surface an operator's stop came through. */
  surface?: AuditSurface;
  /** Writes the `recording_state_changed` audit row. Called once per real change. */
  audit?(change: RecordingChange): Promise<void>;
  /** Told of each real change after it took effect (the event stream). A throw is ignored. */
  onChange?(change: RecordingChange): void;
  /** ISO 8601 now. */
  now?(): string;
}

/**
 * A stop the carrier did not confirm: the model is told so in place of "recording was stopped", it is
 * audited and reported, the stop is tried again, and a later confirmation is told the same three ways.
 */
export async function followUnconfirmedStop(
  deps: Pick<RecordingControlDeps, 'sessions' | 'audit' | 'onChange' | 'now'>,
  sessionId: string,
): Promise<void> {
  const tell = async (reason: CarrierStopReason): Promise<void> => {
    deps.sessions.noteStopped(sessionId, reason);
    const at = (deps.now ?? (() => new Date().toISOString()))();
    const change: RecordingChange = { sessionId, from: 'stopped', to: 'stopped', reason, at };
    try {
      deps.onChange?.(change);
    } catch {
      // Reporting a change never undoes it.
    }
    await deps.audit?.(change);
  };
  // First, so that nothing that fails below leaves the recording running.
  deps.sessions.retryStop(sessionId, (outcome) => void tell(outcome).catch(() => undefined));
  await tell('carrier_unconfirmed');
}

/**
 * The engine's `RecordingControl` over a receptionist's sessions. `stop` is the only member.
 * The first `stop` of a live session stops the carrier recording and the transcript, writes one
 * audit row and reports the change. A caller's first request after an operator's stop is reported too,
 * because it is final; every later one, and one for a session that is not live, does
 * nothing.
 */
export function createRecordingControl(deps: RecordingControlDeps): RecordingControl {
  const now = deps.now ?? (() => new Date().toISOString());
  return Object.freeze({
    async stop(sessionId: string): Promise<void> {
      const outcome = await deps.sessions.stop(sessionId, deps.reason);
      if (outcome.result === 'not_live') return;
      if (outcome.result === 'stopped') deps.sessions.noteStopped(sessionId, deps.reason);
      // A caller who asks after the operator stopped changes one thing: it cannot be started again.
      if (outcome.result === 'stopped' || outcome.nowFinal) {
        const change: RecordingChange = {
          sessionId,
          from: outcome.result === 'stopped' ? 'recording' : 'stopped',
          to: 'stopped',
          reason: deps.reason,
          ...(deps.surface === undefined ? {} : { surface: deps.surface }),
          at: now(),
        };
        await deps.audit?.(change);
        try {
          deps.onChange?.(change);
        } catch {
          // Reporting a change never undoes it.
        }
      }
      if (outcome.result === 'already_stopped') {
        // Whoever asks now must not be told that it stopped either.
        if (deps.sessions.unconfirmed(sessionId)) throw new RecordingStopError();
        return;
      }
      if (outcome.audioError !== undefined) {
        await followUnconfirmedStop(deps, sessionId);
        throw new RecordingStopError();
      }
    },
  });
}
