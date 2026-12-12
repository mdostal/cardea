// Creates an instance and its receptionists (R0.3). `init`, `receptionist add` and `receptionist list`
// reach these functions through `ctx.services`; the F6 wizard wraps the same functions.
//
// Create order of a receptionist: build it in a work directory `.tmp-<slug>-<random>` next to its
// final directory, migrate it there, rename the directory to the slug, and only then write the
// registry row with its `system_audit` row in one transaction. Until that row exists nothing lists
// or opens the receptionist. The operator token is never read out, printed or logged here.
import { closeSync, constants, lstatSync, renameSync, type Stats } from 'node:fs';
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
  makeReceptionistDirExclusive,
  type Slug,
} from '../store/slug.js';
import { openStore, StoreOpenError } from '../store/sqlite.js';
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
    return {
      ok: false,
      reason: `The receptionist ${input.slug} already exists. Choose another slug; \`cardea receptionist list\` shows the ones in use.`,
    };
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
  const id = newOpaqueId();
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

  await faults?.hit('before-rename');
  renameSync(work.dir, target.dir);
  await faults?.hit('after-rename');

  // The registry row is the commit point: the `audit_log` row in the receptionist's own file, then
  // the registry row and the `system_audit` row in one registry transaction.
  const store = await openStore(join(target.dir, RECEPTIONIST_DB), { applicationId: RECEPTIONIST_APPLICATION_ID });
  try {
    await faults?.hit('at-registry-insert');
    await registry.registerReceptionist(store, { id, ...input, actor: 'operator' });
  } finally {
    await store.close();
  }
  return { ok: true, slug: input.slug, recovered: false };
}

/**
 * Creates whatever the instance is missing, in this order: the home directory, the registry, the
 * operator token, the first receptionist. Anything that already exists is left exactly as it is and
 * reported in `existed`, so a second run changes nothing.
 */
export async function initInstance(home: HomePath, input: ReceptionistInput): Promise<InitResult> {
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
        return {
          ok: false,
          reason:
            `This instance already has a receptionist (${receptionists.map((row) => row.slug).join(', ')}). ` +
            `Add another with \`cardea receptionist add ${input.slug} --yes --brand <name> --blurb <text>\`.`,
        };
      } else {
        const result = await createIn(registry, home, input);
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

/** The instance and receptionist functions of `ctx.services`; cli/main.ts joins them with the adapter services. */
export const coreServices: Pick<
  OperationServices,
  'initInstance' | 'createReceptionist' | 'listReceptionists' | 'callRecords'
> = {
  initInstance,
  createReceptionist: (home, input) => createReceptionist(home, input),
  listReceptionists,
  ...createCallRecordsService(),
};
