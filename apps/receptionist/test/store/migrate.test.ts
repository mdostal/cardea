import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MigrationError, migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS, ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openStore, type Store } from '../../src/store/sqlite.js';
import { INSTANCE_DB, openSystemStore, type SystemStore } from '../../src/store/system-store.js';
import { addReceptionist, makeHome, onCleanup, receptionistDbPath } from './fixtures.js';

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-migrations-'));
  onCleanup(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function open(path: string): Promise<Store> {
  const store = await openStore(path);
  onCleanup(() => store.close().catch(() => undefined));
  return store;
}

async function system(home: Parameters<typeof openSystemStore>[0]): Promise<SystemStore> {
  const store = await openSystemStore(home);
  onCleanup(() => store.close().catch(() => undefined));
  return store;
}

/** Everything a re-run could change: migrations, meta, and the row count of every table. */
async function snapshot(store: Store): Promise<unknown> {
  const tables = await store.all<{ name: string }>(
    "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name",
  );
  const counts: Record<string, number> = {};
  for (const { name } of tables) {
    counts[name] = (await store.get<{ n: number }>(`select count(*) as n from "${name}"`))?.n ?? -1;
  }
  return {
    counts,
    migrations: await store.all('select version, name, applied_at from schema_migrations order by version'),
    meta: await store.all('select key, value from meta order by key'),
  };
}

describe('migrations (B2.1, B2.4)', () => {
  it('empty home migrates; re-run is a no-op', async () => {
    const home = makeHome();
    const first = await openSystemStore(home);
    expect(first.applied).toEqual([
      '0001_registry.sql',
      '0002_install_settings.sql',
      '0003_audit_via.sql',
      '0004_route_bindings.sql',
      '0005_approvals.sql',
      '0006_removing_state.sql',
      '0007_install_knowledge.sql',
      '0008_approval_secrets.sql',
      '0009_desk_rules.sql',
      '0010_desk_intake.sql',
      '0011_assistants.sql',
      '0012_assistant_presence.sql',
      '0013_line_assistants.sql',
      '0014_desk_screening.sql',
      '0015_role_mix.sql',
      '0016_desk_mail_calls.sql',
      '0017_character_library.sql',
      '0020_setup_chats.sql',
      '0021_daily_brief.sql',
      '0022_assistant_faces.sql',
      '0023_value_policy.sql',
      '0024_value_feedback.sql',
      '0025_value_suggestions.sql',
      '0026_value_autonomy.sql',
      '0027_share.sql',
      '0028_share_export.sql',
      '0029_approvals_wait.sql',
      '0030_receptionist_names.sql',
      '0031_phone_lines.sql',
      '0032_name_lookup.sql',
      '0033_operator_call.sql',
      '0034_assistant_greetings.sql',
      '0035_missed_calls.sql',
      '0036_line_id.sql',
      '0037_name_lookup_changed.sql',
      '0038_meeting_note_claims.sql',
      '0039_notes_to.sql',
      '0043_outgoing.sql',
      '0044_meeting_ways_live.sql',
    ]);
    const a = await addReceptionist(home, first, 'studio');
    const b = await addReceptionist(home, first, 'personal');
    const firstLoad = new ReceptionistStores(home, first);
    expect(await firstLoad.loadAll()).toEqual({ ready: [a.slug, b.slug], blocked: [] });
    await firstLoad.closeAll();
    const instanceId = first.instanceId;
    await first.close();

    const paths = [join(home, INSTANCE_DB), receptionistDbPath(home, 'studio'), receptionistDbPath(home, 'personal')];
    for (const path of paths) {
      expect(existsSync(path)).toBe(true);
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
    const before = await Promise.all(paths.map(async (path) => snapshot(await open(path))));

    const second = await system(home);
    expect(second.applied).toEqual([]);
    expect(second.instanceId).toBe(instanceId);
    const stores = new ReceptionistStores(home, second);
    onCleanup(() => stores.closeAll());
    expect(await stores.loadAll()).toEqual({ ready: [a.slug, b.slug], blocked: [] });
    expect(await migrate(await stores.get(a.slug), RECEPTIONIST_MIGRATIONS)).toEqual({ applied: [] });

    const after = await Promise.all(paths.map(async (path) => snapshot(await open(path))));
    expect(after).toEqual(before);
  });

  it('one failed migration blocks only that receptionist', async () => {
    const home = makeHome();
    const registry = await system(home);
    const a = await addReceptionist(home, registry, 'alpha');
    const b = await addReceptionist(home, registry, 'bravo');
    const c = await addReceptionist(home, registry, 'charlie');

    // A planted 0099, after every shipped migration, that collides with a table only bravo's file has.
    const migrations = scratchDir();
    cpSync(RECEPTIONIST_MIGRATIONS, migrations, { recursive: true });
    const shipped = readdirSync(RECEPTIONIST_MIGRATIONS)
      .filter((f) => f.endsWith('.sql'))
      .map((f) => f.slice(0, 4))
      .sort();
    expect(shipped).toEqual([
      '0001',
      '0002',
      '0003',
      '0004',
      '0005',
      '0006',
      '0007',
      '0008',
      '0009',
      '0010',
      '0011',
      '0012',
      '0013',
      '0014',
      '0015',
      '0016',
      '0017',
      '0018',
      '0019',
      '0020',
      '0021',
      '0022',
      '0023',
      '0024',
      '0025',
      '0026',
      '0027',
      '0028',
      '0029',
      '0030',
      '0031',
      '0032',
      '0033',
      '0034',
      '0035',
      '0036',
      '0037',
      '0038',
      '0039',
      '0040',
      '0041',
      '0042',
      '0043',
      '0044',
      '0045',
      '0046',
      '0047',
      '0048',
      '0049',
      '0050',
      '0051',
      '0052',
      '0053',
      '0054',
      '0055',
      '0056',
      '0057',
      '0058',
      '0059',
      '0060',
      '0061',
      '0062',
      '0063',
      '0064',
      '0065',
      '0066',
      '0067',
      '0068',
      '0069',
      '0070',
      '0071',
      '0072',
      '0073',
      '0074',
      '0075',
      '0076',
      '0077',
      '0078',
      '0079',
      '0080',
      '0081',
      '0082',
      '0083',
      '0084',
      '0085',
      '0089',
      '0090',
      '0091',
      '0092',
      '0093',
      '0094',
      '0095',
      '0096',
      '0097',
      '0098',
      '0103',
      '0104',
      '0105',
      '0106',
      '0107',
    ]);
    writeFileSync(join(migrations, '0099_notes.sql'), 'create table notes (id text primary key) strict;\n');
    const planted = await openStore(receptionistDbPath(home, 'bravo'));
    await planted.exec('create table notes (other integer)');
    await planted.close();

    const stores = new ReceptionistStores(home, registry, { migrationsDir: migrations });
    onCleanup(() => stores.closeAll());
    const result = await stores.loadAll();
    expect(result.ready).toEqual([a.slug, c.slug]);
    expect(result.blocked).toEqual([
      { slug: b.slug, lastError: expect.stringMatching(/^migration_failed: 0099_notes\.sql/) },
    ]);

    const row = await registry.getReceptionist(b.slug);
    expect(row?.state).toBe('blocked');
    expect(row?.lastError).toBe(result.blocked[0]?.lastError);
    expect(row?.lastError).not.toContain(home);
    expect((await registry.getReceptionist(a.slug))?.state).toBe('ready');

    for (const s of [a.slug, c.slug]) {
      const versions = await (await stores.get(s)).all<{ version: string }>(
        'select version from schema_migrations order by version',
      );
      expect(versions.map((v) => v.version)).toEqual([...shipped, '0099'].sort());
    }
    const bravo = await open(receptionistDbPath(home, 'bravo'));
    expect(
      (await bravo.all<{ version: string }>('select version from schema_migrations order by version')).map(
        (v) => v.version,
      ),
    ).toEqual(shipped);
    expect((await registry.listSystemAudit()).filter((e) => e.kind === 'receptionist_blocked')).toEqual([
      expect.objectContaining({ receptionistId: b.id }),
    ]);

    // Once the cause is gone, the next load opens it and sets it back to ready.
    await bravo.exec('drop table notes');
    expect(await stores.loadAll()).toEqual({ ready: [a.slug, b.slug, c.slug], blocked: [] });
    expect(await registry.getReceptionist(b.slug)).toMatchObject({ state: 'ready', lastError: null });
    expect((await registry.listSystemAudit()).map((e) => e.kind)).toContain('receptionist_ready');
  });

  it('a failed migration keeps nothing from its file', async () => {
    const dir = scratchDir();
    const db = await open(':memory:');
    writeFileSync(
      join(dir, '0001_base.sql'),
      'create table schema_migrations (version text primary key, name text not null, applied_at text not null);',
    );
    writeFileSync(join(dir, '0002_half.sql'), 'create table half (x integer); insert into missing values (1);');
    const failure = await migrate(db, dir).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MigrationError);
    expect(failure).toMatchObject({ code: 'migration_failed', file: '0002_half.sql' });
    expect(await db.get("select name from sqlite_master where name = 'half'")).toBeUndefined();
    expect(await db.all('select version from schema_migrations')).toEqual([{ version: '0001' }]);
  });

  it('refuses a misnamed file and a database newer than the code', async () => {
    const dir = scratchDir();
    writeFileSync(join(dir, '1_bad.sql'), 'select 1;');
    await expect(migrate(await open(':memory:'), dir)).rejects.toMatchObject({ code: 'bad_migration_name' });

    const db = await open(':memory:');
    await migrate(db, RECEPTIONIST_MIGRATIONS);
    await db.run("insert into schema_migrations values ('0099', '0099_future.sql', '2026-01-01T00:00:00.000Z')");
    await expect(migrate(db, RECEPTIONIST_MIGRATIONS)).rejects.toMatchObject({ code: 'unknown_version', file: '0099' });
  });
  // PR #460 review finding 1: the improve loop's migration must not share a version with a migration
  // another open PR ships (0049_turn_times.sql, PR #449). A repeated version makes the migrator refuse
  // every receptionist database, so the shipped set must be unique and leave 0049 free.
  it('ships every receptionist migration under its own version, leaving 0049 for turn times', async () => {
    const names = readdirSync(RECEPTIONIST_MIGRATIONS).filter((name) => name.endsWith('.sql'));
    const versions = names.map((name) => name.slice(0, 4));
    expect(new Set(versions).size).toBe(versions.length);
    expect(names).toContain('0050_improve.sql');
    expect(names).toContain('0052_intake_interviews.sql');
    expect(names).toContain('0053_booking_intake_call.sql');
    expect(names).toContain('0049_turn_times.sql');
    expect(names.filter((name) => name.startsWith('0049_') && name !== '0049_turn_times.sql')).toEqual([]);

    // A database migrated before 0049 lands still opens, and takes 0049 later.
    const dir = scratchDir();
    cpSync(RECEPTIONIST_MIGRATIONS, dir, { recursive: true });
    rmSync(join(dir, '0049_turn_times.sql'), { force: true });
    const db = await open(':memory:');
    await migrate(db, dir);
    writeFileSync(join(dir, '0049_turn_times.sql'), 'create table turn_times_probe (x integer) strict;\n');
    expect(await migrate(db, dir)).toEqual({ applied: ['0049_turn_times.sql'] });
  });
});
