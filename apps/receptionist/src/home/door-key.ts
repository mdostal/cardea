// What an install keeps of the shared page for several companies (PANT-4908, D250, D251): the SHA-256 digest of the
// key that may open browser sessions here, and the devices a person removed on this company's own Devices page. One
// private file of the home. Without a digest the install is not joined, and every session made with it counts no more.
import { createHash, timingSafeEqual } from 'node:crypto';
import { readPrivateFile, writePrivateFile } from './private-file.js';
import type { HomePath } from './resolve.js';

export const DOOR_KEY_FILE = 'door-key.json';

/** A device as the shared page numbers it, for its whole life. */
export const DOOR_DEVICE = /^dev_[0-9a-f]{16}$/;

/** 32 random bytes in base64url. */
export const DOOR_KEY = /^[A-Za-z0-9_-]{43}$/;

/** A device is signed in for a year at most, so a removal need not be remembered much longer. */
const REMOVED_MS = 400 * 24 * 60 * 60 * 1000;

export interface DoorKeyFile {
  /** Undefined: not joined. */
  digest: string | undefined;
  removed: { device: string; at: string }[];
}

export function doorDigest(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

/** What the home keeps; a file that cannot be read counts as not joined. */
export function readDoorKey(home: HomePath): DoorKeyFile {
  try {
    const kept = JSON.parse(readPrivateFile(home, DOOR_KEY_FILE) ?? '{}') as { digest?: unknown; removed?: unknown };
    const removed = (Array.isArray(kept.removed) ? kept.removed : []) as DoorKeyFile['removed'];
    return {
      digest: typeof kept.digest === 'string' && /^[0-9a-f]{64}$/.test(kept.digest) ? kept.digest : undefined,
      removed: removed.filter((one) => typeof one?.device === 'string' && typeof one.at === 'string'),
    };
  } catch {
    return { digest: undefined, removed: [] };
  }
}

/** Writes the file. The caller holds the lock of the browser sessions, so a removal and a new session never cross. */
export function writeDoorKey(home: HomePath, kept: DoorKeyFile, now: Date): void {
  const removed = kept.removed.filter(({ at }) => now.getTime() - Date.parse(at) < REMOVED_MS);
  writePrivateFile(
    home,
    DOOR_KEY_FILE,
    `${JSON.stringify({ version: 1, digest: kept.digest ?? null, removed }, null, 2)}\n`,
  );
}

/** True when `presented` is the key this install joined with; compared in constant time. */
export function isDoorKey(kept: DoorKeyFile, presented: string): boolean {
  if (kept.digest === undefined) return false;
  return timingSafeEqual(Buffer.from(kept.digest, 'hex'), Buffer.from(doorDigest(presented), 'hex'));
}
