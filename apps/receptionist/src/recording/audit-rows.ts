// The audit rows of a recording change (s1-recording-minimum, PANT-2399): one
// `recording_state_changed` row when the state changed, and one `recording_carrier_stop` row when
// the carrier did not confirm a stop, or later did or never did. Ids and closed words only.
import { RECORDING_CARRIER_STOP, RECORDING_STATE_CHANGED, writeAudit } from '../log/audit.js';
import type { Store } from '../store/sqlite.js';
import type { RecordingChange } from './control.js';

export async function writeRecordingAudit(
  store: Store,
  receptionistId: string,
  change: RecordingChange,
): Promise<void> {
  const actor = change.reason === 'operator' ? 'operator' : 'system';
  const surface = change.surface === undefined ? {} : { surface: change.surface };
  if (change.from !== change.to) {
    await writeAudit(store, {
      kind: RECORDING_STATE_CHANGED,
      actor,
      receptionistId,
      at: change.at,
      sessionId: change.sessionId,
      from: change.from,
      to: change.to,
      reason: change.reason,
      ...surface,
    });
  }
  if (change.carrier !== undefined) {
    await writeAudit(store, {
      kind: RECORDING_CARRIER_STOP,
      // The carrier's answer is the system's news, whoever asked for the stop.
      actor: 'system',
      receptionistId,
      at: change.at,
      sessionId: change.sessionId,
      outcome: change.carrier,
      reason: change.reason,
      ...surface,
    });
  }
}
