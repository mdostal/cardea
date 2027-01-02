import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deriveContactId } from '../../src/contracts/contact.js';
import { contactIdFor } from '../../src/knowledge/contact-id.js';
import { openInstallMemoryStore } from '../../src/store/install-memory-store.js';
import { RECEPTIONIST_MIGRATIONS, ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openStore } from '../../src/store/sqlite.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { addReceptionist, makeHome, onCleanup, receptionistDbPath } from './fixtures.js';

async function oldHome() {
  const home = makeHome();
  const registry = await openSystemStore(home);
  onCleanup(() => registry.close());
  const migrationsDir = mkdtempSync(join(tmpdir(), 'old-migrations-'));
  onCleanup(() => rmSync(migrationsDir, { recursive: true, force: true }));
  for (const name of readdirSync(RECEPTIONIST_MIGRATIONS)) {
    if (name < '0035') cpSync(join(RECEPTIONIST_MIGRATIONS, name), join(migrationsDir, name));
  }
  const add = async (name: string) => {
    const row = await addReceptionist(home, registry, name, {}, { migrationsDir });
    const db = await openStore(receptionistDbPath(home, name));
    onCleanup(() => db.close());
    return { ...row, db };
  };
  const stores = new ReceptionistStores(home, registry);
  onCleanup(() => stores.closeAll());
  const install = await openInstallMemoryStore(home, { instanceId: registry.instanceId });
  onCleanup(() => install.close());
  return { add, stores, install, salt: registry.contactSalt };
}

const insert = 'INSERT INTO contact_levels (contact_key, level, reason, updated_at) VALUES (?, ?, ?, ?)';
const before = '2026-01-01T00:00:00.000Z';
const after = '2026-01-02T00:00:00.000Z';

describe('PANT-2883 install contact level migration', () => {
  it.each([true, false])('moves every identity and keeps the latest decision (newer first: %s)', async (newerFirst) => {
    const { add, stores, install, salt } = await oldHome();
    const a = await add('studio');
    const b = await add('desk');
    const email = 'guest@example.com';
    const profile = 'https://www.linkedin.com/in/example-guest';
    const phone = '+13125550123';
    const id = 'ho_00000000-0000-0000-0000-000000000001';
    await a.db.run(insert, ['phone:+1 (312) 555-0123', 'public', 'Older', before]);
    await a.db.run(insert, [`email:${email}`, 'role', 'Screened', before]);
    await a.db.run(insert, [`profile:${profile}`, 'public', 'Waiting', after]);
    await b.db.run(
      `INSERT INTO handovers (id, source, contact_key, person_phone, thread_json, asked_for, status, created_at, updated_at)
       VALUES (?, 'desk', ?, ?, '[]', 'Intro', 'waiting', ?, ?)`,
      [id, `phone:${phone}`, phone, after, after],
    );
    await b.db.run(
      `INSERT INTO contact_levels (contact_key, person_name, level, reason, handover_id, updated_at)
       VALUES (?, 'Guest', 'role', 'Reviewed', ?, ?)`,
      [`phone:${phone}`, id, after],
    );
    for (const row of newerFirst ? [b, a] : [a, b]) {
      const file = await stores.get(row.slug);
      expect(
        await file.all("SELECT name FROM sqlite_master WHERE name LIKE '%contact_levels%' OR name LIKE '%handovers%'"),
      ).toEqual([]);
    }
    const contactId = contactIdFor(salt, 'phone', phone);
    const rows = () => install.all('SELECT * FROM contact_levels ORDER BY reason');
    expect(await rows()).toMatchObject([
      {
        contact_id: contactId,
        person_name: 'Guest',
        level: 'role',
        reason: 'Reviewed',
        handover_id: id,
        updated_at: after,
      },
      { contact_id: contactIdFor(salt, 'email', email), level: 'role', reason: 'Screened' },
      { contact_id: deriveContactId(salt, 'linkedin', profile), level: 'public', reason: 'Waiting' },
    ]);
    expect(await install.all('SELECT * FROM handovers')).toMatchObject([
      { id, receptionist_id: b.id, contact_id: contactId, person_phone: phone, asked_for: 'Intro' },
    ]);
    const migrated = await rows();
    await stores.closeAll();
    await stores.loadAll();
    expect(await rows()).toEqual(migrated);
    await install.forgetContacts([contactId]);
    expect(await rows()).toHaveLength(2);
    expect(await install.all('SELECT * FROM handovers')).toEqual([]);
  });

  it('preserves punctuation-only legacy phone entries without blocking the upgrade', async () => {
    const { add, stores, install } = await oldHome();
    const a = await add('studio');
    await a.db.run(insert, ['phone:---', 'public', 'Incomplete', before]);
    await stores.get(a.slug);
    expect(await install.all('SELECT contact_id, reason FROM contact_levels')).toEqual([
      { contact_id: expect.stringMatching(/^ct_[a-f0-9]{24}$/), reason: 'Incomplete' },
    ]);
  });

  it('resumes after a failure between the install commit and source cleanup without replaying the transfer', async () => {
    const { add, stores, install } = await oldHome();
    const a = await add('studio');
    await a.db.run(insert, ['email:guest@example.com', 'public', 'Older', before]);
    // Make SQLite refuse to drop the source table after the install commit.
    await a.db.exec(`CREATE TABLE blocker (ref TEXT REFERENCES contact_levels(contact_key));
                     INSERT INTO blocker VALUES ('email:guest@example.com');`);
    await expect(stores.get(a.slug)).rejects.toThrow(/FOREIGN KEY/);
    expect(await a.db.all('SELECT reason FROM legacy_contact_levels')).toEqual([{ reason: 'Older' }]);
    await install.run("UPDATE contact_levels SET reason = 'Newer'");
    await a.db.exec('DROP TABLE blocker');
    await stores.get(a.slug);
    expect(await install.all('SELECT reason FROM contact_levels')).toEqual([{ reason: 'Newer' }]);
    expect(await a.db.get("SELECT 1 FROM sqlite_master WHERE name = 'legacy_contact_levels'")).toBeUndefined();
  });
});
