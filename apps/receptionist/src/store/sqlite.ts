// The only file in the repository that imports node:sqlite (D13). The module's stability label may
// still change and a later Node may rename it; keeping the import here makes that a one-file change.
// `openSqlite` is the sync driver proof; `openStore` is the Promise-returning Store everything else uses.
import { closeSync, constants as fsConstants, lstatSync, openSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue, type StatementSync, constants as sqliteConstants } from 'node:sqlite';

export interface SqliteHandle {
  /** From `select sqlite_version()`. */
  readonly sqliteVersion: string;
  /** True when `pragma_compile_options` lists ENABLE_FTS5. */
  readonly hasFts5: boolean;
  exec(sql: string): void;
  prepare(sql: string): StatementSync;
  close(): void;
}

export function openSqlite(path: string): SqliteHandle {
  const db = new DatabaseSync(path);
  try {
    const version = db.prepare('select sqlite_version() as version').get();
    const fts5 = db
      .prepare("select 1 as found from pragma_compile_options where compile_options = 'ENABLE_FTS5'")
      .get();
    return {
      sqliteVersion: String(version?.version ?? ''),
      hasFts5: fts5 !== undefined,
      exec: (sql) => db.exec(sql),
      prepare: (sql) => db.prepare(sql),
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

/** True when this Node build's SQLite was compiled with ENABLE_FTS5. */
export function hasSqliteFts5(): boolean {
  const probe = openSqlite(':memory:');
  try {
    return probe.hasFts5;
  } finally {
    probe.close();
  }
}

/**
 * One SQLite file behind a Promise API. The driver is synchronous and runs inline, so a later move
 * to a worker thread does not change callers. Calls on a Store are serialised: while a transaction
 * runs, other calls on the same Store wait for it to end.
 */
export interface Store {
  exec(sql: string): Promise<void>;
  get<T>(sql: string, params?: unknown[]): Promise<T | undefined>;
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
  run(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  transaction<T>(fn: (tx: Store) => Promise<T>): Promise<T>;
  /** Writes a consistent snapshot of this database to `destPath` using SQLite `VACUUM INTO`. */
  vacuumInto?(destPath: string): Promise<void>;
  close(): Promise<void>;
}

/** Why a store refused to open. `reason` names the fix; `code` is safe to keep in a registry row. */
export class StoreOpenError extends Error {
  constructor(
    readonly code: string,
    readonly reason: string,
  ) {
    super(reason);
    this.name = 'StoreOpenError';
  }
}

/** Milliseconds a connection waits for a lock held by another connection before it fails. */
export const BUSY_TIMEOUT_MS = 5000;

/**
 * Opens (or creates, mode 0600 given at open) the SQLite file at `path`. Every connection sets
 * WAL, `busy_timeout`, `foreign_keys` and `secure_delete`, enables defensive mode and refuses ATTACH, so a Store
 * reaches exactly one file. With `applicationId`, a file this call created is stamped with it and
 * an existing file must already carry it, otherwise the open fails.
 */
export async function openStore(path: string, opts: { applicationId?: number } = {}): Promise<Store> {
  const created = path === ':memory:' ? true : createPrivateFile(path);
  const db = new DatabaseSync(path);
  try {
    db.setAuthorizer((action) =>
      action === sqliteConstants.SQLITE_ATTACH ? sqliteConstants.SQLITE_DENY : sqliteConstants.SQLITE_OK,
    );
    db.enableDefensive(true);
    db.exec(`pragma busy_timeout = ${BUSY_TIMEOUT_MS}`);
    db.exec('pragma journal_mode = wal');
    db.exec('pragma foreign_keys = on');
    // Deleted text is overwritten, not left in free pages: erasing a person must leave no bytes of them.
    db.exec('pragma secure_delete = on');
    if (opts.applicationId !== undefined) checkApplicationId(db, path, opts.applicationId, created);
  } catch (error) {
    db.close();
    throw error;
  }
  return wrap(db, new Serial(), { open: true }, 0);
}

/**
 * Opens an existing file for reading only. It never takes the write lock, so it can be asked often
 * beside a live call's own writes; it creates and migrates nothing, and a write on it fails.
 */
export async function openStoreForReading(path: string, opts: { applicationId: number }): Promise<Store> {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.setAuthorizer((action) =>
      action === sqliteConstants.SQLITE_ATTACH ? sqliteConstants.SQLITE_DENY : sqliteConstants.SQLITE_OK,
    );
    db.exec(`pragma busy_timeout = ${BUSY_TIMEOUT_MS}`);
    checkApplicationId(db, path, opts.applicationId, false);
  } catch (error) {
    db.close();
    throw error;
  }
  return wrap(db, new Serial(), { open: true }, 0);
}

/** Creates the file with mode 0600 if it does not exist; refuses a symlink or non-file. True when created. */
function createPrivateFile(path: string): boolean {
  let created = false;
  try {
    const fd = openSync(
      path,
      fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_RDWR | fsConstants.O_NOFOLLOW,
      0o600,
    );
    closeSync(fd);
    created = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw new StoreOpenError('cannot_create', `cannot create ${path}: ${(error as Error).message}`);
    }
  }
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new StoreOpenError('not_a_file', `${path} is not a regular file; move it aside (Cardea refuses symlinks)`);
  }
  return created;
}

function checkApplicationId(db: DatabaseSync, path: string, expected: number, created: boolean): void {
  if (created) {
    db.exec(`pragma application_id = ${Math.trunc(expected)}`);
    return;
  }
  const row = db.prepare('pragma application_id').get();
  const actual = Number(row?.application_id ?? 0);
  if (actual !== expected) {
    throw new StoreOpenError(
      'wrong_application_id',
      `${path} has application_id ${actual}, expected ${expected}; it is not the database Cardea expects here, move it aside`,
    );
  }
}

/** A promise chain that runs one task at a time. */
class Serial {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(task: () => Promise<T> | T): Promise<T> {
    const next = this.tail.then(task, task);
    this.tail = next.catch(() => undefined);
    return next;
  }
}

const bind = (params: unknown[] | undefined) => (params ?? []) as SQLInputValue[];

/**
 * `depth` 0 is the Store callers hold: its calls queue on `serial`. Depth 1 and deeper are the
 * handles passed to transaction callbacks: they run inside the queued task, and a nested
 * transaction becomes a savepoint. A transaction handle stops working once its transaction ends.
 */
function wrap(db: DatabaseSync, serial: Serial, state: { open: boolean }, depth: number): Store {
  const live = () => {
    if (!state.open) throw new Error('this store or transaction is closed');
  };
  const call = <T>(task: () => T): Promise<T> => {
    if (depth === 0) {
      return serial.run(() => {
        live();
        return task();
      });
    }
    try {
      live();
      return Promise.resolve(task());
    } catch (error) {
      return Promise.reject(error);
    }
  };

  return {
    exec: (sql) => call(() => void db.exec(sql)),
    get: <T>(sql: string, params?: unknown[]) => call(() => db.prepare(sql).get(...bind(params)) as T | undefined),
    all: <T>(sql: string, params?: unknown[]) => call(() => db.prepare(sql).all(...bind(params)) as T[]),
    run: (sql, params) => call(() => ({ changes: Number(db.prepare(sql).run(...bind(params)).changes) })),
    transaction: <T>(fn: (tx: Store) => Promise<T>) => {
      const body = async () => {
        live();
        const savepoint = `sp_${depth}`;
        db.exec(depth === 0 ? 'begin immediate' : `savepoint ${savepoint}`);
        const txState = { open: true };
        try {
          const result = await fn(wrap(db, serial, txState, depth + 1));
          db.exec(depth === 0 ? 'commit' : `release ${savepoint}`);
          return result;
        } catch (error) {
          try {
            db.exec(depth === 0 ? 'rollback' : `rollback to ${savepoint}; release ${savepoint}`);
          } catch {
            // SQLite may already have rolled back (for example after a full disk); keep the first error.
          }
          throw error;
        } finally {
          txState.open = false;
        }
      };
      return depth === 0 ? serial.run(body) : body();
    },
    vacuumInto: (destPath) =>
      call(() => {
        if (depth !== 0) throw new Error('vacuumInto cannot run inside a transaction');
        const escaped = `'${destPath.replace(/'/g, "''")}'`;
        // SQLite's VACUUM INTO internally triggers SQLITE_ATTACH for the target file only.
        db.setAuthorizer((action, arg1) =>
          action === sqliteConstants.SQLITE_ATTACH && arg1 !== destPath
            ? sqliteConstants.SQLITE_DENY
            : sqliteConstants.SQLITE_OK,
        );
        try {
          db.exec(`vacuum into ${escaped}`);
        } finally {
          db.setAuthorizer((action) =>
            action === sqliteConstants.SQLITE_ATTACH ? sqliteConstants.SQLITE_DENY : sqliteConstants.SQLITE_OK,
          );
        }
      }),
    close: () =>
      call(() => {
        if (depth !== 0) throw new Error('close the store, not a transaction handle');
        state.open = false;
        db.close();
      }),
  };
}

/**
 * Empties the write-ahead log, so text that was deleted is in no file. Another process may hold the
 * log for a moment, so it is tried a few times; false when it never got free.
 */
export async function clearWriteAheadLog(db: Store): Promise<boolean> {
  // SQLite waits without giving the process a turn, so it waits briefly and the pauses are ours.
  await db.exec('pragma busy_timeout = 50');
  try {
    for (let attempt = 0; attempt < 10; attempt++) {
      const row = await db.get<{ busy: number }>('pragma wal_checkpoint(truncate)');
      if (Number(row?.busy ?? 0) === 0) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  } finally {
    await db.exec(`pragma busy_timeout = ${BUSY_TIMEOUT_MS}`);
  }
}
