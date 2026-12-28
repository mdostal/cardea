// The last rehearsal of a receptionist (S16-12, PANT-3292), kept in `rehearsal.json` in its own directory. It holds
// scores, area names, counts and approval ids only: no word a simulated caller or the receptionist said.

import { readPrivateFile, withHomeLock, writePrivateFile } from '../home/private-file.js';
import type { HomePath } from '../home/resolve.js';
import { containedReceptionistDir, type Slug } from '../store/slug.js';
import type { RehearsalOutcome } from './test-calls.js';

const FILE = 'rehearsal.json';

/** A rehearsal as it is kept: the outcome and when it ran. */
export interface StoredRehearsal {
  at: string;
  outcome: RehearsalOutcome;
}

interface RehearsalFile {
  version: 1;
  last: StoredRehearsal;
}

function dirOf(home: HomePath, slug: Slug): HomePath {
  const dir = containedReceptionistDir(home, slug, { mustExist: true });
  if (!dir.ok) throw new Error(dir.reason);
  return dir.dir as string as HomePath;
}

/** The last rehearsal of `slug`; undefined before the first. */
export function readRehearsal(home: HomePath, slug: Slug): StoredRehearsal | undefined {
  const text = readPrivateFile(dirOf(home, slug), FILE);
  if (text === undefined) return undefined;
  const file = JSON.parse(text) as Partial<RehearsalFile>;
  if (file.version !== 1 || typeof file.last !== 'object' || file.last === null) {
    throw new Error(`${FILE} of this receptionist is not a rehearsal file; move it aside.`);
  }
  return file.last;
}

/** Keeps `outcome` as the last rehearsal of `slug`. */
export function writeRehearsal(
  home: HomePath,
  slug: Slug,
  outcome: RehearsalOutcome,
  at = new Date(),
): StoredRehearsal {
  const dir = dirOf(home, slug);
  const last: StoredRehearsal = { at: at.toISOString(), outcome };
  return withHomeLock(dir, FILE, () => {
    const file: RehearsalFile = { version: 1, last };
    writePrivateFile(dir, FILE, `${JSON.stringify(file, null, 2)}\n`);
    return last;
  });
}
