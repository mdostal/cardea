// B6b.10, B6b.28: registry 0003_audit_via.sql and receptionist 0007_audit_via.sql add `via`
// (default 'cli'), `client` and `token_id` columns, upgrading an F5 home in place so old rows read 'cli'.
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrate } from '../../src/store/migrate.js';
import {
  RECEPTIONIST_APPLICATION_ID,
  RECEPTIONIST_MIGRATIONS,
  ReceptionistStores,
} from '../../src/store/receptionist-store.js';
import { openStore } from '../../src/store/sqlite.js';
import {
  INSTANCE_DB,
  openSystemStore,
  REGISTRY_APPLICATION_ID,
  REGISTRY_MIGRATIONS,
} from '../../src/store/system-store.js';
import { addReceptionist, makeHome, onCleanup, receptionistDbPath } from './fixtures.js';

function copyMigrationsBefore(srcDir: string, cutoff: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-mig-'));
  onCleanup(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of readdirSync(srcDir)
    .filter((f) => f.endsWith('.sql') && f < cutoff)
    .sort()) {
    copyFileSync(join(srcDir, file), join(dir, file));
  }
  return dir;
}

describe('migration 0003_audit_via (B6b.10, B6b.28)', () => {
  it('upgrades an F5 home; old rows read cli', async () => {
    const home = makeHome();
    const regBefore = copyMigrationsBefore(REGISTRY_MIGRATIONS, '0003');
    const recBefore = copyMigrationsBefore(RECEPTIONIST_MIGRATIONS, '0007');

    // Create an F5-era registry DB (0001 + 0002) with a pre-existing system_audit row.
    const rawReg = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
    await migrate(rawReg, regBefore);
    await rawReg.run(
      "insert into system_audit (id, kind, at) values ('old-sys-1', 'public_listener_enabled', '2026-01-01T00:00:00Z')",
    );
    await rawReg.close();

    // Upgrade the registry in place.
    const registry = await openSystemStore(home);
    onCleanup(() => registry.close());

    // Create a receptionist using pre-0007 migrations and insert an old audit_log row.
    const recId = '00000000-0000-4000-8000-000000000001';
    const recDbPath = receptionistDbPath(home, 'studio');
    mkdirSync(dirname(recDbPath), { recursive: true });
    const rawRec = await openStore(recDbPath, { applicationId: RECEPTIONIST_APPLICATION_ID });
    await migrate(rawRec, recBefore);
    await rawRec.run("insert into meta (key, value) values ('receptionist_id', ?)", [recId]);
    await rawRec.run("insert into meta (key, value) values ('instance_id', ?)", [registry.instanceId]);
    await rawRec.run(
      "insert into audit_log (id, kind, actor, at, receptionist_id) values ('old-rec-1', 'receptionist_created', 'operator', '2026-01-01T00:00:00Z', ?)",
      [recId],
    );
    await rawRec.close();
    const regDirect = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
    await regDirect.run(
      "insert into receptionists (id, slug, brand, blurb, state, created_at) values (?, 'studio', 'Example Studio', 'Test', 'ready', '2026-01-01T00:00:00Z')",
      [recId],
    );
    await regDirect.close();

    // Upgrade receptionist in place.
    const stores = new ReceptionistStores(home, registry);
    onCleanup(() => stores.closeAll());
    expect(await stores.loadAll()).toEqual({ ready: ['studio'], blocked: [] });

    // Old rows in both tables read via = 'cli'.
    const regCheck = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
    onCleanup(() => regCheck.close());
    const oldSys = await regCheck.get<{ via: string; client: string | null; token_id: string | null }>(
      "select via, client, token_id from system_audit where id = 'old-sys-1'",
    );
    expect(oldSys).toEqual({ via: 'cli', client: null, token_id: null });

    const recStore = await stores.get('studio' as never);
    const oldRec = await recStore.get<{ via: string; client: string | null; token_id: string | null }>(
      "select via, client, token_id from audit_log where id = 'old-rec-1'",
    );
    expect(oldRec).toEqual({ via: 'cli', client: null, token_id: null });
  });

  it('adds client and token_id columns', async () => {
    const home = makeHome();
    const registry = await openSystemStore(home);
    onCleanup(() => registry.close());
    const rec = await addReceptionist(home, registry, 'studio');
    const stores = new ReceptionistStores(home, registry);
    onCleanup(() => stores.closeAll());
    await stores.loadAll();

    const regCheck = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
    onCleanup(() => regCheck.close());
    const sysCols = (await regCheck.all<{ name: string }>("select name from pragma_table_info('system_audit')")).map(
      (c) => c.name,
    );
    expect(sysCols).toEqual(expect.arrayContaining(['via', 'client', 'token_id', 'denied_code', 'dropped_count']));

    const recStore = await stores.get(rec.slug);
    const recCols = (await recStore.all<{ name: string }>("select name from pragma_table_info('audit_log')")).map(
      (c) => c.name,
    );
    expect(recCols).toEqual(expect.arrayContaining(['via', 'client', 'token_id']));
  });
});
