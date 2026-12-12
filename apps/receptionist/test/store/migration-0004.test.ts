// S1.54: migration 0004 adds calls, call turns and messages to an existing receptionist file; a
// re-run changes nothing, and a file it cannot upgrade blocks only that receptionist.
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS, ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openStore, type Store } from '../../src/store/sqlite.js';
import { openSystemStore, type SystemStore } from '../../src/store/system-store.js';
import { addReceptionist, makeHome, onCleanup, receptionistDbPath } from './fixtures.js';

/** The shipped migrations numbered below 0004: a receptionist file as it was before this story. */
const EARLIER = readdirSync(RECEPTIONIST_MIGRATIONS)
  .filter((f) => f.endsWith('.sql') && f < '0004')
  .sort();

function before0004(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-migrations-'));
  onCleanup(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of EARLIER) copyFileSync(join(RECEPTIONIST_MIGRATIONS, file), join(dir, file));
  return dir;
}

async function system(home: Parameters<typeof openSystemStore>[0]): Promise<SystemStore> {
  const store = await openSystemStore(home);
  onCleanup(() => store.close().catch(() => undefined));
  return store;
}

async function tables(store: Store): Promise<string[]> {
  return (
    await store.all<{ name: string }>(
      "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name",
    )
  ).map((r) => r.name);
}

async function snapshot(store: Store): Promise<unknown> {
  const counts: Record<string, number> = {};
  for (const name of await tables(store)) {
    counts[name] = (await store.get<{ n: number }>(`select count(*) as n from "${name}"`))?.n ?? -1;
  }
  return {
    counts,
    schema: await store.all("select name, sql from sqlite_master where name not like 'sqlite_%' order by name"),
    migrations: await store.all('select version, name, applied_at from schema_migrations order by version'),
  };
}

describe('migration 0004 (S1.54)', () => {
  it('0004 upgrades a home and re-runs as a no-op', async () => {
    const home = makeHome();
    const registry = await system(home);
    const old = before0004();
    const a = await addReceptionist(home, registry, 'studio', {}, { migrationsDir: old });

    const raw = await openStore(receptionistDbPath(home, 'studio'));
    expect(await tables(raw)).not.toContain('calls');
    const auditBefore = await raw.all('select id, kind, actor, at, receptionist_id from audit_log');
    await raw.close();

    const stores = new ReceptionistStores(home, registry);
    expect(await stores.loadAll()).toEqual({ ready: [a.slug], blocked: [] });
    const store = await stores.get(a.slug);
    expect(await tables(store)).toEqual(expect.arrayContaining(['calls', 'call_turns', 'messages']));
    const versions = await store.all<{ version: string }>('select version from schema_migrations order by version');
    expect(versions.map((v) => v.version)).toContain('0004');
    // Earlier audit rows survive; the new typed columns are null on them.
    expect(await store.all('select id, kind, actor, at, receptionist_id from audit_log')).toEqual(auditBefore);
    expect(await store.all('select subject_id, outcome_kind, runtime_id, model_id from audit_log')).toEqual([
      { subject_id: null, outcome_kind: null, runtime_id: null, model_id: null },
    ]);
    const first = await snapshot(store);

    expect(await migrate(store, RECEPTIONIST_MIGRATIONS)).toEqual({ applied: [] });
    await stores.closeAll();
    const again = new ReceptionistStores(home, registry);
    onCleanup(() => again.closeAll());
    expect(await again.loadAll()).toEqual({ ready: [a.slug], blocked: [] });
    expect(await snapshot(await again.get(a.slug))).toEqual(first);
  });

  it('an unusable earlier file blocks only that receptionist', async () => {
    const home = makeHome();
    const registry = await system(home);
    const old = before0004();
    const a = await addReceptionist(home, registry, 'alpha', {}, { migrationsDir: old });
    const b = await addReceptionist(home, registry, 'bravo', {}, { migrationsDir: old });

    // bravo's file already has a `calls` table of its own, so 0004 cannot apply there.
    const planted = await openStore(receptionistDbPath(home, 'bravo'));
    await planted.exec('create table calls (other integer)');
    await planted.close();

    const stores = new ReceptionistStores(home, registry);
    onCleanup(() => stores.closeAll());
    const result = await stores.loadAll();
    expect(result.ready).toEqual([a.slug]);
    expect(result.blocked).toEqual([
      { slug: b.slug, lastError: expect.stringMatching(/^migration_failed: 0004_calls_messages\.sql/) },
    ]);
    expect(result.blocked[0]?.lastError).not.toContain(home);
    expect((await registry.getReceptionist(b.slug))?.state).toBe('blocked');
    expect((await registry.getReceptionist(a.slug))?.state).toBe('ready');
    expect(await tables(await stores.get(a.slug))).toContain('messages');

    // Nothing of 0004 stayed in bravo's file.
    const bravo = await openStore(receptionistDbPath(home, 'bravo'));
    onCleanup(() => bravo.close().catch(() => undefined));
    expect(await tables(bravo)).not.toContain('messages');
    expect(
      (await bravo.all<{ version: string }>('select version from schema_migrations')).map((v) => v.version),
    ).toEqual(EARLIER.map((f) => f.slice(0, 4)));
  });
});
