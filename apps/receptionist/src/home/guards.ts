// Filesystem safety for the instance home (B2.8, B2.14). Every file and directory Cardea creates under
// the home goes through these helpers, so the private mode is given when the entry is created and is
// never fixed afterwards with a chmod.
import { existsSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { type AccessHost, defaultAccessHost, makePrivate } from './access.js';

const PRIVATE_UMASK = 0o077;
const PRIVATE_DIR_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;

/**
 * Throws when the realpath of `path` is inside a git work tree (this checkout or any other), so
 * receptionist files and secrets cannot be committed by accident. Symlinks are followed; a path that
 * does not exist yet is judged by the realpath of its nearest existing ancestor.
 */
export function assertHomeSafe(path: string): void {
  const real = realpathOfNearest(resolve(path));
  const workTree = enclosingWorkTree(real);
  if (workTree !== undefined) {
    throw new Error(
      `Refusing the Cardea home ${path}: its real path ${real} is inside the git work tree ${workTree}. ` +
        'Choose a home outside any git repository with --home or CARDEA_HOME.',
    );
  }
}

/**
 * The git work tree that holds the real location of `path` (symlinks followed, a missing tail judged
 * by its nearest existing ancestor), or undefined when there is none.
 */
export function gitWorkTreeOf(path: string): string | undefined {
  return enclosingWorkTree(realpathOfNearest(resolve(path)));
}

/** Sets the process umask to 077. Call it before Cardea creates any file. */
export function setPrivateUmask(): void {
  process.umask(PRIVATE_UMASK);
}

/**
 * Creates `path` (and any missing parents) with mode 0700. An existing directory is left as it is. On
 * Windows, where a mode means nothing, the first directory it creates gets an access list that lets in
 * only the current user, SYSTEM and Administrators (inheritance off), so everything Cardea later creates
 * inside inherits it; it throws when Windows refuses (PANT-3727).
 */
export function mkdirPrivate(path: string, access: AccessHost = defaultAccessHost()): void {
  const first = mkdirSync(path, { recursive: true, mode: PRIVATE_DIR_MODE });
  if (first !== undefined) makePrivate(first, 'directory', access);
}

/** `fs.openSync` with mode 0600, so a file it creates is private from the moment it exists. */
export function openPrivate(path: string, flags: number): number {
  return openSync(path, flags, PRIVATE_FILE_MODE);
}

function realpathOfNearest(path: string): string {
  const missing: string[] = [];
  let current = path;
  for (;;) {
    try {
      return join(realpathSync(current), ...missing);
    } catch (error) {
      const parent = dirname(current);
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === current) throw error;
      missing.unshift(basename(current));
      current = parent;
    }
  }
}

function enclosingWorkTree(path: string): string | undefined {
  let current = path;
  for (;;) {
    // `.git` is a directory in a plain checkout and a file in a linked worktree or submodule.
    if (existsSync(join(current, '.git'))) return current;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}
