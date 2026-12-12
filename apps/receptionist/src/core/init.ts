// Creates an instance and its receptionists (R0.3). `init`, `receptionist add` and `receptionist list`
// reach these functions through `ctx.services`; the F6 wizard wraps the same functions.
//
// Create order of a receptionist: build it in a work directory `.tmp-<slug>-<random>` next to its
// final directory, migrate it there, rename the directory to the slug, and only then write the
// registry row with its `system_audit` row in one transaction. Until that row exists nothing lists
// or opens the receptionist. The operator token is never read out, printed or logged here.
//
// A create that fails removes the directory it made, so nothing is left behind. A create whose setup
// still has protected values to store (f6-apply-rollback) registers the receptionist as `blocked`
// with `setup_incomplete` and leaves a `setup.pending` file naming those values (names only); setup
// then completes it or discards it, and a later run discards what a killed run left half made.
import { closeSync, constants, lstatSync, readFileSync, renameSync, rmSync, type Stats, writeSync } from 'node:fs';
import { join } from 'node:path';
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
import { type SeedChoices, seedSettings } from '../settings/service.js';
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
  makeReceptionistDirExclusive,
  type Slug,
} from '../store/slug.js';
import { openStore, StoreOpenError } from '../store/sqlite.js';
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
function homeProblem(home: HomePath): string | undefined {
  const stat = lstatOrUndefined(home);
  if (stat === undefined || (stat.isDirectory() && !stat.isSymbolicLink())) return undefined;
  return `${home} is not a directory. Move it aside or choose another home with --home or CARDEA_HOME.`;
}

function isInitialised(home: HomePath): boolean {
  return lstatOrUndefined(home)?.isDirectory() === true && lstatOrUndefined(join(home, INSTANCE_DB)) !== undefined;
}

function notInitialised(home: HomePath): string {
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
    return { ok: false, reason: alreadyExists(input.slug) };
  }
  const root = ensureReceptionistsRoot(home);
  if (!root.ok) return root;
  const target = containedReceptionistDir(home, input.slug);
  if (!target.ok) return target;
  if (lstatOrUndefined(target.dir) !== undefined) {
    // Adopting a directory with no registry row is recovery (f2-init-recovery); here it is refused.
    return {
      ok: false,
      reason: `${target.dir} already exists but is not in the registry. Move it aside or choose another slug.`,
    };
  }

  // Build: an exclusive work directory, the migrated database, then the rest of the layout.
  const work = containedWorkDir(home, input.slug);
  if (!work.ok) return work;
  const made = makeReceptionistDirExclusive(work.dir);
  if (!made.ok) return made;
  // The directory this call made, under its current name: removed again when anything below fails.
  let own: string = work.dir;
  try {
    const id = newOpaqueId();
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

    await faults?.hit('before-rename');
    renameSync(work.dir, target.dir);
    own = target.dir;
    await faults?.hit('after-rename');

    // The registry row is the commit point: the `audit_log` row in the receptionist's own file, then
    // the registry row and the `system_audit` row in one registry transaction.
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
    if (!(error instanceof ProcessKilled)) rmSync(own, { recursive: true, force: true });
    throw error;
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

/** Marks an unfinished setup as finished: the receptionist becomes `ready`, then its `setup.pending` goes. */
export async function finishSetup(home: HomePath, slug: Slug): Promise<void> {
  const registry = await openSystemStore(home);
  try {
    const row = await registry.getReceptionist(slug);
    if (row === undefined || !isUnfinished(row)) return;
    await registry.setReceptionistState(row.id, 'ready', null);
    const dir = containedReceptionistDir(home, slug, { mustExist: true });
    if (dir.ok) rmSync(join(dir.dir, SETUP_PENDING), { force: true });
  } finally {
    await registry.close();
  }
}

/**
 * Removes a receptionist whose setup is rolled back: its directory, its registry row and the
 * `system_audit` rows of its id. Only a receptionist that never finished setup is removed; any other
 * is left exactly as it is. The directory is first renamed to a work name, so a crash half way
 * never leaves a directory under the slug without its registry row.
 */
export async function discardUnfinished(home: HomePath, slug: Slug): Promise<void> {
  const registry = await openSystemStore(home);
  try {
    const row = await registry.getReceptionist(slug);
    if (row === undefined || !isUnfinished(row)) return;
    const dir = containedReceptionistDir(home, slug, { mustExist: true });
    const aside = containedWorkDir(home, slug);
    let moved: string | undefined;
    if (dir.ok && aside.ok) {
      renameSync(dir.dir, aside.dir);
      moved = aside.dir;
    }
    await registry.removeReceptionist(row.id);
    if (moved !== undefined) rmSync(moved, { recursive: true, force: true });
  } finally {
    await registry.close();
  }
}

/**
 * Whether `init` would create the first receptionist `slug` in `home`: `create` when it would,
 * `exists` when that receptionist is already there, or the reason it is refused. Reads only. A
 * receptionist whose setup never finished counts as absent: the next setup removes it.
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
      const finished = (await registry.listReceptionists()).filter((row) => !isUnfinished(row));
      if (finished.some((row) => row.slug === slug)) return { ok: true, receptionist: 'exists' };
      if (finished.length > 0) return { ok: false, reason: anotherFirst(finished, slug) };
      return { ok: true, receptionist: 'create' };
    } finally {
      await registry.close();
    }
  } catch (error) {
    return { ok: false, reason: reasonOf(error) };
  }
}

/** Why `receptionist add` cannot create `slug` in `home`, or undefined when it can. Reads only. */
export async function addProblem(home: HomePath, slug: Slug): Promise<string | undefined> {
  if (!isInitialised(home)) return notInitialised(home);
  try {
    const registry = await openSystemStore(home);
    try {
      const row = await registry.getReceptionist(slug);
      return row !== undefined && !isUnfinished(row) ? alreadyExists(slug) : undefined;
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
 * Creates whatever the instance is missing, in this order: the home directory, the registry, the
 * operator token, the first receptionist. Anything that already exists is left exactly as it is and
 * reported in `existed`, so a second run changes nothing.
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

      const receptionists = await registry.listReceptionists();
      if (receptionists.some((row) => row.slug === input.slug)) {
        note('receptionist', true);
      } else if (receptionists.length > 0) {
        return { ok: false, reason: anotherFirst(receptionists, input.slug) };
      } else {
        const result = await createIn(registry, home, input, faults);
        if (!result.ok) return result;
        note('receptionist', false);
      }
    } finally {
      await registry.close();
    }
  } catch (error) {
    return { ok: false, reason: reasonOf(error) };
  }
  return { ok: true, home, slug: input.slug, created, existed };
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

/**
 * The registry and call-record functions of `ctx.services`. `initInstance` and `createReceptionist`
 * reach the operations through the setup wizard (wizard/setup.ts), which ends in the functions above.
 */
export const coreServices: Pick<OperationServices, 'listReceptionists' | 'callRecords'> = {
  listReceptionists,
  ...createCallRecordsService(),
};
