// The operator's stop (s1-recording-minimum): what `calls.recording.stop` calls for one
// receptionist. It goes through the same sessions and the same control as a caller's request; the
// only difference is the reason and the surface on the audit row. The start is operator-start.ts.
import type { AuditSurface } from '../log/audit.js';
import type { RecordingStopAccess } from '../operations/types.js';
import { createRecordingControl, type RecordingControlDeps, RecordingStopError } from './control.js';

export function createOperatorRecordingStop(
  deps: Pick<RecordingControlDeps, 'sessions' | 'audit' | 'onChange' | 'now'>,
): RecordingStopAccess {
  return {
    async stop(sessionId: string, by: { via: AuditSurface }) {
      const before = deps.sessions.state(sessionId);
      if (before === undefined) return 'not_live';
      if (before === 'stopped') {
        // A start may be in flight: the stop still counts, and what it starts is stopped again.
        await deps.sessions.stop(sessionId, 'operator');
        if (deps.sessions.unconfirmed(sessionId)) throw new RecordingStopError();
        return 'already_stopped';
      }
      await createRecordingControl({ ...deps, reason: 'operator', surface: by.via }).stop(sessionId);
      return 'stopped';
    },
  };
}
