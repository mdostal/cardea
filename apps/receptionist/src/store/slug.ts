// The only place a receptionist slug becomes a filesystem path (R0.2, B2.6, B2.6b).
// Every entry point (the CLI, the F6 answers file, a registry read, the `.tmp-*` work
// directory and orphan adoption) calls parseSlug and then containedReceptionistDir; the
// source-scan test in test/store/slug.test.ts fails if any other module joins the
// receptionists directory name with a variable.
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  type Stats,
} from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';

/** Branded instance home path. f2-home-token declares it in home/resolve.ts; until then this structural alias stands in. */
export type HomePath = string & { __brand: 'HomePath' };

/** `[a-z0-9-]{1,32}`, no leading hyphen, not reserved. Only parseSlug produces one. */
export type Slug = string & { __brand: 'Slug' };

/** A receptionist directory that passed the contained join. Only containedReceptionistDir produces one. */
export type ReceptionistDir = string & { __brand: 'ReceptionistDir' };

export type SlugResult = { ok: true; slug: Slug } | { ok: false; reason: string };
export type DirResult = { ok: true; dir: ReceptionistDir } | { ok: false; reason: string };

/** The directory under the instance home that holds one directory per receptionist. */
export const RECEPTIONISTS_DIR = 'receptionists';

export const SLUG_MAX_LENGTH = 32;

/** Names that never become a slug. `_install` is the install-level secret scope (F4). */
export const RESERVED_SLUGS: readonly string[] = [
  '_install',
  '.',
  '..',
  'tmp',
  'instance',
  'adapters',
  'default',
  'admin',
  'system',
  'all',
  'null',
  'undefined',
];

/** Prefix of the create-then-rename work directories; no slug may start with it. */
export const RESERVED_SLUG_PREFIX = '.tmp-';

const SLUG_PATTERN = /^[a-z0-9-]+$/;
const FIX = 'use 1 to 32 characters from a-z, 0-9 and "-", not starting with "-"';

/** Quotes an input for an error message: truncated, with NUL and other control characters escaped, never raw. */
function show(input: string): string {
  const clipped = input.length > 40 ? `${input.slice(0, 40)}…` : input;
  return JSON.stringify(clipped).replace(
    /\p{C}/gu,
    (ch) => `\\u{${(ch.codePointAt(0) ?? 0).toString(16).padStart(4, '0')}}`,
  );
}

export function parseSlug(input: string): SlugResult {
  if (typeof input !== 'string') return { ok: false, reason: `slug must be a string; ${FIX}` };
  if (input.length === 0) return { ok: false, reason: `slug is empty; ${FIX}` };
  if (RESERVED_SLUGS.includes(input) || input.startsWith(RESERVED_SLUG_PREFIX)) {
    return { ok: false, reason: `slug ${show(input)} is a reserved name; choose another name (${FIX})` };
  }
  if (input.length > SLUG_MAX_LENGTH) {
    return { ok: false, reason: `slug ${show(input)} is ${input.length} characters long; ${FIX}` };
  }
  if (!SLUG_PATTERN.test(input)) {
    return { ok: false, reason: `slug ${show(input)} contains a character other than a-z, 0-9 and "-"; ${FIX}` };
  }
  if (input.startsWith('-')) return { ok: false, reason: `slug ${show(input)} starts with "-"; ${FIX}` };
  return { ok: true, slug: input as Slug };
}

/** True when `child` lies strictly below `parent`; both must already be real paths. */
export function isStrictlyInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function lstatOrUndefined(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * The one contained join: `<home>/receptionists/<slug>`. Refuses a symlinked or missing
 * receptionists directory, a symlinked or non-directory entry, and a result whose realpath
 * leaves the realpath of `<home>/receptionists/`. With `mustExist`, a missing entry fails.
 */
export function containedReceptionistDir(home: HomePath, slug: Slug, opts: { mustExist?: boolean } = {}): DirResult {
  // Re-parse: a cast string must not slip past the brand.
  const parsed = parseSlug(slug);
  if (!parsed.ok) return parsed;
  const root = join(home, RECEPTIONISTS_DIR);
  const dir = join(root, parsed.slug);
  try {
    const rootStat = lstatOrUndefined(root);
    if (rootStat === undefined) {
      return { ok: false, reason: `${root} does not exist; run cardea init to create the instance home` };
    }
    if (rootStat.isSymbolicLink()) {
      return { ok: false, reason: `${root} is a symlink; replace it with a real directory (Cardea refuses symlinks)` };
    }
    if (!rootStat.isDirectory()) {
      return { ok: false, reason: `${root} is not a directory; move it aside and run cardea init` };
    }
    const entry = lstatOrUndefined(dir);
    if (entry === undefined && opts.mustExist) {
      return { ok: false, reason: `${dir} does not exist; check the slug with cardea receptionist list` };
    }
    if (entry?.isSymbolicLink()) {
      return { ok: false, reason: `${dir} is a symlink; replace it with a real directory (Cardea refuses symlinks)` };
    }
    if (entry !== undefined && !entry.isDirectory()) {
      return { ok: false, reason: `${dir} is not a directory; move it aside` };
    }
    const realRoot = realpathSync(root);
    const realDir = entry === undefined ? join(realRoot, parsed.slug) : realpathSync(dir);
    if (!isStrictlyInside(realRoot, realDir)) {
      return { ok: false, reason: `${dir} resolves to ${realDir}, outside ${realRoot}; remove the entry` };
    }
    return { ok: true, dir: dir as ReceptionistDir };
  } catch (error) {
    return { ok: false, reason: `cannot check ${dir}: ${(error as Error).message}` };
  }
}

/** True when something exists at `<home>/receptionists`; the create path makes the directory when nothing does. */
export function receptionistsRootExists(home: HomePath): boolean {
  return lstatOrUndefined(join(home, RECEPTIONISTS_DIR)) !== undefined;
}

/**
 * Makes sure `<home>/receptionists` is a real directory, creating it (mode 0700, non-recursive) when
 * it is missing. Refuses a symlink or a non-directory at that path. `created` says whether this call made it.
 */
export function ensureReceptionistsRoot(
  home: HomePath,
): { ok: true; created: boolean } | { ok: false; reason: string } {
  const root = join(home, RECEPTIONISTS_DIR);
  try {
    let created = false;
    try {
      mkdirSync(root, { recursive: false, mode: 0o700 });
      created = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const stat = lstatSync(root);
    if (stat.isSymbolicLink()) {
      return { ok: false, reason: `${root} is a symlink; replace it with a real directory (Cardea refuses symlinks)` };
    }
    if (!stat.isDirectory())
      return { ok: false, reason: `${root} is not a directory; move it aside and run cardea init` };
    return { ok: true, created };
  } catch (error) {
    return { ok: false, reason: `cannot create ${root}: ${(error as Error).message}` };
  }
}

/**
 * The work directory of the create path, `<home>/receptionists/.tmp-<slug>-<random>`: a new
 * receptionist is built there and renamed to its slug directory. The slug goes through the same
 * contained join first, so the work directory sits next to the directory it will become. The path
 * is not created; use makeReceptionistDirExclusive.
 */
export function containedWorkDir(home: HomePath, slug: Slug): DirResult {
  const target = containedReceptionistDir(home, slug);
  if (!target.ok) return target;
  const name = `${RESERVED_SLUG_PREFIX}${slug}-${randomBytes(8).toString('hex')}`;
  return { ok: true, dir: join(home, RECEPTIONISTS_DIR, name) as ReceptionistDir };
}

/**
 * Creates a receptionist directory with an exclusive, non-recursive mkdir (mode 0700): it fails
 * if anything already exists at the path. Re-checks containment afterwards and removes the
 * directory again if the receptionists directory was swapped meanwhile.
 */
export function makeReceptionistDirExclusive(dir: ReceptionistDir): { ok: true } | { ok: false; reason: string } {
  try {
    mkdirSync(dir, { recursive: false, mode: 0o700 });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') return { ok: false, reason: `${dir} already exists; choose another slug or remove it` };
    return { ok: false, reason: `cannot create ${dir}: ${(error as Error).message}` };
  }
  try {
    const root = join(dir, '..');
    const rootStat = lstatSync(root);
    const realDir = realpathSync(dir);
    if (
      rootStat.isSymbolicLink() ||
      !isStrictlyInside(realpathSync(root), realDir) ||
      lstatSync(dir).isSymbolicLink()
    ) {
      rmdirSync(dir);
      return { ok: false, reason: `${dir} left the receptionists directory while it was created; check ${root}` };
    }
  } catch (error) {
    return { ok: false, reason: `cannot check ${dir} after creating it: ${(error as Error).message}` };
  }
  return { ok: true };
}

const WORK_DIR_PATTERN = /^\.tmp-(.+)-[0-9a-f]{16}$/;

/**
 * The work directories a crashed create left behind: every entry of `<home>/receptionists` named
 * `.tmp-<slug>-<random>` whose slug passes parseSlug. Any other entry is not Cardea's and is not
 * listed. A home with no receptionists directory has none.
 */
export function leftoverWorkDirs(
  home: HomePath,
): { ok: true; dirs: ReceptionistDir[] } | { ok: false; reason: string } {
  const root = join(home, RECEPTIONISTS_DIR);
  try {
    const rootStat = lstatOrUndefined(root);
    if (rootStat === undefined) return { ok: true, dirs: [] };
    if (rootStat.isSymbolicLink()) {
      return { ok: false, reason: `${root} is a symlink; replace it with a real directory (Cardea refuses symlinks)` };
    }
    if (!rootStat.isDirectory()) {
      return { ok: false, reason: `${root} is not a directory; move it aside and run cardea init` };
    }
    const dirs = readdirSync(root)
      .sort()
      .filter((name) => {
        const slug = WORK_DIR_PATTERN.exec(name)?.[1];
        return slug !== undefined && parseSlug(slug).ok;
      })
      .map((name) => join(root, name) as ReceptionistDir);
    return { ok: true, dirs };
  } catch (error) {
    return { ok: false, reason: `cannot read ${root}: ${(error as Error).message}` };
  }
}

/**
 * Every entry of `<home>/receptionists`, sorted by name, each with its `lstat` result, for doctor
 * to compare with the registry. Links are reported, never followed. None when the receptionists
 * directory is missing or is not a real directory.
 */
export function receptionistsEntries(home: HomePath): { name: string; path: string; stat: Stats }[] {
  const root = join(home, RECEPTIONISTS_DIR);
  const rootStat = lstatOrUndefined(root);
  if (rootStat === undefined || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return [];
  return readdirSync(root)
    .sort()
    .map((name) => ({ name, path: join(root, name) }))
    .flatMap(({ name, path }) => {
      const stat = lstatOrUndefined(path);
      return stat === undefined ? [] : [{ name, path, stat }];
    });
}

/**
 * Removes a receptionist directory and everything in it: a leftover work directory, or the directory
 * of a create whose registry row was never written. Runs the checks of the contained join first: the
 * receptionists directory and the entry must be real directories and the entry's realpath must sit
 * inside the receptionists directory. Links inside the tree are unlinked, never followed. `removed`
 * is false when nothing was there.
 */
export function removeReceptionistDir(
  dir: ReceptionistDir,
): { ok: true; removed: boolean } | { ok: false; reason: string } {
  try {
    const root = join(dir, '..');
    const rootStat = lstatOrUndefined(root);
    if (rootStat === undefined) return { ok: true, removed: false };
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      return { ok: false, reason: `${root} is not a real directory; replace it with one (Cardea refuses symlinks)` };
    }
    const entry = lstatOrUndefined(dir);
    if (entry === undefined) return { ok: true, removed: false };
    if (entry.isSymbolicLink()) {
      return { ok: false, reason: `${dir} is a symlink and Cardea will not follow or remove it; remove the link` };
    }
    if (!entry.isDirectory()) return { ok: false, reason: `${dir} is not a directory; remove it` };
    const realDir = realpathSync(dir);
    if (!isStrictlyInside(realpathSync(root), realDir)) {
      return { ok: false, reason: `${dir} resolves to ${realDir}, outside ${root}; remove the entry` };
    }
    rmSync(dir, { recursive: true, force: true });
    return { ok: true, removed: true };
  } catch (error) {
    return { ok: false, reason: `cannot remove ${dir}: ${(error as Error).message}` };
  }
}

/**
 * Every entry of a receptionist directory, the directory itself first, each with its `lstat`
 * result. Only real directories are descended into, so a link is reported and never followed.
 */
export function receptionistTree(
  dir: ReceptionistDir,
  lstat: (path: string) => Stats = lstatSync,
): { path: string; stat: Stats }[] {
  const entries: { path: string; stat: Stats }[] = [];
  const pending: string[] = [dir];
  for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
    const stat = lstat(path);
    entries.push({ path, stat });
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      const parent = path;
      pending.push(...readdirSync(parent).map((name) => join(parent, name)));
    }
  }
  return entries;
}

/** Moves the whole receptionists directory between two folders of one file system, when there is one. */
export function moveReceptionistsRoot(from: string, to: string): void {
  if (existsSync(join(from, RECEPTIONISTS_DIR))) renameSync(join(from, RECEPTIONISTS_DIR), join(to, RECEPTIONISTS_DIR));
}

/** Deletes the whole receptionists directory of a home whose install is being put back or replaced. */
export function removeReceptionistsRoot(home: HomePath): void {
  rmSync(join(home, RECEPTIONISTS_DIR), { recursive: true, force: true });
}
