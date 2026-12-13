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
//
// A stop the carrier does not confirm (PANT-2399) still stops the transcript at once. The carrier
// stop of that recording is tried again a fixed number of times (`STOP_RETRY_DELAYS_MS`) and once
// more when the call ends. Until a try succeeds the model is told the stop is not confirmed and the
// caller is not told it stopped; a later success gives the caller the fixed acknowledgement with the
// next reply.
import type { RecordingControl } from '@cardea/conversation';
import type { StoredTurn } from '../calls/records.js';
import type { AuditSurface, RecordingChangeReason } from '../log/audit.js';

export type RecordingMode = 'audio' | 'transcript_only';

/** A carrier recording that is running: its id and the one thing that can be done to it. */
export interface AudioHandle {
  recordingId: string;
  stop(): Promise<void>;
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
  /** The turns kept: every turn up to and including the one that asked to stop, and those after the operator started again. */
  turns: readonly StoredTurn[];
}

/**
 * What the carrier said about stopping its recording, on a change that concerns it:
 * `unconfirmed` (the stop failed and is tried again), `confirmed` (a later try succeeded) or
 * `never_confirmed` (the last try, at the end of the call, failed too).
 */
export type CarrierStop = 'unconfirmed' | 'confirmed' | 'never_confirmed';

/** What the model is told after a stop: why, and whether the carrier confirmed the audio stopped. */
export interface RecordingNotice {
  reason: RecordingChangeReason;
  confirmed: boolean;
}

/**
 * How long to wait before each further try of a carrier stop that failed, in milliseconds. One
 * more try is made when the call ends.
 */
export const STOP_RETRY_DELAYS_MS: readonly number[] = Object.freeze([2_000, 5_000, 15_000]);

/**
 * One real change of recording state, or news from the carrier about a stop (`carrier`; then `from`
 * and `to` are both `stopped` when the state itself did not change): ids and closed words only,
 * never anything that was said.
 */
export interface RecordingChange {
  sessionId: string;
  /** `transcript_only`: text was kept and no audio. */
  from: 'recording' | 'transcript_only' | 'stopped';
  to: 'recording' | 'stopped';
  reason: RecordingChangeReason;
  surface?: AuditSurface;
  /** Set when the carrier did not confirm a stop, or later did or never did. */
  carrier?: CarrierStop;
  /** ISO 8601. */
  at: string;
}

/** Why the operator cannot start a recording, or what became of the start. */
export type ResumeResult =
  | { result: 'started'; from: 'transcript_only' | 'stopped' }
  | { result: 'already_recording' | 'stopped_by_caller' | 'stopped' | 'not_live' }
  | { result: 'failed'; audioError: unknown };

export interface RecordingSessions {
  /** Starts tracking a session. With `sharedWith`, the session joins that live session's recording (one call, two sessions). */
  open(sessionId: string, init: { mode: RecordingMode; sharedWith?: string }): void;
  /** `recording` or `stopped` for a live session; undefined for one that is not live here. */
  state(sessionId: string): 'recording' | 'stopped' | undefined;
  mode(sessionId: string): RecordingMode | undefined;
  /** Keeps one line of the transcript; a no-op once recording stopped. */
  noteTurn(sessionId: string, role: StoredTurn['role'], text: string): void;
  /**
   * Starts the carrier recording for a session, once, unless recording already stopped. A start
   * that fails leaves the session transcript only. Resolves when the start settled; never rejects.
   */
  startAudio(sessionId: string, start: () => Promise<AudioHandle>): Promise<void>;
  /**
   * Flips a live session to stopped and stops its carrier recording. Returns `stopped` for the
   * call that made the change (with the carrier failure, if stopping the audio failed; that stop is
   * then tried again), `already_stopped` for any later one (`unconfirmed` while the carrier has not
   * confirmed an earlier stop), and `not_live` for a session that is not live here. A caller's
   * request (`reason`) is final for the call, also when the operator had stopped first.
   */
  stop(
    sessionId: string,
    reason?: RecordingChangeReason,
  ): Promise<
    | { result: 'stopped'; audioError?: unknown }
    | { result: 'already_stopped'; unconfirmed?: true }
    | { result: 'not_live' }
  >;
  /** True while a carrier stop of this call's audio failed and has not been confirmed since. */
  carrierUnconfirmed(sessionId: string): boolean;
  /** True once the caller asked to stop: nothing starts a recording of this call again. */
  stoppedByCaller(sessionId: string): boolean;
  /** Why `resumeAudio` would refuse now; undefined when it would start. */
  resumeRefusal(sessionId: string): 'already_recording' | 'stopped_by_caller' | 'not_live' | undefined;
  /**
   * The operator's start: begins a carrier recording on a session that has none or whose recording
   * the operator stopped, and keeps the transcript from here on. A stop, or the end of the call,
   * while the carrier is asked wins: what was started is stopped again.
   */
  resumeAudio(sessionId: string, start: () => Promise<AudioHandle>): Promise<ResumeResult>;
  /** What the model should be told about a stop, once per notice; undefined when there is nothing to tell. */
  takeNotice(sessionId: string): RecordingNotice | undefined;
  /** Sets what the next `takeNotice` reports; `confirmed` false when the carrier did not confirm the stop. */
  noteStopped(sessionId: string, reason: RecordingChangeReason, confirmed?: boolean): void;
  /**
   * True once after a caller's stop that the carrier did not confirm was confirmed by a later try:
   * the caller is owed the fixed acknowledgement with the next reply.
   */
  takeAcknowledgement(sessionId: string): boolean;
  /**
   * The session ended: its carrier recording is stopped and it is no longer live. A carrier stop
   * that is still unconfirmed is tried once more. Its facts stay readable.
   */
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
  stoppedAtTurn?: number;
  audio?: Promise<AudioHandle | undefined>;
  /** Every carrier recording of the call, in order. */
  audioRecordingIds: string[];
  notice?: RecordingNotice;
  /** Carrier stops that failed and are tried again. */
  unconfirmed: Pending[];
  /** The caller asked to stop and was not told it stopped: tell them when the carrier confirms. */
  ackOnConfirm: boolean;
  /** The carrier confirmed late; the caller hears the acknowledgement with the next reply. */
  ackDue: boolean;
  stoppedByCaller: boolean;
  /** How often a stop was asked for, so one asked while a start is in flight is seen. */
  stopRequests: number;
  resuming: boolean;
  /** Session ids that share this entry; the entry ends when its first (owning) session does. */
  owner: string;
}

/** A carrier stop that failed: the recording it is for, and its further tries. */
interface Pending {
  handle: AudioHandle;
  /** The session whose stop failed, for the report. */
  sessionId: string;
  reason: RecordingChangeReason;
  /** Further tries made so far. */
  tries: number;
  timer?: ReturnType<typeof setTimeout>;
  running?: Promise<void>;
}

/** How many ended sessions keep their facts in memory for a late reader; older ones are dropped. */
export const ENDED_SESSIONS_KEPT = 200;

export function createRecordingSessions(
  opts: {
    warn?(error: unknown, message: string): void;
    /** The carrier did not start the recording the call was announced with; it keeps a transcript only. */
    onAudioFailed?(sessionId: string): void;
    /**
     * A carrier stop that was not confirmed has settled: a later try succeeded (`confirmed`), or the
     * last try at the end of the call failed too (`never_confirmed`). A throw is ignored.
     */
    onCarrierStop?(sessionId: string, outcome: 'confirmed' | 'never_confirmed', reason: RecordingChangeReason): void;
    /** The waits before each further try of a failed carrier stop; `STOP_RETRY_DELAYS_MS` by default. */
    stopRetryDelaysMs?: readonly number[];
  } = {},
): RecordingSessions {
  const entries = new Map<string, Entry>();
  const ended: string[] = [];
  const warn = opts.warn ?? (() => {});
  const delays = opts.stopRetryDelaysMs ?? STOP_RETRY_DELAYS_MS;

  const report = (pending: Pending, outcome: 'confirmed' | 'never_confirmed'): void => {
    try {
      opts.onCarrierStop?.(pending.sessionId, outcome, pending.reason);
    } catch {
      // Reporting never changes what happened.
    }
  };

  /** One further try of a pending carrier stop. True when the carrier confirmed it. */
  const tryAgain = async (entry: Entry, pending: Pending): Promise<boolean> => {
    pending.tries += 1;
    try {
      await pending.handle.stop();
    } catch (error) {
      warn(error, 'a carrier recording could still not be stopped');
      return false;
    }
    entry.unconfirmed = entry.unconfirmed.filter((p) => p !== pending);
    // Still stopped, and nothing else unconfirmed: the stop is now true, so it may be said.
    if (entry.live && entry.state === 'stopped' && entry.unconfirmed.length === 0) {
      entry.notice = { reason: entry.stoppedByCaller ? 'caller_request' : pending.reason, confirmed: true };
      if (entry.ackOnConfirm) entry.ackDue = true;
    }
    if (entry.unconfirmed.length === 0) entry.ackOnConfirm = false;
    report(pending, 'confirmed');
    return true;
  };

  const schedule = (entry: Entry, pending: Pending): void => {
    const delay = delays[pending.tries];
    // Out of tries for now: the end of the call makes the last one.
    if (delay === undefined || !entry.live) return;
    pending.timer = setTimeout(() => {
      pending.timer = undefined;
      pending.running = tryAgain(entry, pending).then((ok) => {
        pending.running = undefined;
        if (!ok) schedule(entry, pending);
      });
    }, delay);
    pending.timer.unref?.();
  };

  /** Stops the session's carrier recording; a failure is kept and tried again. Rejects with the failure. */
  const stopAudio = async (entry: Entry, sessionId: string, reason: RecordingChangeReason): Promise<void> => {
    const handle = await entry.audio;
    if (handle === undefined) return;
    try {
      await handle.stop();
    } catch (error) {
      const pending: Pending = { handle, sessionId, reason, tries: 0 };
      entry.unconfirmed.push(pending);
      schedule(entry, pending);
      throw error;
    }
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
      entries.set(sessionId, {
        mode: init.mode,
        state: 'recording',
        live: true,
        turns: [],
        owner: sessionId,
        audioRecordingIds: [],
        unconfirmed: [],
        ackOnConfirm: false,
        ackDue: false,
        stoppedByCaller: false,
        stopRequests: 0,
        resuming: false,
      });
    },
    state: (sessionId) => {
      const entry = entries.get(sessionId);
      return entry?.live ? entry.state : undefined;
    },
    mode: (sessionId) => entries.get(sessionId)?.mode,
    noteTurn(sessionId, role, text) {
      const entry = entries.get(sessionId);
      if (!entry?.live || entry.state !== 'recording' || text === '') return;
      entry.turns.push({ idx: entry.turns.length, role, text });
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
        entry.audioRecordingIds.push(handle.recordingId);
        // Stopped, or over, while the start was in flight: the recording must not outlive that.
        if (entry.state === 'stopped' || !entry.live) {
          await handle.stop().catch((error) => warn(error, 'a carrier recording could not be stopped'));
        }
        return handle;
      })();
      await entry.audio;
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
      entry.audioRecordingIds.push(handle.recordingId);
      if (entry.stopRequests !== asked || !entry.live) {
        await handle.stop().catch((error) => warn(error, 'a carrier recording could not be stopped'));
        return { result: entry.stoppedByCaller ? 'stopped_by_caller' : entry.live ? 'stopped' : 'not_live' };
      }
      const from = entry.state === 'stopped' ? 'stopped' : 'transcript_only';
      entry.audio = Promise.resolve(handle);
      entry.mode = 'audio';
      entry.state = 'recording';
      entry.stoppedAtTurn = undefined;
      // The stop the model was to be told about no longer holds.
      entry.notice = undefined;
      return { result: 'started', from };
    },
    async stop(sessionId, reason) {
      const entry = entries.get(sessionId);
      if (!entry?.live) return { result: 'not_live' };
      entry.stopRequests += 1;
      if (reason === 'caller_request') entry.stoppedByCaller = true;
      if (entry.state === 'stopped') {
        if (entry.unconfirmed.length === 0) return { result: 'already_stopped' };
        if (reason === 'caller_request') entry.ackOnConfirm = true;
        return { result: 'already_stopped', unconfirmed: true };
      }
      // The state flips before anything is awaited: a second request finds it stopped.
      entry.state = 'stopped';
      entry.stoppedAtTurn = entry.turns.length;
      try {
        await stopAudio(entry, sessionId, reason ?? 'caller_request');
      } catch (audioError) {
        if (reason === 'caller_request') entry.ackOnConfirm = true;
        return { result: 'stopped', audioError };
      }
      return { result: 'stopped' };
    },
    carrierUnconfirmed: (sessionId) => (entries.get(sessionId)?.unconfirmed.length ?? 0) > 0,
    noteStopped(sessionId, reason, confirmed = true) {
      const entry = entries.get(sessionId);
      if (entry?.live) entry.notice = { reason, confirmed };
    },
    takeAcknowledgement(sessionId) {
      const entry = entries.get(sessionId);
      if (!entry?.live || !entry.ackDue) return false;
      entry.ackDue = false;
      return true;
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
      while (ended.length > ENDED_SESSIONS_KEPT) entries.delete(ended.shift() as string);
      // The last try of every carrier stop that was not confirmed.
      for (const pending of [...entry.unconfirmed]) {
        if (pending.timer !== undefined) clearTimeout(pending.timer);
        pending.timer = undefined;
        await pending.running;
        if (!entry.unconfirmed.includes(pending)) continue;
        if (!(await tryAgain(entry, pending))) {
          entry.unconfirmed = entry.unconfirmed.filter((p) => p !== pending);
          report(pending, 'never_confirmed');
        }
      }
      entry.ackOnConfirm = false;
      entry.ackDue = false;
      if (entry.state === 'recording') {
        const handle = await entry.audio;
        await handle
          ?.stop()
          .catch((error) => warn(error, 'a carrier recording could not be stopped at call end'));
      }
    },
    facts(sessionId) {
      const entry = entries.get(sessionId);
      if (entry === undefined) return undefined;
      const [firstId, ...moreIds] = entry.audioRecordingIds;
      return {
        recordingMode: entry.mode,
        recordingState: entry.state === 'stopped' ? 'stopped' : 'on',
        ...(entry.stoppedAtTurn === undefined ? {} : { transcriptStoppedAtTurn: entry.stoppedAtTurn }),
        ...(firstId === undefined ? {} : { audioRecordingId: firstId }),
        ...(moreIds.length === 0 ? {} : { moreAudioRecordingIds: moreIds }),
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
      'Recording was marked stopped and no more text is kept, but the carrier did not confirm that the audio recording stopped; it is tried again.',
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
 * The engine's `RecordingControl` over a receptionist's sessions. `stop` is the only member.
 * The first `stop` of a live session stops the carrier recording and the transcript, writes one
 * audit row and reports the change; every later one, and one for a session that is not live, does
 * nothing.
 */
export function createRecordingControl(deps: RecordingControlDeps): RecordingControl {
  const now = deps.now ?? (() => new Date().toISOString());
  return Object.freeze({
    async stop(sessionId: string): Promise<void> {
      const outcome = await deps.sessions.stop(sessionId, deps.reason);
      if (outcome.result === 'already_stopped' && outcome.unconfirmed) {
        // Stopped already, but the carrier has not confirmed it: this request may not be told it stopped either.
        deps.sessions.noteStopped(sessionId, deps.reason, false);
        throw new RecordingStopError();
      }
      if (outcome.result !== 'stopped') return;
      const unconfirmed = outcome.audioError !== undefined;
      deps.sessions.noteStopped(sessionId, deps.reason, !unconfirmed);
      const change: RecordingChange = {
        sessionId,
        from: 'recording',
        to: 'stopped',
        reason: deps.reason,
        ...(deps.surface === undefined ? {} : { surface: deps.surface }),
        ...(unconfirmed ? { carrier: 'unconfirmed' as const } : {}),
        at: now(),
      };
      await deps.audit?.(change);
      try {
        deps.onChange?.(change);
      } catch {
        // Reporting a change never undoes it.
      }
      if (unconfirmed) throw new RecordingStopError();
    },
  });
}

/**
 * Reports a carrier stop that settled after it was not confirmed (`RecordingSessions`'s
 * `onCarrierStop`): one audit row and one `recording.state` event, `stopped` to `stopped` with
 * `carrier` set. Never rejects.
 */
export function carrierStopReporter(
  deps: Pick<RecordingControlDeps, 'audit' | 'onChange' | 'now'> & {
    warn?(error: unknown, message: string): void;
  },
): (sessionId: string, outcome: 'confirmed' | 'never_confirmed', reason: RecordingChangeReason) => void {
  const now = deps.now ?? (() => new Date().toISOString());
  return (sessionId, outcome, reason) => {
    const change: RecordingChange = { sessionId, from: 'stopped', to: 'stopped', reason, carrier: outcome, at: now() };
    void Promise.resolve()
      .then(() => deps.audit?.(change))
      .catch((error) => deps.warn?.(error, 'the audit row of a carrier stop could not be written'));
    try {
      deps.onChange?.(change);
    } catch {
      // Reporting a change never undoes it.
    }
  };
}
