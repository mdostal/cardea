// The operator's start (ui-recording-toggle, D26, D42): what `calls.recording.start` calls for one
// receptionist. It is a port of its own, apart from the engine's stop-only `RecordingControl`, and
// nothing on the conversation path holds it: no model action, no tool and nothing a caller says can
// reach it. The caller always hears the announcement first, and after a caller asked to stop there is
// no start for the rest of the call.
import type { AuditSurface } from '../log/audit.js';
import { type AudioHandle, followUnconfirmedStop, type RecordingControlDeps, type ResumeResult } from './control.js';
import { RECORDING_ANNOUNCEMENT } from './wording.js';

export type RecordingStartRefusal =
  'not_live' | 'already_recording' | 'stopped_by_caller' | 'unsupported_by_runtime' | 'stopped' | 'carrier_failed';

/** What an operator is told; fixed text, nothing from the call or the carrier. */
const REFUSALS: Readonly<Record<RecordingStartRefusal, string>> = Object.freeze({
  not_live: 'The call is not live, so there is nothing to record.',
  already_recording: 'The call is already being recorded.',
  stopped_by_caller: 'The caller asked not to be recorded. Recording cannot be started again on this call.',
  unsupported_by_runtime: 'This channel cannot record audio.',
  stopped: 'Recording was stopped again before it had started.',
  carrier_failed: 'The carrier did not start the recording. The caller was told it would; nothing is recorded.',
});

export class RecordingStartError extends Error {
  override readonly name = 'RecordingStartError';
  constructor(readonly code: RecordingStartRefusal) {
    super(REFUSALS[code]);
  }
}

export interface OperatorRecordingPort {
  /** Announces and starts the audio recording of a live call; rejects with a `RecordingStartError`. */
  start(sessionId: string, by: { via: AuditSurface }): Promise<void>;
}

export interface OperatorRecordingStartDeps
  extends Pick<RecordingControlDeps, 'sessions' | 'audit' | 'onChange' | 'now'> {
  /** Starts the carrier's recording of a session; undefined where audio cannot be recorded. */
  audioStarter(sessionId: string): (() => Promise<AudioHandle>) | undefined;
  /**
   * Speaks a fixed line to the caller, then runs `after`, then keeps the line in the transcript.
   * Absent on a path where nothing can be spoken outside a model turn. Rejects when the call is over.
   */
  announce?<T>(sessionId: string, line: string, after: () => Promise<T>): Promise<T>;
  /** The announcement in the receptionist's wording, as a sentence of its own; absent, the long one. */
  announcement?(): Promise<string>;
  /** Receives failures, never anything that was said. */
  warn?(error: unknown, message: string): void;
}

export function createOperatorRecordingStart(deps: OperatorRecordingStartDeps): OperatorRecordingPort {
  const now = deps.now ?? (() => new Date().toISOString());
  return Object.freeze({
    async start(sessionId: string, by: { via: AuditSurface }): Promise<void> {
      const refused = deps.sessions.resumeRefusal(sessionId);
      if (refused !== undefined) throw new RecordingStartError(refused);
      const start = deps.audioStarter(sessionId);
      if (start === undefined || deps.announce === undefined) throw new RecordingStartError('unsupported_by_runtime');

      const began = async (): Promise<ResumeResult> => {
        const outcome = await deps.sessions.resumeAudio(sessionId, start);
        if (outcome.result !== 'started') return outcome;
        const change = {
          sessionId,
          from: outcome.from,
          to: 'recording',
          reason: 'operator',
          surface: by.via,
          at: now(),
        } as const;
        await deps.audit?.(change);
        try {
          deps.onChange?.(change);
        } catch {
          // Reporting a change never undoes it.
        }
        return outcome;
      };

      const line = (await deps.announcement?.()) ?? RECORDING_ANNOUNCEMENT;
      const outcome = await deps.announce(sessionId, line, began);
      if (outcome.result === 'started') return;
      if (outcome.result === 'failed') {
        deps.warn?.(outcome.audioError, 'the carrier recording could not be started for the operator');
        throw new RecordingStartError('carrier_failed');
      }
      if (outcome.unconfirmed) await followUnconfirmedStop(deps, sessionId);
      throw new RecordingStartError(outcome.result);
    },
  });
}
