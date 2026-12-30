// s46-gate (PANT-4339): an install that is in use goes through 0043 with every row it had.
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { migrate } from '../../src/store/migrate.js';
import { openStore, type Store } from '../../src/store/sqlite.js';
import {
  INSTANCE_DB,
  openSystemStore,
  REGISTRY_APPLICATION_ID,
  REGISTRY_MIGRATIONS,
} from '../../src/store/system-store.js';
import { makeHome, onCleanup } from './fixtures.js';

const add = (db: Store, table: string, row: Record<string, string | number | null>) =>
  db.run(
    `insert into ${table} (${Object.keys(row).join(', ')}) values (${Object.keys(row).map(() => '?')})`,
    Object.values(row),
  );

async function rowsOf(db: Store): Promise<Record<string, unknown[]>> {
  const tables = await db.all<{ name: string }>(
    "select name from sqlite_master where type = 'table' and name not in ('schema_migrations', 'outgoing_sends', 'outgoing_send_people', 'meeting_ways_live', 'meeting_way_rooms') order by name",
  );
  const all: Record<string, unknown[]> = {};
  for (const { name } of tables) all[name] = await db.all(`select * from "${name}" order by rowid`);
  return all;
}

it('keeps what the install held, and its receptionists can send', async () => {
  const home = makeHome();
  const before = mkdtempSync(join(tmpdir(), 'cardea-mig-'));
  onCleanup(() => rmSync(before, { recursive: true, force: true }));
  for (const file of readdirSync(REGISTRY_MIGRATIONS))
    if (file.endsWith('.sql') && file < '0043') copyFileSync(join(REGISTRY_MIGRATIONS, file), join(before, file));

  const db = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  await migrate(db, before);
  const at = '2026-12-01T10:00:00.000Z';
  for (const [key, value] of [
    ['instance_id', '00000000-0000-4000-8000-00000000000a'],
    ['contact_salt', 'salt-of-the-old-install-0001'],
  ] as const)
    await add(db, 'meta', { key, value });
  for (const [id, slug] of [
    ['rcp-1', 'studio'],
    ['rcp-2', 'annex'],
  ] as const)
    await add(db, 'receptionists', { id, slug, brand: 'Example', blurb: '', state: 'ready', created_at: at });
  await add(db, 'install_settings', { key: 'callers.shared_memory', value: 'false', updated_at: at });
  await add(db, 'system_audit', { id: 'a1', kind: 'public_listener_enabled', at });
  await add(db, 'approvals', {
    ...{ id: 'apv', operation: 'token.rotate', input_json: '{"a":1}', input_hash: 'h', summary: 's', surface: 'api' },
    ...{ created_at: 1, expires_at: 9e12, status: 'pending', requester: 'r' },
  });
  await add(db, 'approval_secrets', { approval_id: 'apv', field: 'key', value: 'v' });
  await add(db, 'desk_connections', {
    ...{ connection_id: 'c', provider: 'mail', account: 'a', generation: 1, state: 'active' },
    ...{ created_at: 1, updated_at: 1 },
  });
  await add(db, 'desk_items', {
    ...{ id: 'di', connection_id: 'c', generation: 1, dedupe_key: 'd', source: 'mail', thread_key: 't', revision: 1 },
    ...{ state: 'received', staged_json: '{}', received_at: 1, updated_at: 1 },
  });
  await add(db, 'desk_item_events', { item_id: 'di', type: 'received', actor: 'router', data_json: '{}', at: 1 });
  const held = await rowsOf(db);
  expect(Object.values(held).filter((rows) => rows.length > 0).length).toBeGreaterThanOrEqual(9);

  await migrate(db, REGISTRY_MIGRATIONS);
  const after = await rowsOf(db);
  for (const [table, rows] of Object.entries(held)) expect(after[table], table).toEqual(rows);
  expect(await db.all('pragma foreign_key_check')).toEqual([]);
  expect(await db.get('pragma integrity_check')).toEqual({ integrity_check: 'ok' });
  await db.close();

  const install = await openSystemStore(home);
  onCleanup(() => install.close());
  expect(install.contactSalt).toBe('salt-of-the-old-install-0001');
  const send = { receptionistId: 'rcp-1', channelId: 'channel.slack', purpose: 'reply', messageRef: 'rpl' } as const;
  const people = { people: ['ct_1'], maybe: ['ct_1'], alone: true };
  expect(await install.outgoing.claim({ sendId: 's1', ...send, ...people }, 1000)).toBe('mine');
  // The other receptionist sees it.
  expect(await install.outgoing.claim({ sendId: 's2', ...send, receptionistId: 'rcp-2', ...people }, 1000)).toBe(
    'busy',
  );
  // One that is removed takes its sends along.
  await install.removeReceptionist('rcp-1');
  expect(await install.outgoing.get('s1')).toBeUndefined();
});
