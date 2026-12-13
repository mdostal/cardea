// Deleting the audio of a call. Today the carrier holds every recording under the operator's own
// account and Cardea holds its id; a file under the receptionist's `recordings/` directory named by
// that id is the copy on this machine, when there is one.
import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { CallRecorder } from '../recording/host.js';
import { DataHandlingRefusal } from './types.js';

/** Local recordings live in `<receptionist dir>/recordings/<recording id>[.<extension>]`. */
export const LOCAL_RECORDINGS_DIR = 'recordings';

/** A provider's recorder, as far as deleting goes. One without `delete` offers no deletion. */
export type RecordingEraser = Pick<CallRecorder, 'delete'>;

/** The recorder of the channel a call came in on; undefined when that channel records nothing it can delete. */
export type ErasersByChannel = (channelId: string) => RecordingEraser | undefined;

/** Deletes the local files of one recording; true when there was one. Never follows a symlink. */
function deleteLocal(receptionistDir: string, recordingId: string): boolean {
  const dir = join(receptionistDir, LOCAL_RECORDINGS_DIR);
  let names: string[];
  try {
    if (!lstatSync(dir).isDirectory()) return false;
    names = readdirSync(dir);
  } catch {
    return false;
  }
  let deleted = false;
  for (const name of names) {
    if (name !== recordingId && !name.startsWith(`${recordingId}.`)) continue;
    const path = join(dir, name);
    if (!lstatSync(path).isFile()) continue;
    rmSync(path);
    deleted = true;
  }
  return deleted;
}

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
  if (deleteLocal(deps.dir, recordingId)) return 'deleted';
  const eraser = deps.erasers(call.channelId);
  if (eraser?.delete === undefined) return 'held';
  try {
    await eraser.delete(recordingId);
    return 'deleted';
  } catch (error) {
    if (!unreachable(error)) return 'held';
    throw new DataHandlingRefusal(
      'The provider that holds the call recordings could not be reached, so the calls are still stored. Run the command again to finish.',
    );
  }
}
