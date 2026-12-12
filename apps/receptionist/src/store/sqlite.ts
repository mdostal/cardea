// The only file in the repository that imports node:sqlite (D13). The module's stability label may
// still change and a later Node may rename it; keeping the import here makes that a one-file change.
// This is the sync driver proof; the Promise-returning Store, pragmas and migrations come in F2.
import { DatabaseSync, type StatementSync } from 'node:sqlite';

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
