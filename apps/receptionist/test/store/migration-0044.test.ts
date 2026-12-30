// PANT-4311 (s45-order): an install in use goes through 0044 with every row it had, and its receptionists see each other's
// ways into meetings after it.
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

const AT = '2026-12-01T10:00:00.000Z';

async function rowsOf(db: Store): Promise<Record<string, unknown[]>> {
  const tables = await db.all<{ name: string }>(
    "select name from sqlite_master where type = 'table' and name <> 'schema_migrations' order by name",
  );
  const all: Record<string, unknown[]> = {};
  for (const { name } of tables) all[name] = await db.all(`select * from "${name}"`);
  return all;
}

it('keeps what the install held, and one receptionist sees that another is in a meeting', async () => {
  const home = makeHome();
  const before = mkdtempSync(join(tmpdir(), 'cardea-mig-'));
  onCleanup(() => rmSync(before, { recursive: true, force: true }));
  for (const file of readdirSync(REGISTRY_MIGRATIONS))
    if (file.endsWith('.sql') && file < '0044') copyFileSync(join(REGISTRY_MIGRATIONS, file), join(before, file));
  const db = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  await migrate(db, before);
  await db.run("insert into meta (key, value) values ('instance_id', '00000000-0000-4000-8000-00000000000a')");
  await db.run("insert into meta (key, value) values ('contact_salt', 'salt-of-the-old-install-0001')");
  for (const [id, slug] of [
    ['rcp-1', 'studio'],
    ['rcp-2', 'annex'],
  ])
    await db.run(
      "insert into receptionists (id, slug, brand, blurb, state, created_at) values (?, ?, 'Example', '', 'ready', ?)",
      [id, slug, AT],
    );
  await db.run(
    `insert into outgoing_sends (send_id, receptionist_id, channel_id, purpose, message_ref, state, at, until)
       values ('s1', 'rcp-1', 'channel.slack', 'reply', 'rpl', 'sent', ?, ?)`,
    [AT, AT],
  );
  await db.run("insert into outgoing_send_people (send_id, contact_id) values ('s1', 'ct_1')");
  const held = await rowsOf(db);

  await migrate(db, REGISTRY_MIGRATIONS);
  const after = await rowsOf(db);
  for (const [table, rows] of Object.entries(held)) expect(after[table], table).toEqual(rows);
  expect(await db.all('pragma foreign_key_check')).toEqual([]);
  await db.close();

  const install = await openSystemStore(home);
  onCleanup(() => install.close());
  const way = { way: 'browser', rooms: ['room-1'] };
  const first = { holder: 'h1', receptionistId: 'rcp-1', meetingId: 'm1', ...way };
  const second = { holder: 'h2', receptionistId: 'rcp-2', meetingId: 'm2', ...way };
  expect(await install.waysLive.enter(first)).toEqual({ taken: false });
  expect(await install.waysLive.enter(second)).toEqual({ taken: true, by: 'rcp-1' });
  // One that is removed takes its claims along.
  await install.removeReceptionist('rcp-1');
  expect(await install.waysLive.enter(second)).toEqual({ taken: false });
  await install.waysLive.release('h2');
});
