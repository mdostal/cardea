// One handle per receptionist, bound to that receptionist's own file (D10, R0.2). A handle is
// opened only by slug, through parseSlug and the contained join, and only after the registry
// confirms the slug; the file must carry RECEPTIONIST_APPLICATION_ID, its own receptionist id and
// this instance's id, or the open fails. Stores refuse ATTACH, so there is no query path from one
// receptionist's handle into another's file.
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTACT_SALT_KEY } from './contact-salt.js';
import { type InstallMemoryStore, openInstallMemoryStore } from './install-memory-store.js';
import { MigrationError, migrate } from './migrate.js';
import { migrateContactIds } from './migrate-contact-ids.js';
import { migrateContactLevels } from './migrate-contact-levels.js';
import { migrateToInstallMemory } from './migrate-install-memory.js';
import { containedReceptionistDir, type HomePath, parseSlug, type ReceptionistDir, type Slug } from './slug.js';
import { openStore, openStoreForReading, type Store, StoreOpenError } from './sqlite.js';
import { MOVED_AWAY, openSystemStore, SETUP_INCOMPLETE, type SystemStore } from './system-store.js';

export const RECEPTIONIST_DB = 'cardea.db';

/** `pragma application_id` of every receptionist file ("CRD1"). */
export const RECEPTIONIST_APPLICATION_ID = 0x43524431;

/** The receptionist migrations, next to this module in `src/` and, after `build`, in `dist/`. */
export const RECEPTIONIST_MIGRATIONS = fileURLToPath(new URL('./migrations/receptionist/', import.meta.url));

import { projectionReader } from '../knowledge/projection.js';
export interface ReceptionistStore extends Store {
  readonly install?: Pick<
    SystemStore,
    | 'home'
    | 'instanceId'
    | 'listReceptionists'
    | 'installSettings'
    | 'publicEntries'
    | 'syncPublic'
    | 'outgoing'
    | 'waysLive'
    | 'forgetPerson'
  >;
  readonly receptionistId: string;
  readonly slug: Slug;
  /** The install-wide contact salt from `instance.db` (D58). */
  readonly contactSalt?: string;
  /** The install-wide caller memory store (`<home>/install/memory.db`, D58). */
  readonly installMemory?: InstallMemoryStore;
  /** Returns whether `callers.shared_memory` is enabled for this install (default true, D58). */
  readonly sharedMemory?: () => Promise<boolean>;
}

export interface ReceptionistStoreOptions {
  /** Overrides the shipped migrations; tests use it to plant a failing migration. */
  migrationsDir?: string;
  /** Shared install memory handle managed by `ReceptionistStores`; if omitted, one is opened and closed with this store. */
  installMemory?: InstallMemoryStore;
}

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Builds a new receptionist file in `dir` (a contained receptionist directory, or the `.tmp-*` work
 * directory of the create path): creates `cardea.db` with mode 0600, migrates it, and writes its
 * `meta` and `profile` in one transaction. Fails if the file already exists. Returns the open Store.
 */
export async function createReceptionistDatabase(
  dir: ReceptionistDir | string,
  init: { receptionistId: string; instanceId: string; brand: string; blurb: string },
  opts: ReceptionistStoreOptions = {},
): Promise<Store> {
  const path = join(dir, RECEPTIONIST_DB);
  if (exists(path)) throw new StoreOpenError('file_exists', `${path} already exists; move it aside or adopt it`);
  const store = await openStore(path, { applicationId: RECEPTIONIST_APPLICATION_ID });
  try {
    await migrate(store, opts.migrationsDir ?? RECEPTIONIST_MIGRATIONS);
    await store.transaction(async (tx) => {
      await tx.run("insert into meta (key, value) values ('receptionist_id', ?), ('instance_id', ?)", [
        init.receptionistId,
        init.instanceId,
      ]);
      await tx.run('insert into profile (singleton, brand, blurb, created_at) values (1, ?, ?, ?)', [
        init.brand,
        init.blurb,
        new Date().toISOString(),
      ]);
    });
    return store;
  } catch (error) {
    await store.close();
    throw error;
  }
}

async function readMeta(store: Store, key: string): Promise<string | undefined> {
  const table = await store.get("select 1 as found from sqlite_master where type = 'table' and name = 'meta'");
  if (table === undefined) return undefined;
  return (await store.get<{ value: string }>('select value from meta where key = ?', [key]))?.value;
}

/** The store with the install's salt on it, and on the handle of every transaction in it. */
const salted = (store: Store, contactSalt: string): Store & { readonly contactSalt: string } => ({
  ...store,
  contactSalt,
  transaction: (fn) => store.transaction((tx) => fn(salted(tx, contactSalt))),
});

/** Opens a registered receptionist's own file, checks that it is that receptionist's, and migrates it. */
export async function openReceptionistStore(
  home: HomePath,
  slug: Slug,
  registry: SystemStore,
  opts: ReceptionistStoreOptions = {},
): Promise<ReceptionistStore> {
  const parsed = parseSlug(slug);
  if (!parsed.ok) throw new StoreOpenError('bad_slug', parsed.reason);
  const row = await registry.getReceptionist(parsed.slug);
  if (row === undefined) {
    throw new StoreOpenError('not_registered', `no receptionist ${parsed.slug}; check cardea receptionist list`);
  }
  const dir = containedReceptionistDir(home, parsed.slug, { mustExist: true });
  if (!dir.ok) throw new StoreOpenError('bad_directory', dir.reason);
  const path = join(dir.dir, RECEPTIONIST_DB);
  if (!exists(path)) throw new StoreOpenError('missing_file', `${path} is missing; restore it from a backup`);

  const store = await openStore(path, { applicationId: RECEPTIONIST_APPLICATION_ID });
  let ownedInstallMemory: InstallMemoryStore | undefined;
  try {
    if ((await readMeta(store, 'receptionist_id')) !== row.id) {
      throw new StoreOpenError(
        'wrong_receptionist_id',
        `${path} belongs to another receptionist; move it aside and restore ${parsed.slug} from a backup`,
      );
    }
    if ((await readMeta(store, 'instance_id')) !== registry.instanceId) {
      throw new StoreOpenError('wrong_instance_id', `${path} belongs to another Cardea instance; move it aside`);
    }
    await migrate(store, opts.migrationsDir ?? RECEPTIONIST_MIGRATIONS);
    if ((await readMeta(store, CONTACT_SALT_KEY)) !== undefined) {
      await migrateContactIds({ store, installSalt: registry.contactSalt, dbPath: path });
    }
    if (!opts.migrationsDir) await registry.syncPublic(row.id, await projectionReader(store).list());
    if (opts.installMemory === undefined) {
      ownedInstallMemory = await openInstallMemoryStore(home, { instanceId: registry.instanceId });
    }
    const targetInstallMemory = opts.installMemory ?? ownedInstallMemory;
    if (targetInstallMemory !== undefined) {
      await migrateContactLevels(store, targetInstallMemory, row.id, registry.contactSalt);
      await migrateToInstallMemory({ store, installMemory: targetInstallMemory, receptionistId: row.id });
    }
  } catch (error) {
    if (ownedInstallMemory !== undefined) await ownedInstallMemory.close();
    await store.close();
    throw error;
  }
  const installMemory = opts.installMemory ?? ownedInstallMemory;
  const close = async (): Promise<void> => {
    await store.close();
    if (ownedInstallMemory !== undefined) await ownedInstallMemory.close();
  };
  return {
    ...salted(store, registry.contactSalt),
    close,
    receptionistId: row.id,
    slug: parsed.slug,
    install: registry,
    sharedMemory: async () => (await registry.installSettings())['callers.shared_memory'] !== 'false',
    ...(installMemory !== undefined ? { installMemory } : {}),
  };
}

/**
 * Runs `fn` on a receptionist's file opened for reading only: no lock a live call could wait for, no
 * migration and no registry lookup. For a file the service has already opened and checked.
 */
export async function readReceptionistFile<T>(
  home: HomePath,
  slug: Slug,
  fn: (store: Store) => Promise<T>,
): Promise<T> {
  const dir = containedReceptionistDir(home, slug, { mustExist: true });
  if (!dir.ok) throw new StoreOpenError('bad_directory', dir.reason);
  const path = join(dir.dir, RECEPTIONIST_DB);
  if (!exists(path)) throw new StoreOpenError('missing_file', `${path} is missing; restore it from a backup`);
  const store = await openStoreForReading(path, { applicationId: RECEPTIONIST_APPLICATION_ID });
  try {
    return await fn(store);
  } finally {
    await store.close();
  }
}

/**
 * A short, path-free description of why a receptionist could not open, for `last_error`. It holds
 * an error code and at most a migration file name and SQLite's generic error string.
 */
export function describeOpenFailure(error: unknown): string {
  if (error instanceof MigrationError) {
    const errstr = (error.cause as { errstr?: unknown } | undefined)?.errstr;
    return `${error.code}: ${error.file}${typeof errstr === 'string' ? ` (${errstr})` : ''}`;
  }
  if (error instanceof StoreOpenError) return error.code;
  return 'open_failed';
}

export interface LoadResult {
  ready: Slug[];
  blocked: { slug: Slug; lastError: string }[];
}

/** The lazy map of open receptionist handles: one per slug, opened on first use. */
export class ReceptionistStores {
  private readonly handles = new Map<Slug, Promise<ReceptionistStore>>();
  private installMemoryPromise: Promise<InstallMemoryStore> | undefined;

  constructor(
    private readonly home: HomePath,
    private readonly registry: SystemStore,
    private readonly opts: ReceptionistStoreOptions = {},
  ) {}

  /** The shared install memory store for this home, opened lazily on first use. */
  installMemory(): Promise<InstallMemoryStore> {
    if (this.opts.installMemory !== undefined) return Promise.resolve(this.opts.installMemory);
    if (this.installMemoryPromise === undefined) {
      this.installMemoryPromise = openInstallMemoryStore(this.home, { instanceId: this.registry.instanceId });
      this.installMemoryPromise.catch(() => {
        this.installMemoryPromise = undefined;
      });
    }
    return this.installMemoryPromise;
  }

  /** The handle for `slug`, opening it on first use. A failed open is not cached. */
  get(slug: Slug): Promise<ReceptionistStore> {
    let handle = this.handles.get(slug);
    if (handle === undefined) {
      handle = this.installMemory().then((installMemory) =>
        openReceptionistStore(this.home, slug, this.registry, { ...this.opts, installMemory }),
      );
      this.handles.set(slug, handle);
      handle.catch(() => this.handles.delete(slug));
    }
    return handle;
  }

  /**
   * Opens and migrates every registered receptionist. One that fails is set to `blocked` with a
   * path-free `last_error` and the others still open; one that opens again is set back to `ready`.
   */
  async loadAll(): Promise<LoadResult> {
    const result: LoadResult = { ready: [], blocked: [] };
    for (const row of await this.registry.listReceptionists()) {
      // A receptionist being removed stays removing until removal finishes.
      if (row.state === 'removing') {
        result.blocked.push({ slug: row.slug, lastError: 'removing' });
        continue;
      }
      // A receptionist whose setup did not finish stays blocked: only setup completes or removes it.
      // One that moved to another install stays blocked too, until a person says this one answers again.
      if (row.state === 'blocked' && (row.lastError === SETUP_INCOMPLETE || row.lastError === MOVED_AWAY)) {
        result.blocked.push({ slug: row.slug, lastError: row.lastError });
        continue;
      }
      try {
        await this.get(row.slug);
        if (row.state !== 'ready') await this.registry.setReceptionistState(row.id, 'ready', null);
        result.ready.push(row.slug);
      } catch (error) {
        const lastError = describeOpenFailure(error);
        await this.registry.setReceptionistState(row.id, 'blocked', lastError);
        result.blocked.push({ slug: row.slug, lastError });
      }
    }
    return result;
  }

  /** Closes the open handle for one receptionist, leaving all other handles untouched. */
  async close(slug: Slug): Promise<void> {
    const handle = this.handles.get(slug);
    if (handle === undefined) return;
    this.handles.delete(slug);
    try {
      const store = await handle;
      await store.close();
    } catch {
      // Handle failed to open or was already closed.
    }
  }

  async closeAll(): Promise<void> {
    const handles = [...this.handles.values()];
    this.handles.clear();
    for (const handle of await Promise.allSettled(handles)) {
      if (handle.status === 'fulfilled') await handle.value.close();
    }
    const installMem = this.installMemoryPromise;
    this.installMemoryPromise = undefined;
    if (installMem !== undefined) {
      try {
        await (await installMem).close();
      } catch {
        // Install memory failed to open or was already closed.
      }
    }
  }
}

/** Opens one receptionist's file by itself, with the registry it is checked against; the caller closes both. */
export async function openReceptionistFile(
  home: HomePath,
  slug: Slug,
): Promise<{ store: ReceptionistStore; close(): Promise<void> }> {
  const system = await openSystemStore(home);
  try {
    const store = await openReceptionistStore(home, slug, system);
    return {
      store,
      async close() {
        await store.close();
        await system.close();
      },
    };
  } catch (error) {
    await system.close();
    throw error;
  }
}
