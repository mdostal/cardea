// Recording state for live sessions, and the one control over it (s1-recording-minimum, D26, D42).
//
// `RecordingSessions` is one receptionist's table: per live session, how it is recorded (carrier
// audio or a transcript only), whether recording has been stopped, the transcript kept so far and
// the carrier's recording handle. A receptionist has its own table, so a session id from another
// receptionist finds nothing here (D10).
//
// `createRecordingControl` builds the engine's `RecordingControl`: its only member is
// `stop(sessionId)`. Stopping is idempotent and monotonic: nothing here, or anywhere else, starts
// a recording again or resumes a transcript once it stopped. Who asked (the caller or the operator,
// and through which surface) is fixed when the control is built, never passed by whoever calls
// `stop`, so nothing said on a call can choose it.
import type { RecordingControl } from '@cardea/conversation';
import type { AuditSurface, RecordingChangeReason } from '../log/audit.js';
import type { StoredTurn } from '../operations/types.js';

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
  /** The turns kept: every turn up to and including the one that asked to stop, none after it. */
  turns: readonly StoredTurn[];
}

/** One real change of recording state: ids and closed words only, never anything that was said. */
export interface RecordingChange {
  sessionId: string;
  from: 'recording';
  to: 'stopped';
  reason: RecordingChangeReason;
  surface?: AuditSurface;
  /** ISO 8601. */
  at: string;
}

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
   * call that made the change (with the carrier failure, if stopping the audio failed),
   * `already_stopped` for any later one, and `not_live` for a session that is not live here.
   */
  stop(
    sessionId: string,
  ): Promise<{ result: 'stopped'; audioError?: unknown } | { result: 'already_stopped' | 'not_live' }>;
  /** Why the model should be told recording stopped, once per stop; undefined when there is nothing to tell. */
  takeNotice(sessionId: string): RecordingChangeReason | undefined;
  /** Sets the reason the next `takeNotice` reports. */
  noteStopped(sessionId: string, reason: RecordingChangeReason): void;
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
  stoppedAtTurn?: number;
  audio?: Promise<AudioHandle | undefined>;
  audioRecordingId?: string;
  notice?: RecordingChangeReason;
  /** Session ids that share this entry; the entry ends when its first (owning) session does. */
  owner: string;
}

/** How many ended sessions keep their facts in memory for a late reader; older ones are dropped. */
export const ENDED_SESSIONS_KEPT = 200;

export function createRecordingSessions(
  opts: { warn?(error: unknown, message: string): void } = {},
): RecordingSessions {
  const entries = new Map<string, Entry>();
  const ended: string[] = [];
  const warn = opts.warn ?? (() => {});

  const stopAudio = async (entry: Entry): Promise<void> => {
    const handle = await entry.audio;
    if (handle !== undefined) await handle.stop();
  };

  return {
    open(sessionId, init) {
      const shared = init.sharedWith === undefined ? undefined : entries.get(init.sharedWith);
      if (shared?.live) {
        entries.set(sessionId, shared);
        return;
      }
      entries.set(sessionId, { mode: init.mode, state: 'recording', live: true, turns: [], owner: sessionId });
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
          return undefined;
        }
        entry.audioRecordingId = handle.recordingId;
        // Stopped, or over, while the start was in flight: the recording must not outlive that.
        if (entry.state === 'stopped' || !entry.live) {
          await handle.stop().catch((error) => warn(error, 'a carrier recording could not be stopped'));
        }
        return handle;
      })();
      await entry.audio;
    },
    async stop(sessionId) {
      const entry = entries.get(sessionId);
      if (!entry?.live) return { result: 'not_live' };
      if (entry.state === 'stopped') return { result: 'already_stopped' };
      // The state flips before anything is awaited: a second request finds it stopped.
      entry.state = 'stopped';
      entry.stoppedAtTurn = entry.turns.length;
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
      while (ended.length > ENDED_SESSIONS_KEPT) entries.delete(ended.shift() as string);
      if (entry.state === 'recording') {
        await stopAudio(entry).catch((error) => warn(error, 'a carrier recording could not be stopped at call end'));
      }
    },
    facts(sessionId) {
      const entry = entries.get(sessionId);
      if (entry === undefined) return undefined;
      return {
        recordingMode: entry.mode,
        recordingState: entry.state === 'stopped' ? 'stopped' : 'on',
        ...(entry.stoppedAtTurn === undefined ? {} : { transcriptStoppedAtTurn: entry.stoppedAtTurn }),
        ...(entry.audioRecordingId === undefined ? {} : { audioRecordingId: entry.audioRecordingId }),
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
      'Recording was marked stopped and no more text is kept, but the carrier did not confirm that the audio recording stopped.',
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
      const outcome = await deps.sessions.stop(sessionId);
      if (outcome.result !== 'stopped') return;
      deps.sessions.noteStopped(sessionId, deps.reason);
      const change: RecordingChange = {
        sessionId,
        from: 'recording',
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
      if (outcome.audioError !== undefined) throw new RecordingStopError();
    },
  });
}
