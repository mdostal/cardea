// Creates an instance and its receptionists (R0.3). `init`, `receptionist add` and `receptionist list`
// reach these functions through `ctx.services`; the F6 wizard wraps the same functions.
//
// Create order of a receptionist: build it in a work directory `.tmp-<slug>-<random>` next to its
// final directory, migrate it there, rename the directory to the slug, and only then write the
// registry row with its `system_audit` row in one transaction. Until that row exists nothing lists
// or opens the receptionist. The operator token is never read out, printed or logged here.
//
// Recovery (B2.11, B2.16). A process that dies before the rename leaves a work directory, which the
// next run removes; one that dies after the rename leaves a slug directory with no row, which the
// next run of that slug adopts when it provably belongs to this instance and refuses otherwise. A
// create that fails without the process dying removes the directory it made in the same run, and a
// failed registry insert removes the renamed directory again. Nothing here deletes a directory it
// did not make or verify.
//
// Setup (f6-apply-rollback). A create whose setup still has protected values to store registers the
// receptionist as `blocked` with `setup_incomplete` and leaves a `setup.pending` file naming those
// values (names only); setup then completes it or discards it, and a later run discards what a
// killed run left half made. A directory with no row that still holds `setup.pending` is never
// adopted, because its protected values were never stored: when it passes the adoption checks it is
// removed and built again, and when it does not it is refused and left as it is.

import { closeSync, constants, lstatSync, readFileSync, renameSync, rmSync, type Stats, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { DoctorFinding } from '@cardea/conversation';
import type { PublicKnowledgeReader } from '@cardea/conversation/public';
import { z } from 'zod';
import { callRecordsFromStores } from '../calls/sqlite-store.js';
import { type AccessHost, checkAccess, defaultAccessHost } from '../home/access.js';
import { mkdirPrivate, openPrivate } from '../home/guards.js';
import type { HomePath } from '../home/resolve.js';
import { createOperatorToken, extendWholeInstall, readOperatorToken } from '../home/token.js';
import { createIntakeStore, type IntakeStore } from '../intake/store.js';
import { projectionIsCurrent, rebuildProjection } from '../knowledge/projection.js';
import { publicKnowledgeFor } from '../knowledge/public-knowledge.js';
import { newOpaqueId } from '../log/audit.js';
import type {
  CreateResult,
  InitItem,
  InitResult,
  OperationServices,
  ReceptionistSummary,
} from '../operations/types.js';
import { improveStore } from '../settings/improve-store.js';
import type { TypeId } from '../settings/schema.js';
import { type SeedChoices, seedSettings } from '../settings/service.js';
import { SETUP_HELPER_SLUG } from '../setup-chat/helper.js';
import {
  createReceptionistDatabase,
  RECEPTIONIST_APPLICATION_ID,
  RECEPTIONIST_DB,
  ReceptionistStores,
} from '../store/receptionist-store.js';
import {
  containedReceptionistDir,
  containedWorkDir,
  ensureReceptionistsRoot,
  leftoverWorkDirs,
  makeReceptionistDirExclusive,
  type ReceptionistDir,
  receptionistsRootExists,
  receptionistTree,
  removeReceptionistDir,
  type Slug,
} from '../store/slug.js';
import { openStore, type Store, StoreOpenError } from '../store/sqlite.js';
import {
  INSTANCE_DB,
  openSystemStore,
  type ReceptionistRow,
  SETUP_INCOMPLETE,
  type SystemStore,
} from '../store/system-store.js';

export type { CreateResult, InitResult } from '../operations/types.js';

/** The places in the create order where a crash matters; f2-init-recovery injects faults here. */
export type FaultPoint = 'before-rename' | 'after-rename' | 'at-registry-insert';

/** A hook `createReceptionist` calls at each fault point. A test fault throws at the point it names. */
export interface FaultPoints {
  hit(point: FaultPoint): void | Promise<void>;
}

/**
 * A fault that stands for the process dying at that point: nothing after it runs, not even the
 * removal of what a failed create made. Only tests throw it.
 */
export class ProcessKilled extends Error {
  override name = 'ProcessKilled';
}

export interface ReceptionistInput {
  slug: Slug;
  brand: string;
  blurb: string;
  /** The receptionist's type, which names the settings it starts with; the default type when left out. */
  type?: TypeId;
  /** What the setup wizard chose on top of the type's settings; stored with them in one transaction. */
  choices?: SeedChoices;
  /**
   * Set when setup stores protected values after this create: the `<adapter id>/<NAME>` of each one
   * that has no value yet. The receptionist is then registered as not finished (`setup_incomplete`).
   */
  pendingSecrets?: readonly string[];
}

const RECEPTIONIST_SECRETS = 'secrets.env';
const RECEPTIONIST_ADAPTERS = 'adapters';
/** Names the protected values an unfinished setup creates, one `<adapter id>/<NAME>` per line. Never a value. */
const SETUP_PENDING = 'setup.pending';
const PENDING_ENTRY = /^[a-z]+\.[a-z0-9-]+\/[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;

// Setup asks for what it needs; a script adds --yes and the answers as flags.
const INIT_COMMAND = '`cardea init`';

function lstatOrUndefined(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Why `home` cannot be an instance home, or undefined when it is a real directory or does not exist yet. */
export function homeProblem(home: HomePath): string | undefined {
  const stat = lstatOrUndefined(home);
  if (stat === undefined || (stat.isDirectory() && !stat.isSymbolicLink())) return undefined;
  return `${home} is not a directory. Move it aside or choose another home with --home or CARDEA_HOME.`;
}

/** True when `home` holds a registry, which `cardea init` creates. */
export function isInitialised(home: HomePath): boolean {
  return lstatOrUndefined(home)?.isDirectory() === true && lstatOrUndefined(join(home, INSTANCE_DB)) !== undefined;
}

/** What to tell an operator whose home holds no instance yet; it names `cardea init`. */
export function notInitialised(home: HomePath): string {
  return `${home} is not a Cardea instance home yet. Run ${INIT_COMMAND} first.`;
}

/** True when the install secrets.env already holds an operator token. The value is not kept. */
function hasOperatorToken(home: HomePath): boolean {
  try {
    readOperatorToken(home);
    return true;
  } catch {
    return false;
  }
}

/** A failure the operator can fix, as a reason; anything else is rethrown. */
function reasonOf(error: unknown): string {
  if (error instanceof StoreOpenError) return error.reason;
  throw error;
}

/** Work directories being built by this process right now; the leftover clean-up leaves them alone. */
const building = new Set<string>();

/**
 * Removes the work directories a crashed create left behind and audits each removal. Does nothing in
 * a home with no receptionists directory.
 */
async function removeLeftovers(
  registry: SystemStore,
  home: HomePath,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const left = leftoverWorkDirs(home);
  if (!left.ok) return left;
  for (const dir of left.dirs) {
    if (building.has(dir)) continue;
    const gone = removeReceptionistDir(dir);
    if (!gone.ok) return gone;
    if (gone.removed) await registry.recordUnfinishedRemoved();
  }
  return { ok: true };
}

/** Seams for the adoption checks; tests inject them, callers leave them out. */
export interface AdoptionSeams {
  /** Replaces `lstatSync`, so a test can report an owner it cannot create without privileges. */
  lstat?: (path: string) => Stats;
  /** Replaces the machine's platform and Windows commands, so the Windows checks run in tests on Linux. */
  access?: AccessHost;
}

/** What the registry row of an adopted directory will hold; every value comes from the directory's own file. */
export interface AdoptionCandidate {
  id: string;
  brand: string;
  blurb: string;
}

const PRIVATE_DIR = 0o700;
const PRIVATE_FILE = 0o600;
const octal = (mode: number): string => `0${mode.toString(8)}`;

/**
 * Walks the whole tree under `dir` with `lstat` and returns the first reason it cannot be adopted:
 * a symlink or special file anywhere, an owner other than the current user, a directory that is not
 * 0700, a file that is not 0600, or a missing part of the layout. Otherwise returns the device and
 * inode of the directory and of its database, to detect a swap between the check and the use.
 */
function inspectTree(
  dir: ReceptionistDir,
  seams: AdoptionSeams,
): { ok: true; identity: string } | { ok: false; why: string } {
  const access = seams.access ?? defaultAccessHost();
  // Windows has no modes or uid; who may open each entry, and its owner, come from its access list (PANT-3727).
  if (access.platform === 'win32') return inspectTreeByAccess(dir, seams, access);
  // An owner that cannot be checked (no `process.getuid`) refuses; it never counts as the current user.
  const uid = process.getuid?.();
  if (uid === undefined)
    return { ok: false, why: 'its owner could not be checked (this system does not report the current user id)' };
  const seen = new Map<string, Stats>();
  for (const { path, stat } of receptionistTree(dir, seams.lstat)) {
    if (stat.isSymbolicLink()) return { ok: false, why: `${path} is a symlink` };
    if (!stat.isDirectory() && !stat.isFile()) return { ok: false, why: `${path} is neither a file nor a directory` };
    if (stat.uid !== uid) {
      return { ok: false, why: `${path} is owned by uid ${stat.uid}, not by the current user (uid ${uid})` };
    }
    const expected = stat.isDirectory() ? PRIVATE_DIR : PRIVATE_FILE;
    if ((stat.mode & 0o7777) !== expected) {
      return { ok: false, why: `${path} has mode ${octal(stat.mode & 0o7777)}, not ${octal(expected)}` };
    }
    seen.set(path, stat);
  }
  return layoutIdentity(dir, seen);
}

/**
 * `inspectTree` on Windows: the same link, layout and swap checks, but each entry must be owned by the current
 * user and open to no one but that user, SYSTEM and Administrators, by its access list instead of its mode. A list
 * that cannot be read throws, and the caller refuses the directory.
 */
function inspectTreeByAccess(
  dir: ReceptionistDir,
  seams: AdoptionSeams,
  access: AccessHost,
): { ok: true; identity: string } | { ok: false; why: string } {
  const seen = new Map<string, Stats>();
  for (const { path, stat } of receptionistTree(dir, seams.lstat)) {
    if (stat.isSymbolicLink()) return { ok: false, why: `${path} is a symlink` };
    if (!stat.isDirectory() && !stat.isFile()) return { ok: false, why: `${path} is neither a file nor a directory` };
    seen.set(path, stat);
  }
  const paths = [...seen.keys()];
  const verdicts = checkAccess(paths, access, { requireOwner: true });
  for (const [i, verdict] of verdicts.entries()) {
    if (!verdict.ok) return { ok: false, why: `${paths[i]} is not private: ${verdict.why}` };
  }
  return layoutIdentity(dir, seen);
}

function layoutIdentity(
  dir: ReceptionistDir,
  seen: Map<string, Stats>,
): { ok: true; identity: string } | { ok: false; why: string } {
  const db = seen.get(join(dir, RECEPTIONIST_DB));
  if (db?.isFile() !== true) return { ok: false, why: `it has no ${RECEPTIONIST_DB}` };
  if (seen.get(join(dir, RECEPTIONIST_SECRETS))?.isFile() !== true) {
    return { ok: false, why: `it has no ${RECEPTIONIST_SECRETS}` };
  }
  if (seen.get(join(dir, RECEPTIONIST_ADAPTERS))?.isDirectory() !== true) {
    return { ok: false, why: `it has no ${RECEPTIONIST_ADAPTERS} directory` };
  }
  const root = seen.get(dir) as Stats;
  return { ok: true, identity: `${root.dev}:${root.ino} ${db.dev}:${db.ino}` };
}

/**
 * Decides whether a slug directory with no registry row is this instance's own unfinished create.
 * It is, only when every check holds: no symlink anywhere in the tree, owner and modes as Cardea
 * makes them, the receptionist `application_id`, a `meta` receptionist id that is an opaque id no
 * registered receptionist uses, and the `meta` `instance_id` of this instance. On success `then`
 * runs with the candidate row and the open file, after the tree was checked a second time.
 */
async function withAdoptable<T>(
  registry: SystemStore,
  dir: ReceptionistDir,
  seams: AdoptionSeams,
  then: (candidate: AdoptionCandidate, store: Store) => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; why: string }> {
  let before: ReturnType<typeof inspectTree>;
  try {
    before = inspectTree(dir, seams);
  } catch (error) {
    return { ok: false, why: `it cannot be checked (${(error as Error).message})` };
  }
  if (!before.ok) return before;

  const path = join(dir, RECEPTIONIST_DB);
  let store: Store;
  try {
    store = await openStore(path, { applicationId: RECEPTIONIST_APPLICATION_ID });
  } catch (error) {
    return { ok: false, why: error instanceof StoreOpenError ? error.reason : `${path} is not a Cardea database` };
  }
  try {
    let meta: Map<string, string>;
    let profile: { brand: string; blurb: string } | undefined;
    try {
      const rows = await store.all<{ key: string; value: string }>('select key, value from meta');
      meta = new Map(rows.map((row) => [row.key, row.value]));
      profile = await store.get<{ brand: string; blurb: string }>('select brand, blurb from profile');
    } catch {
      return { ok: false, why: `${path} is not a complete Cardea receptionist database` };
    }
    const id = meta.get('receptionist_id');
    if (id === undefined || !z.uuid().safeParse(id).success || profile === undefined) {
      return { ok: false, why: `${path} is not a complete Cardea receptionist database` };
    }
    if (meta.get('instance_id') !== registry.instanceId) {
      return { ok: false, why: `${path} belongs to another Cardea instance` };
    }
    const owner = (await registry.listReceptionists()).find((row) => row.id === id);
    if (owner !== undefined) {
      return { ok: false, why: `${path} is a copy of the receptionist ${owner.slug}` };
    }
    // Between the first walk and this point the directory could have been swapped; check it again
    // with the file open, and require the same directory and the same database file.
    let after: ReturnType<typeof inspectTree>;
    try {
      after = inspectTree(dir, seams);
    } catch (error) {
      return { ok: false, why: `it cannot be checked (${(error as Error).message})` };
    }
    if (!after.ok) return after;
    if (after.identity !== before.identity) return { ok: false, why: 'it changed while it was checked' };
    return { ok: true, value: await then({ id, brand: profile.brand, blurb: profile.blurb }, store) };
  } finally {
    await store.close();
  }
}

/** The adoption checks alone, with nothing written: the candidate row, or why the directory is refused. */
export async function inspectOrphan(
  registry: SystemStore,
  dir: ReceptionistDir,
  seams: AdoptionSeams = {},
): Promise<{ ok: true; candidate: AdoptionCandidate } | { ok: false; why: string }> {
  const result = await withAdoptable(registry, dir, seams, async (candidate) => candidate);
  return result.ok ? { ok: true, candidate: result.value } : result;
}

const notAdopted = (dir: ReceptionistDir, why: string): string =>
  `${dir} already exists but is not in the registry, and Cardea will not adopt it: ${why}. ` +
  'Move it aside or choose another slug.';

/**
 * Settles a slug directory that has no registry row, or refuses it naming the path and the fix.
 *
 * A complete one is adopted: the registry row and the `system_audit` row are written in one
 * transaction, with the id, brand and blurb the directory was built with. One that still holds
 * `setup.pending` was left by a setup that died before its registry row, so none of its protected
 * values was stored: it is never registered. It is renamed to a work name, removed and audited, and
 * the result is `removed`, so the caller builds the receptionist again. Both happen only after
 * every adoption check passed; a refused directory is left exactly as it is.
 */
async function settleOrphan(
  registry: SystemStore,
  home: HomePath,
  dir: ReceptionistDir,
  slug: Slug,
): Promise<CreateResult | 'removed'> {
  const result = await withAdoptable(registry, dir, {}, async (candidate, store) => {
    if (lstatOrUndefined(join(dir, SETUP_PENDING)) === undefined) {
      await registry.adoptReceptionist(store, { ...candidate, slug, actor: 'operator' });
      return 'adopted' as const;
    }
    // Renamed while the checked file is still open, so what is removed is what was checked. A
    // process that dies after this leaves a work directory, which the next run removes.
    const work = containedWorkDir(home, slug);
    if (!work.ok) return work;
    building.add(work.dir);
    try {
      renameSync(dir, work.dir);
    } catch (error) {
      building.delete(work.dir);
      throw error;
    }
    return { aside: work.dir };
  });
  if (!result.ok) return { ok: false, reason: notAdopted(dir, result.why) };
  const settled = result.value;
  if (settled === 'adopted') return { ok: true, slug, recovered: true };
  if (!('aside' in settled)) return settled;
  try {
    const gone = removeReceptionistDir(settled.aside);
    if (!gone.ok) return gone;
    if (gone.removed) await registry.recordUnfinishedRemoved();
    return 'removed';
  } finally {
    building.delete(settled.aside);
  }
}

/**
 * Undoes a create that failed: removes the directory it made (the work directory, or the renamed
 * one), unless the registry row was written after all. If the registry cannot say, the directory
 * stays; the next run removes or adopts it. The removal is audited unless the caller is `quiet`.
 */
async function rollBack(registry: SystemStore, dir: ReceptionistDir, slug: Slug, quiet: boolean): Promise<void> {
  try {
    if ((await registry.getReceptionist(slug)) !== undefined) return;
  } catch {
    return;
  }
  if (removeReceptionistDir(dir).ok && !quiet) {
    // Best effort: the registry may have just refused a write, and the failure itself is what is reported.
    await registry.recordUnfinishedRemoved().catch(() => undefined);
  }
}

/** How the create path treats its own failures; setup (wizard/apply.ts) sets these. */
export interface CreateOptions {
  /**
   * Set by a caller that takes back everything of a failed run itself and promises that the
   * registry is then as it found it: a create that fails still removes the directory it made, but
   * writes no `system_audit` row about it. Leftovers of an earlier, dead run are audited regardless.
   */
  quietRollback?: boolean;
}

/**
 * Builds one receptionist in the create order and registers it. The registry must already be open;
 * `initInstance` and `createReceptionist` both end here.
 *
 * A failure at any point removes what this call made (`rollBack`). A `ProcessKilled` fault stands
 * for the process dying: nothing is removed, as nothing would be, and the next run recovers.
 */
async function createIn(
  registry: SystemStore,
  home: HomePath,
  input: ReceptionistInput,
  faults?: FaultPoints,
  opts: CreateOptions = {},
): Promise<CreateResult> {
  if ((await registry.getReceptionist(input.slug)) !== undefined) {
    return { ok: false, reason: alreadyExists(input.slug) };
  }
  const root = ensureReceptionistsRoot(home);
  if (!root.ok) return root;
  const target = containedReceptionistDir(home, input.slug);
  if (!target.ok) return target;
  // A directory with no registry row: adopted when it is this instance's own complete receptionist,
  // removed and built again when it is this instance's own unfinished setup, refused otherwise.
  if (lstatOrUndefined(target.dir) !== undefined) {
    const settled = await settleOrphan(registry, home, target.dir, input.slug);
    if (settled !== 'removed') return settled;
  }

  // Build: an exclusive work directory, the migrated database, then the rest of the layout.
  const work = containedWorkDir(home, input.slug);
  if (!work.ok) return work;
  const id = newOpaqueId();
  // The directory this call made, under its current name: removed again when anything below fails.
  let own: ReceptionistDir | undefined;
  building.add(work.dir);
  try {
    const made = makeReceptionistDirExclusive(work.dir);
    if (!made.ok) return made;
    own = work.dir;
    const built = await createReceptionistDatabase(work.dir, {
      receptionistId: id,
      instanceId: registry.instanceId,
      brand: input.brand,
      blurb: input.blurb,
    });
    // The settings of its type with setup's choices on top, and one audit row per seeded group
    // and per choice (B5.1, B5.16), in one transaction.
    try {
      await seedSettings(built, {
        receptionistId: id,
        isNew: true,
        ...(input.type ? { type: input.type } : {}),
        ...(input.choices ? { choices: input.choices } : {}),
      });
    } finally {
      // Closed before the rename, so the journal files are folded into the database and gone.
      await built.close();
    }
    mkdirPrivate(join(work.dir, RECEPTIONIST_ADAPTERS));
    closeSync(
      openPrivate(join(work.dir, RECEPTIONIST_SECRETS), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL),
    );
    if (input.pendingSecrets !== undefined) {
      const fd = openPrivate(join(work.dir, SETUP_PENDING), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
      try {
        writeSync(fd, input.pendingSecrets.map((entry) => `${entry}\n`).join(''));
      } finally {
        closeSync(fd);
      }
    }

    // A process that dies here leaves the work directory; the next run removes it.
    await faults?.hit('before-rename');
    renameSync(work.dir, target.dir);
    own = target.dir;
    // One that dies here leaves a directory with no row; the next run of this slug adopts it, or
    // removes it when it still holds `setup.pending`.
    await faults?.hit('after-rename');

    // The registry row is the commit point: the `audit_log` row in the receptionist's own file, then
    // the registry row and the `system_audit` row in one registry transaction. If that fails, the
    // renamed directory is removed again.
    const store = await openStore(join(target.dir, RECEPTIONIST_DB), { applicationId: RECEPTIONIST_APPLICATION_ID });
    try {
      await faults?.hit('at-registry-insert');
      await registry.registerReceptionist(store, {
        id,
        slug: input.slug,
        brand: input.brand,
        blurb: input.blurb,
        actor: 'operator',
        ...(input.pendingSecrets !== undefined ? { pending: true } : {}),
      });
    } finally {
      await store.close();
    }
  } catch (error) {
    if (own !== undefined && !(error instanceof ProcessKilled)) {
      await rollBack(registry, own, input.slug, opts.quietRollback === true);
    }
    throw error;
  } finally {
    building.delete(work.dir);
  }
  return { ok: true, slug: input.slug, recovered: false };
}

const isUnfinished = (row: ReceptionistRow): boolean => row.state === 'blocked' && row.lastError === SETUP_INCOMPLETE;

/** A receptionist whose setup did not finish, with the protected values that setup was creating. */
export interface UnfinishedSetup {
  slug: Slug;
  /** `<adapter id>/<NAME>` of each value the setup had no earlier value for. Names, never values. */
  secrets: string[];
}

function pendingSecrets(home: HomePath, slug: Slug): string[] {
  const dir = containedReceptionistDir(home, slug, { mustExist: true });
  if (!dir.ok) return [];
  try {
    return readFileSync(join(dir.dir, SETUP_PENDING), 'utf8')
      .split('\n')
      .filter((entry) => PENDING_ENTRY.test(entry));
  } catch {
    return [];
  }
}

/** The receptionists a setup left unfinished; empty for a home that was never initialised. */
export async function unfinishedSetups(home: HomePath): Promise<UnfinishedSetup[]> {
  if (!isInitialised(home)) return [];
  const registry = await openSystemStore(home);
  try {
    return (await registry.listReceptionists())
      .filter(isUnfinished)
      .map((row) => ({ slug: row.slug, secrets: pendingSecrets(home, row.slug) }));
  } finally {
    await registry.close();
  }
}

/**
 * Marks unfinished setups as finished: every receptionist named becomes `ready`, then each `setup.pending`
 * goes. When one cannot be marked, those already marked are put back as unfinished before it throws, so a run
 * that made several can still take all of them back (PANT-3395).
 */
export async function finishSetup(home: HomePath, ...slugs: readonly Slug[]): Promise<void> {
  const registry = await openSystemStore(home);
  const done: ReceptionistRow[] = [];
  try {
    for (const slug of slugs) {
      const row = await registry.getReceptionist(slug);
      if (row === undefined || !isUnfinished(row)) continue;
      await registry.setReceptionistState(row.id, 'ready', null);
      done.push(row);
    }
  } catch (error) {
    for (const row of done) await registry.setReceptionistState(row.id, 'blocked', SETUP_INCOMPLETE);
    await registry.close();
    throw error;
  }
  await registry.close();
  for (const { slug } of done) {
    const dir = containedReceptionistDir(home, slug, { mustExist: true });
    if (dir.ok) rmSync(join(dir.dir, SETUP_PENDING), { force: true });
  }
}

/**
 * Removes a receptionist whose setup is rolled back: its directory, its registry row and the
 * `system_audit` rows of its id. Only a receptionist that never finished setup is removed; any other
 * is left exactly as it is. The directory is first renamed to a work name, so a crash half way
 * never leaves a directory under the slug without its registry row; a work directory it leaves is
 * removed by the next run like any other leftover.
 */
export async function discardUnfinished(home: HomePath, slug: Slug): Promise<void> {
  const registry = await openSystemStore(home);
  try {
    const row = await registry.getReceptionist(slug);
    if (row === undefined || !isUnfinished(row)) return;
    const dir = containedReceptionistDir(home, slug, { mustExist: true });
    const aside = containedWorkDir(home, slug);
    let moved: ReceptionistDir | undefined;
    try {
      if (dir.ok && aside.ok) {
        // Not a leftover while this run holds it: the clean-up of leftovers leaves it alone.
        building.add(aside.dir);
        renameSync(dir.dir, aside.dir);
        moved = aside.dir;
      }
      await registry.removeReceptionist(row.id);
      // The contained removal: links inside are unlinked, never followed.
      if (moved !== undefined) removeReceptionistDir(moved);
    } finally {
      if (aside.ok) building.delete(aside.dir);
    }
  } finally {
    await registry.close();
  }
}

/**
 * Whether `init` would create the first receptionist `slug` in `home`: `create` when it would,
 * `exists` when that receptionist is already there, or the reason it is refused. Reads only. A
 * receptionist whose setup never finished counts as absent: the next setup removes it. A directory
 * in the way that Cardea will not adopt is refused here, before setup asks or creates anything.
 */
export async function initOutlook(
  home: HomePath,
  slug: Slug,
): Promise<{ ok: true; receptionist: 'create' | 'exists' } | { ok: false; reason: string }> {
  const problem = homeProblem(home);
  if (problem !== undefined) return { ok: false, reason: problem };
  if (!isInitialised(home)) return { ok: true, receptionist: 'create' };
  try {
    const registry = await openSystemStore(home);
    try {
      const rows = await registry.listReceptionists();
      const finished = rows.filter((row) => !isUnfinished(row));
      if (finished.some((row) => row.slug === slug)) return { ok: true, receptionist: 'exists' };
      if (finished.length > 0) return { ok: false, reason: anotherFirst(finished, slug) };
      // An unfinished one of this slug is registered: setup removes it, and its directory is no orphan.
      if (finished.length === rows.length || !rows.some((row) => row.slug === slug)) {
        const orphan = await orphanProblem(registry, home, slug);
        if (orphan !== undefined) return { ok: false, reason: orphan };
      }
      return { ok: true, receptionist: 'create' };
    } finally {
      await registry.close();
    }
  } catch (error) {
    return { ok: false, reason: reasonOf(error) };
  }
}

/**
 * Why the directory of `slug`, which has no registry row, is in the way of creating it: the reason
 * it is not adopted, or undefined when there is no directory or it passes every adoption check.
 * Reads only.
 */
async function orphanProblem(registry: SystemStore, home: HomePath, slug: Slug): Promise<string | undefined> {
  // A missing receptionists directory is made by the create path, and then nothing is in the way.
  if (!receptionistsRootExists(home)) return undefined;
  const target = containedReceptionistDir(home, slug);
  if (!target.ok) return target.reason;
  if (lstatOrUndefined(target.dir) === undefined) return undefined;
  const orphan = await inspectOrphan(registry, target.dir);
  return orphan.ok ? undefined : notAdopted(target.dir, orphan.why);
}

/**
 * Removes the work directories a crashed run left in `home`, as `init` and `receptionist add` do
 * before they build anything; setup calls it before it asks or creates. Returns the reason one
 * cannot be removed, or undefined. A home that was never initialised has none.
 */
export async function recoverLeftovers(home: HomePath): Promise<string | undefined> {
  if (!isInitialised(home)) return undefined;
  try {
    const registry = await openSystemStore(home);
    try {
      const cleaned = await removeLeftovers(registry, home);
      return cleaned.ok ? undefined : cleaned.reason;
    } finally {
      await registry.close();
    }
  } catch (error) {
    return reasonOf(error);
  }
}

/** Why `receptionist add` cannot create `slug` in `home`, or undefined when it can. Reads only. */
export async function addProblem(home: HomePath, slug: Slug): Promise<string | undefined> {
  if (!isInitialised(home)) return notInitialised(home);
  try {
    const registry = await openSystemStore(home);
    try {
      const row = await registry.getReceptionist(slug);
      if (row !== undefined) return isUnfinished(row) ? undefined : alreadyExists(slug);
      return await orphanProblem(registry, home, slug);
    } finally {
      await registry.close();
    }
  } catch (error) {
    return reasonOf(error);
  }
}

const alreadyExists = (slug: Slug): string =>
  `The receptionist ${slug} already exists. Choose another slug; \`cardea receptionist list\` shows the ones in use.`;

const anotherFirst = (rows: readonly ReceptionistRow[], slug: Slug): string =>
  `This instance already has a receptionist (${rows.map((row) => row.slug).join(', ')}). ` +
  `Add another with \`cardea receptionist add ${slug}\`.`;

/**
 * Creates the home directory, the registry and the operator token where missing, notes each, and
 * returns the open registry for the caller to close.
 */
async function openPrepared(home: HomePath, note: (item: InitItem, wasThere: boolean) => void): Promise<SystemStore> {
  const homeExisted = lstatOrUndefined(home) !== undefined;
  if (!homeExisted) mkdirPrivate(home);
  note('home', homeExisted);

  const registryExisted = lstatOrUndefined(join(home, INSTANCE_DB)) !== undefined;
  const registry = await openSystemStore(home);
  try {
    note('registry', registryExisted);
    const tokenExisted = hasOperatorToken(home);
    if (!tokenExisted) createOperatorToken(home);
    note('operator token', tokenExisted);
  } catch (error) {
    await registry.close();
    throw error;
  }
  return registry;
}

export type PrepareResult =
  { ok: true; created: readonly InitItem[]; existed: readonly InitItem[] } | { ok: false; reason: string };

/**
 * Creates the home directory, the registry and the operator token where missing, and no receptionist:
 * what `cardea setup browser` needs so the browser wizard can create the first one (PANT-3320).
 * Anything that already exists is left exactly as it is, so a second run changes nothing, and work
 * a crashed setup left behind is cleared as `init` clears it.
 */
export async function prepareInstance(home: HomePath): Promise<PrepareResult> {
  const problem = homeProblem(home);
  if (problem !== undefined) return { ok: false, reason: problem };
  const created: InitItem[] = [];
  const existed: InitItem[] = [];
  try {
    const registry = await openPrepared(home, (item, wasThere) => (wasThere ? existed : created).push(item));
    try {
      const cleaned = await removeLeftovers(registry, home);
      if (!cleaned.ok) return cleaned;
    } finally {
      await registry.close();
    }
  } catch (error) {
    return { ok: false, reason: reasonOf(error) };
  }
  return { ok: true, created, existed };
}

/**
 * Creates whatever the instance is missing, in this order: the home directory, the registry, the
 * operator token, the first receptionist. Anything that already exists is left exactly as it is and
 * reported in `existed`, so a second run changes nothing. A re-run after a crash removes leftover
 * work directories and reports an adopted receptionist in `recovered`. `faults` is the seam for
 * crash tests; callers leave it out.
 */
export async function initInstance(
  home: HomePath,
  input: ReceptionistInput,
  faults?: FaultPoints,
  opts: CreateOptions = {},
): Promise<InitResult> {
  const problem = homeProblem(home);
  if (problem !== undefined) return { ok: false, reason: problem };
  const created: InitItem[] = [];
  const existed: InitItem[] = [];
  const recovered: InitItem[] = [];
  const note = (item: InitItem, wasThere: boolean) => (wasThere ? existed : created).push(item);

  try {
    const registry = await openPrepared(home, note);
    try {
      const cleaned = await removeLeftovers(registry, home);
      if (!cleaned.ok) return cleaned;

      const receptionists = await registry.listReceptionists();
      if (receptionists.some((row) => row.slug === input.slug)) {
        note('receptionist', true);
      } else if (receptionists.length > 0) {
        return { ok: false, reason: anotherFirst(receptionists, input.slug) };
      } else {
        const result = await createIn(registry, home, input, faults, opts);
        if (!result.ok) return result;
        if (result.recovered) recovered.push('receptionist');
        else note('receptionist', false);
      }
    } finally {
      await registry.close();
    }
  } catch (error) {
    return { ok: false, reason: reasonOf(error) };
  }
  return { ok: true, home, slug: input.slug, created, existed, ...(recovered.length > 0 ? { recovered } : {}) };
}

/** Adds a receptionist to an initialised home. `faults` is the seam for crash tests; callers leave it out. */
export async function createReceptionist(
  home: HomePath,
  input: ReceptionistInput,
  faults?: FaultPoints,
  opts: CreateOptions = {},
): Promise<CreateResult> {
  if (!isInitialised(home)) return { ok: false, reason: notInitialised(home) };
  try {
    const registry = await openSystemStore(home);
    try {
      const cleaned = await removeLeftovers(registry, home);
      if (!cleaned.ok) return cleaned;
      const before = (await registry.listReceptionists()).map(({ slug }) => slug);
      const result = await createIn(registry, home, input, faults, opts);
      // A browser that reached every receptionist goes on reaching every one (PANT-3650).
      if (result.ok) extendWholeInstall(home, before, input.slug, SETUP_HELPER_SLUG);
      return result;
    } finally {
      await registry.close();
    }
  } catch (error) {
    return { ok: false, reason: reasonOf(error) };
  }
}

/** The receptionists in the registry, oldest first. Throws, naming the fix, on a home that was never initialised. */
export async function listReceptionists(home: HomePath): Promise<ReceptionistSummary[]> {
  if (!isInitialised(home)) throw new Error(notInitialised(home));
  const registry = await openSystemStore(home);
  try {
    return (await registry.listReceptionists()).map(({ slug, brand, state }) => ({ slug, brand, state }));
  } finally {
    await registry.close();
  }
}

/**
 * One receptionist's messages and call records (s1-call-records-ops), and its public knowledge. The
 * registry and the receptionist handles of a home stay open until `close`, one set per home, and only
 * the named receptionist's own file is opened (D10).
 */
export function createCallRecordsService(): Pick<OperationServices, 'callRecords' | 'improveHistory'> & {
  intakes(home: HomePath, slug: Slug): Promise<IntakeStore>;
  publicKnowledge(home: HomePath, slug: Slug): Promise<PublicKnowledgeReader>;
  /** Says which receptionist's public knowledge is not what its entries give; with `fix`, rebuilds each. */
  publicKnowledgeFindings(home: HomePath, opts?: { fix?: boolean }): Promise<DoctorFinding[]>;
  /** Closes the home's handles; the next call opens them again. */
  close(home: HomePath): Promise<void>;
} {
  type Opened = { registry: SystemStore; stores: ReceptionistStores };
  const homes = new Map<HomePath, Promise<Opened>>();
  const storesOf = async (home: HomePath): Promise<ReceptionistStores> => {
    if (!isInitialised(home)) throw new Error(notInitialised(home));
    let opened = homes.get(home);
    if (opened === undefined) {
      opened = openSystemStore(home).then((registry) => ({ registry, stores: new ReceptionistStores(home, registry) }));
      homes.set(home, opened);
      opened.catch(() => homes.delete(home));
    }
    return (await opened).stores;
  };
  return {
    callRecords: async (home, slug) => callRecordsFromStores(await storesOf(home))(slug),
    intakes: async (home, slug) => createIntakeStore(await (await storesOf(home)).get(slug)),
    publicKnowledge: async (home, slug) => publicKnowledgeFor(await (await storesOf(home)).get(slug)),
    improveHistory: async (home, slug, by, callId) => improveStore(await (await storesOf(home)).get(slug), by, callId),
    async publicKnowledgeFindings(home, { fix = false } = {}) {
      const stores = await storesOf(home);
      const findings: DoctorFinding[] = [];
      for (const { slug, state } of await listReceptionists(home)) {
        // One that is blocked or being removed is reported by the checks that say why.
        if (state !== 'ready') continue;
        try {
          const store = await stores.get(slug);
          const current = await projectionIsCurrent(store);
          if (!fix) {
            if (current) continue;
            findings.push({
              level: 'warn',
              message: `${slug}: the public knowledge does not match its entries; what differs is never said to a caller.`,
              fix: 'Run cardea doctor --fix to rebuild it.',
            });
            continue;
          }
          const { before, after } = await rebuildProjection(store);
          findings.push({
            level: 'ok',
            message: current
              ? `${slug}: the public knowledge was up to date (${after} entries).`
              : `${slug}: rebuilt the public knowledge: ${after} entries, ${before} before.`,
          });
        } catch (error) {
          findings.push({
            level: fix ? 'fail' : 'warn',
            message: `${slug}: the public knowledge could not be ${fix ? 'rebuilt' : 'checked'}: ${reasonOf(error)}`,
            fix: 'Fix the cause named above and run cardea doctor again.',
          });
        }
      }
      return findings;
    },
    async close(home) {
      const opened = await homes.get(home)?.catch(() => undefined);
      homes.delete(home);
      await opened?.stores.closeAll();
      await opened?.registry.close();
    },
  };
}

const records = createCallRecordsService();

/**
 * Closes what the functions of `coreServices` hold open for a home. The service does it as it stops: the
 * last connection of a database to close folds its write-ahead log into it, and until then deleted text,
 * such as the link of a meeting that is over, can still be read in that log.
 */
export const closeCoreStores = (home: HomePath): Promise<void> => records.close(home);

/** The `doctor` findings about public knowledge, and what a caller can hear from one receptionist. */
export const { publicKnowledgeFindings, publicKnowledge } = records;

/**
 * The registry, call-record and public-knowledge functions of `ctx.services`. `initInstance` and `createReceptionist`
 * reach the operations through the setup wizard (wizard/setup.ts), which ends in the functions above.
 */
export const coreServices: Pick<
  OperationServices,
  'listReceptionists' | 'callRecords' | 'intakes' | 'publicKnowledge' | 'doctorFix' | 'improveHistory'
> = {
  listReceptionists,
  callRecords: records.callRecords,
  intakes: records.intakes,
  improveHistory: records.improveHistory,
  publicKnowledge: records.publicKnowledge,
  doctorFix: (home) => records.publicKnowledgeFindings(home, { fix: true }),
};
