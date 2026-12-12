// Forward-only migrations (R0.4). A directory holds `NNNN_name.sql` files; each one is applied in
// order inside its own transaction and recorded in `schema_migrations`, which the first migration
// creates. A file already recorded is skipped, so a second run is a no-op. There are no down
// migrations: a fix ships as the next number. One receptionist's failure is isolated by the
// loader in receptionist-store.ts, which blocks that receptionist and opens the others.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from './sqlite.js';

const MIGRATION_FILE = /^(\d{4})_[a-z0-9_]+\.sql$/;

/** A migration that failed or a directory the runner refuses. `file` names the migration, never a path. */
export class MigrationError extends Error {
  constructor(
    readonly code: 'migration_failed' | 'bad_migration_name' | 'duplicate_version' | 'unknown_version',
    readonly file: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'MigrationError';
  }
}

interface MigrationFile {
  version: string;
  name: string;
}

/** The migration files in `dir`, sorted by version. Any other `.sql` name is an error. */
export function listMigrations(dir: string): MigrationFile[] {
  const files: MigrationFile[] = [];
  const seen = new Set<string>();
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.sql')) continue;
    const match = MIGRATION_FILE.exec(name);
    if (!match?.[1]) {
      throw new MigrationError('bad_migration_name', name, `${name}: rename it to NNNN_name.sql (a-z, 0-9 and _)`);
    }
    if (seen.has(match[1])) {
      throw new MigrationError('duplicate_version', name, `${name}: version ${match[1]} is used twice; renumber it`);
    }
    seen.add(match[1]);
    files.push({ version: match[1], name });
  }
  return files;
}

async function appliedVersions(store: Store): Promise<Set<string>> {
  const table = await store.get("select 1 as found from sqlite_master where type = 'table' and name = ?", [
    'schema_migrations',
  ]);
  if (table === undefined) return new Set();
  const rows = await store.all<{ version: string }>('select version from schema_migrations');
  return new Set(rows.map((row) => row.version));
}

/** Applies every migration in `dir` that `store` has not recorded yet; returns the file names applied. */
export async function migrate(store: Store, dir: string): Promise<{ applied: string[] }> {
  const files = listMigrations(dir);
  const done = await appliedVersions(store);
  const known = new Set(files.map((file) => file.version));
  for (const version of done) {
    if (!known.has(version)) {
      throw new MigrationError(
        'unknown_version',
        version,
        `the database has migration ${version}, which this Cardea does not ship; it was written by a newer version, so upgrade Cardea`,
      );
    }
  }
  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file.version)) continue;
    const sql = readFileSync(join(dir, file.name), 'utf8');
    try {
      await store.transaction(async (tx) => {
        await tx.exec(sql);
        await tx.run('insert into schema_migrations (version, name, applied_at) values (?, ?, ?)', [
          file.version,
          file.name,
          new Date().toISOString(),
        ]);
      });
    } catch (error) {
      throw new MigrationError(
        'migration_failed',
        file.name,
        `migration ${file.name} failed: ${(error as Error).message}; nothing from it was kept, fix the database or the file and start again`,
        { cause: error },
      );
    }
    applied.push(file.name);
  }
  return { applied };
}
