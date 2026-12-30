// Deleting the audio of a call. A Twilio recording is held by the carrier under the operator's own account and Cardea
// holds its id; a Plivo one is a file under the receptionist's `recordings/` directory, named by that id, and for a few
// minutes also at the carrier (recording/local-recordings.ts).
import type { CallRecorder } from '../recording/host.js';
import { LOCAL_RECORDING_ID, LocalRecordings } from '../recording/local-recordings.js';
import { DataHandlingRefusal } from './types.js';

/** A provider's recorder, as far as deleting goes. One without `delete` offers no deletion. */
export type RecordingEraser = Pick<CallRecorder, 'delete'>;

/** The recorder of the channel a call came in on; undefined when that channel records nothing it can delete. */
export type ErasersByChannel = (channelId: string) => RecordingEraser | undefined;

/** A meeting's sound is only ever a file here (PANT-4250): when that is gone, nothing is left. */
const ONLY_HERE: readonly string[] = ['channel.meet-browser', 'channel.capture'];

const unreachable = (error: unknown): boolean => {
  const kind = (error as { kind?: unknown } | null)?.kind;
  return kind !== 'refused' && kind !== 'not_configured' && kind !== 'invalid';
};

/**
 * Deletes one recording wherever it is. `held` means the provider keeps it: it offers no deletion, or it
 * refused. A provider that cannot be reached is a refusal, so the id is kept and a second run finishes.
 */
export async function eraseRecording(
  deps: { dir: string; erasers: ErasersByChannel },
  call: { channelId: string },
  recordingId: string,
): Promise<'deleted' | 'held'> {
  const local = LOCAL_RECORDING_ID.test(recordingId) ? new LocalRecordings(deps.dir) : undefined;
  // While the carrier may still have a copy, that one goes first: without the note beside it nobody would look for it.
  if (local?.pending(recordingId) === undefined && local?.delete(recordingId)) return 'deleted';
  if (ONLY_HERE.includes(call.channelId)) return 'deleted';
  const eraser = deps.erasers(call.channelId);
  if (eraser?.delete === undefined) return 'held';
  try {
    await eraser.delete(recordingId);
    local?.delete(recordingId);
    return 'deleted';
  } catch (error) {
    if (!unreachable(error)) return 'held';
    throw new DataHandlingRefusal(
      'The provider that holds the call recordings could not be reached, so the calls are still stored. Run the command again to finish.',
    );
  }
}
