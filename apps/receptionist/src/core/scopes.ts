// Per-adapter scope directories (R0.6, B4.13): `<home>/receptionists/<slug>/adapters/<adapter-id>`.
// Each adapter gets its own directory under its receptionist, created 0700; the directory is never the
// receptionist root or a sibling adapter's directory, and any symlink on the way is refused.
import { lstatSync, mkdirSync, realpathSync, type Stats } from 'node:fs';
import { join, relative } from 'node:path';
import { ADAPTER_ID_GRAMMAR, isAdapterId } from '@cardea/conversation';
import { containedReceptionistDir, type HomePath, isStrictlyInside, parseSlug } from '../store/slug.js';

/** The directory under a receptionist that holds one directory per adapter. */
export const ADAPTERS_DIR = 'adapters';

function lstatOrUndefined(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Creates `path` (mode 0700) unless it exists; refuses a symlink or a non-directory at the path. */
function ensurePrivateDir(path: string): void {
  let stat = lstatOrUndefined(path);
  if (stat === undefined) {
    try {
      mkdirSync(path, { recursive: false, mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    stat = lstatSync(path);
  }
  if (stat.isSymbolicLink()) {
    throw new Error(`${path} is a symlink; replace it with a real directory (Cardea refuses symlinks)`);
  }
  if (!stat.isDirectory()) throw new Error(`${path} is not a directory; move it aside`);
}

/**
 * The scope directory of one adapter in one receptionist, created with mode 0700 when missing. The
 * receptionist must already exist. Throws when the slug or adapter id is invalid, when any part of the
 * path is a symlink, or when the real path is not exactly the adapter's own directory.
 */
export function scopeFor(home: HomePath, slug: string, adapterId: string): string {
  const parsed = parseSlug(slug);
  if (!parsed.ok) throw new Error(parsed.reason);
  if (!isAdapterId(adapterId)) {
    throw new Error(`adapter id ${JSON.stringify(String(adapterId).slice(0, 64))} must match ${ADAPTER_ID_GRAMMAR}`);
  }
  const receptionist = containedReceptionistDir(home, parsed.slug, { mustExist: true });
  if (!receptionist.ok) throw new Error(receptionist.reason);

  const adaptersDir = join(receptionist.dir, ADAPTERS_DIR);
  const dir = join(adaptersDir, adapterId);
  ensurePrivateDir(adaptersDir);
  ensurePrivateDir(dir);

  const realReceptionist = realpathSync(receptionist.dir);
  const realAdapters = realpathSync(adaptersDir);
  const realDir = realpathSync(dir);
  // The real path must be the adapter's own entry: one level below <receptionist>/adapters.
  if (
    !isStrictlyInside(realReceptionist, realAdapters) ||
    relative(realReceptionist, realAdapters) !== ADAPTERS_DIR ||
    !isStrictlyInside(realAdapters, realDir) ||
    relative(realAdapters, realDir) !== adapterId
  ) {
    throw new Error(`${dir} resolves to ${realDir}, not the adapter's own directory; remove the entry`);
  }
  return dir;
}
