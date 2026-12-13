// Creates an instance and its receptionists (R0.3). `init`, `receptionist add` and `receptionist list`
// reach these functions through `ctx.services`; the F6 wizard wraps the same functions.
//
// Create order of a receptionist: build it in a work directory `.tmp-<slug>-<random>` next to its
// final directory, migrate it there, rename the directory to the slug, and only then write the
// registry row with its `system_audit` row in one transaction. Until that row exists nothing lists
// or opens the receptionist. The operator token is never read out, printed or logged here.
//
// Recovery (B2.11, B2.16): a crash before the rename leaves a work directory, which the next run
// removes; a crash after the rename leaves a slug directory with no row, which the next run of that
// slug adopts when it provably belongs to this instance and refuses otherwise; a failed registry
// insert removes the renamed directory again. Nothing here deletes a directory it did not verify.
import { closeSync, constants, lstatSync, renameSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { callRecordsFromStores } from '../calls/sqlite-store.js';
import { mkdirPrivate, openPrivate } from '../home/guards.js';
import type { HomePath } from '../home/resolve.js';
import { createOperatorToken, readOperatorToken } from '../home/token.js';
import { newOpaqueId } from '../log/audit.js';
import type {
  CallRecordsAccess,
  CreateResult,
  InitItem,
  InitResult,
  OperationServices,
  ReceptionistSummary,
} from '../operations/types.js';
import type { TypeId } from '../settings/schema.js';
import { seedSettings } from '../settings/service.js';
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
  receptionistTree,
  removeReceptionistDir,
  type Slug,
} from '../store/slug.js';
import { openStore, type Store, StoreOpenError } from '../store/sqlite.js';
import { INSTANCE_DB, openSystemStore, type SystemStore } from '../store/system-store.js';

export type { CreateResult, InitResult } from '../operations/types.js';

/** The places in the create order where a crash matters; f2-init-recovery injects faults here. */
export type FaultPoint = 'before-rename' | 'after-rename' | 'at-registry-insert';

/** A hook `createReceptionist` calls at each fault point. A test fault throws at the point it names. */
export interface FaultPoints {
  hit(point: FaultPoint): void | Promise<void>;
}

export interface ReceptionistInput {
  slug: Slug;
  brand: string;
  blurb: string;
  /** The receptionist's type, which names the settings it starts with; the default type when left out. */
  type?: TypeId;
}

const RECEPTIONIST_SECRETS = 'secrets.env';
const RECEPTIONIST_ADAPTERS = 'adapters';

const INIT_COMMAND = '`cardea init --yes --receptionist <slug> --brand <name> --blurb <text>`';

function lstatOrUndefined(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Why `home` cannot be an instance home, or undefined when it is a real directory or does not exist yet. */
function homeProblem(home: HomePath): string | undefined {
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
  const uid = process.getuid?.();
  const seen = new Map<string, Stats>();
  for (const { path, stat } of receptionistTree(dir, seams.lstat)) {
    if (stat.isSymbolicLink()) return { ok: false, why: `${path} is a symlink` };
    if (!stat.isDirectory() && !stat.isFile()) return { ok: false, why: `${path} is neither a file nor a directory` };
    if (uid !== undefined && stat.uid !== uid) {
      return { ok: false, why: `${path} is owned by uid ${stat.uid}, not by the current user (uid ${uid})` };
    }
    const expected = stat.isDirectory() ? PRIVATE_DIR : PRIVATE_FILE;
    if ((stat.mode & 0o7777) !== expected) {
      return { ok: false, why: `${path} has mode ${octal(stat.mode & 0o7777)}, not ${octal(expected)}` };
    }
    seen.set(path, stat);
  }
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

/**
 * Adopts a slug directory that has no registry row, or refuses it naming the path and the fix. The
 * registry row and the `system_audit` row are written in one transaction, with the id, brand and
 * blurb the directory was built with. A refused directory is left exactly as it is.
 */
async function adopt(registry: SystemStore, dir: ReceptionistDir, slug: Slug): Promise<CreateResult> {
  const result = await withAdoptable(registry, dir, {}, (candidate, store) =>
    registry.adoptReceptionist(store, { ...candidate, slug, actor: 'operator' }),
  );
  if (result.ok) return { ok: true, slug, recovered: true };
  return {
    ok: false,
    reason:
      `${dir} already exists but is not in the registry, and Cardea will not adopt it: ${result.why}. ` +
      'Move it aside or choose another slug.',
  };
}

/**
 * Undoes a create whose registry insert failed: removes the renamed directory, unless the row was
 * written after all. If the registry cannot say, the directory stays; the next run adopts it.
 */
async function rollBack(registry: SystemStore, dir: ReceptionistDir, slug: Slug): Promise<void> {
  try {
    if ((await registry.getReceptionist(slug)) !== undefined) return;
  } catch {
    return;
  }
  if (removeReceptionistDir(dir).ok) {
    // Best effort: the registry has just refused a write, and the failure itself is what is reported.
    await registry.recordUnfinishedRemoved().catch(() => undefined);
  }
}

/**
 * Builds one receptionist in the create order and registers it. The registry must already be open;
 * `initInstance` and `createReceptionist` both end here.
 */
async function createIn(
  registry: SystemStore,
  home: HomePath,
  input: ReceptionistInput,
  faults?: FaultPoints,
): Promise<CreateResult> {
  if ((await registry.getReceptionist(input.slug)) !== undefined) {
    return {
      ok: false,
      reason: `The receptionist ${input.slug} already exists. Choose another slug; \`cardea receptionist list\` shows the ones in use.`,
    };
  }
  const root = ensureReceptionistsRoot(home);
  if (!root.ok) return root;
  const target = containedReceptionistDir(home, input.slug);
  if (!target.ok) return target;
  // A directory with no registry row: adopted when it is this instance's own, refused otherwise.
  if (lstatOrUndefined(target.dir) !== undefined) return adopt(registry, target.dir, input.slug);

  // Build: an exclusive work directory, the migrated database, then the rest of the layout.
  const work = containedWorkDir(home, input.slug);
  if (!work.ok) return work;
  const id = newOpaqueId();
  building.add(work.dir);
  try {
    const made = makeReceptionistDirExclusive(work.dir);
    if (!made.ok) return made;
    const built = await createReceptionistDatabase(work.dir, {
      receptionistId: id,
      instanceId: registry.instanceId,
      brand: input.brand,
      blurb: input.blurb,
    });
    // The settings of its type, with one audit row per seeded group (B5.1, B5.16).
    try {
      await seedSettings(built, { receptionistId: id, ...(input.type ? { type: input.type } : {}) });
    } finally {
      // Closed before the rename, so the journal files are folded into the database and gone.
      await built.close();
    }
    mkdirPrivate(join(work.dir, RECEPTIONIST_ADAPTERS));
    closeSync(
      openPrivate(join(work.dir, RECEPTIONIST_SECRETS), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL),
    );

    // A crash here leaves the work directory; the next run removes it.
    await faults?.hit('before-rename');
    renameSync(work.dir, target.dir);
  } finally {
    building.delete(work.dir);
  }
  // A crash here leaves a complete directory with no row; the next run of this slug adopts it.
  await faults?.hit('after-rename');

  // The registry row is the commit point: the `audit_log` row in the receptionist's own file, then
  // the registry row and the `system_audit` row in one registry transaction. If that fails, the
  // renamed directory is removed again.
  try {
    const store = await openStore(join(target.dir, RECEPTIONIST_DB), { applicationId: RECEPTIONIST_APPLICATION_ID });
    try {
      await faults?.hit('at-registry-insert');
      await registry.registerReceptionist(store, { id, ...input, actor: 'operator' });
    } finally {
      await store.close();
    }
  } catch (error) {
    await rollBack(registry, target.dir, input.slug);
    throw error;
  }
  return { ok: true, slug: input.slug, recovered: false };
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
): Promise<InitResult> {
  const problem = homeProblem(home);
  if (problem !== undefined) return { ok: false, reason: problem };
  const created: InitItem[] = [];
  const existed: InitItem[] = [];
  const recovered: InitItem[] = [];
  const note = (item: InitItem, wasThere: boolean) => (wasThere ? existed : created).push(item);

  try {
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

      const cleaned = await removeLeftovers(registry, home);
      if (!cleaned.ok) return cleaned;

      const receptionists = await registry.listReceptionists();
      if (receptionists.some((row) => row.slug === input.slug)) {
        note('receptionist', true);
      } else if (receptionists.length > 0) {
        return {
          ok: false,
          reason:
            `This instance already has a receptionist (${receptionists.map((row) => row.slug).join(', ')}). ` +
            `Add another with \`cardea receptionist add ${input.slug} --yes --brand <name> --blurb <text>\`.`,
        };
      } else {
        const result = await createIn(registry, home, input, faults);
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
): Promise<CreateResult> {
  if (!isInitialised(home)) return { ok: false, reason: notInitialised(home) };
  try {
    const registry = await openSystemStore(home);
    try {
      const cleaned = await removeLeftovers(registry, home);
      if (!cleaned.ok) return cleaned;
      return await createIn(registry, home, input, faults);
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
 * One receptionist's messages and call records (s1-call-records-ops). The registry and the
 * receptionist handles of a home stay open for the life of the process, one set per home, and only
 * the named receptionist's own file is opened (D10).
 */
export function createCallRecordsService(): Pick<OperationServices, 'callRecords'> {
  const homes = new Map<HomePath, Promise<(slug: Slug) => Promise<CallRecordsAccess>>>();
  return {
    callRecords: async (home, slug) => {
      if (!isInitialised(home)) throw new Error(notInitialised(home));
      let records = homes.get(home);
      if (records === undefined) {
        records = openSystemStore(home).then((registry) =>
          callRecordsFromStores(new ReceptionistStores(home, registry)),
        );
        homes.set(home, records);
        records.catch(() => homes.delete(home));
      }
      return (await records)(slug);
    },
  };
}

/** The instance and receptionist functions of `ctx.services`; cli/main.ts joins them with the adapter services. */
export const coreServices: Pick<
  OperationServices,
  'initInstance' | 'createReceptionist' | 'listReceptionists' | 'callRecords'
> = {
  initInstance: (home, input) => initInstance(home, input),
  createReceptionist: (home, input) => createReceptionist(home, input),
  listReceptionists,
  ...createCallRecordsService(),
};
