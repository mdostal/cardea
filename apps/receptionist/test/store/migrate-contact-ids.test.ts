// S8.03 & S8.04: Migrating a receptionist database from a per-receptionist salt to the install salt.
// - S8.03: calls, cards, links and bookings are re-keyed, counts are reported, backup is written,
//   unmapped calls stay visible, and cards/calls are found under the new ids.
// - S8.04: running the migration a second time changes nothing.
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { contactIdFor } from '../../src/knowledge/contact-id.js';
import { CONTACT_SALT_KEY } from '../../src/store/contact-salt.js';
import { migrate } from '../../src/store/migrate.js';
import { migrateContactIds } from '../../src/store/migrate-contact-ids.js';
import { RECEPTIONIST_APPLICATION_ID, RECEPTIONIST_MIGRATIONS } from '../../src/store/receptionist-store.js';
import { openStore } from '../../src/store/sqlite.js';

const OLD_SALT = 'old-receptionist-salt-0001';
const INSTALL_SALT = 'new-install-salt-9999';
const CALLER_PHONE = '+13035550156';
const ANON_OLD_ID = 'ct_00000000000000000000anon';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function seedLegacyReceptionistDb(dbPath: string): Promise<{ oldContactId: string; newContactId: string }> {
  const store = await openStore(dbPath, { applicationId: RECEPTIONIST_APPLICATION_ID });
  try {
    await migrate(store, RECEPTIONIST_MIGRATIONS);
    const oldContactId = contactIdFor(OLD_SALT, 'phone', CALLER_PHONE);
    const newContactId = contactIdFor(INSTALL_SALT, 'phone', CALLER_PHONE);
    const now = '2026-12-15T10:00:00.000Z';

    await store.run('insert into meta (key, value) values (?, ?)', [CONTACT_SALT_KEY, OLD_SALT]);
    await store.run(
      `insert into kg_nodes (id, kind, title, props_json, visibility, provenance, contact_id, created_at, updated_at)
       values ('person-1', 'person', 'Alex Example', '{}', 'private', 'operator', ?, ?, ?)`,
      [oldContactId, now, now],
    );
    await store.run(
      `insert into kg_node_keys (node_id, kind, value, normalised, contact_id)
       values ('person-1', 'phone', ?, ?, ?)`,
      [CALLER_PHONE, CALLER_PHONE, oldContactId],
    );
    await store.run(
      `insert into calls (id, contact_id, started_at, ended_at, channel_id, runtime_id, model_id, rules_hash, outcome_kind, outcome_json, counters_json, recording_state, summary)
       values ('call-1', ?, ?, ?, 'channel.phone-twilio', 'voice.livekit', 'llm.openai', 'hash1', 'message_taken', '{}', '{}', 'off', 'Asked for callback')`,
      [oldContactId, now, now],
    );
    await store.run(
      `insert into calls (id, contact_id, started_at, ended_at, channel_id, runtime_id, model_id, rules_hash, outcome_kind, outcome_json, counters_json, recording_state, summary)
       values ('call-anon', ?, ?, ?, 'channel.phone-twilio', 'voice.livekit', 'llm.openai', 'hash1', 'message_taken', '{}', '{}', 'off', 'Anonymous caller')`,
      [ANON_OLD_ID, now, now],
    );
    await store.run(
      `insert into contact_links (alias_contact_id, contact_id, alias_kind, linked_by, created_at)
       values ('ct_11111111111111111111chat', ?, 'slack', 'operator', ?)`,
      [oldContactId, now],
    );
    await store.run(
      `insert into booking_requests (id, contact_id, event_type_id, slot_start, state, attendee_name, attendee_time_zone, created_at, updated_at)
       values ('bk-1', ?, 'intro-15', ?, 'pending', 'Alex Example', 'UTC', ?, ?)`,
      [oldContactId, now, now, now],
    );
    await store.run(`insert into adapter_kv (key, value) values (?, ?)`, [
      `memory.builtin/e:${JSON.stringify([oldContactId, 'card'])}`,
      JSON.stringify({ contactId: oldContactId, lines: ['Prefers email'] }),
    ]);
    return { oldContactId, newContactId };
  } finally {
    await store.close();
  }
}

describe('migrateContactIds (S8.03, S8.04)', () => {
  it('S8.03: migrates calls, cards, links and bookings, reports counts, creates backup, keeps anonymous history', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cardea-s8-03-'));
    dirs.push(dir);
    const dbPath = join(dir, 'cardea.db');
    const { oldContactId, newContactId } = await seedLegacyReceptionistDb(dbPath);
    expect(oldContactId).not.toBe(newContactId);

    const store = await openStore(dbPath, { applicationId: RECEPTIONIST_APPLICATION_ID });
    try {
      const result = await migrateContactIds({ store, installSalt: INSTALL_SALT, dbPath });
      expect(result.alreadyMigrated).toBe(false);
      expect(result.backupPath).toBeDefined();
      expect(existsSync(result.backupPath as string)).toBe(true);
      expect(result.counts.kgNodeKeys).toBe(1);
      expect(result.counts.kgNodes).toBe(1);
      expect(result.counts.calls).toBe(1);
      expect(result.counts.unmappedCalls).toBe(1);
      expect(result.counts.contactLinks).toBe(1);
      expect(result.counts.bookingRequests).toBe(1);
      expect(result.counts.adapterKv).toBe(1);
      expect(result.counts.oldContactIdsRecorded).toBe(1);

      // History still shows both calls: the known caller under newContactId, anonymous under ANON_OLD_ID.
      const calls = await store.all<{ id: string; contact_id: string }>('select id, contact_id from calls order by id');
      expect(calls).toEqual([
        { id: 'call-1', contact_id: newContactId },
        { id: 'call-anon', contact_id: ANON_OLD_ID },
      ]);

      // Card in adapter_kv is found under the new contact id.
      const cardRow = await store.get<{ value: string }>('select value from adapter_kv where key = ?', [
        `memory.builtin/e:${JSON.stringify([newContactId, 'card'])}`,
      ]);
      expect(cardRow).toBeDefined();
      expect(JSON.parse(cardRow?.value ?? '{}')).toMatchObject({ contactId: newContactId });

      // Old -> new mapping is recorded in old_contact_ids.
      const mapping = await store.get<{ new_contact_id: string }>(
        'select new_contact_id from old_contact_ids where old_contact_id = ?',
        [oldContactId],
      );
      expect(mapping?.new_contact_id).toBe(newContactId);
    } finally {
      await store.close();
    }
  });

  it('S8.04: running migration a second time on a migrated file changes nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cardea-s8-04-'));
    dirs.push(dir);
    const dbPath = join(dir, 'cardea.db');
    await seedLegacyReceptionistDb(dbPath);

    const store = await openStore(dbPath, { applicationId: RECEPTIONIST_APPLICATION_ID });
    try {
      const first = await migrateContactIds({ store, installSalt: INSTALL_SALT, dbPath });
      expect(first.alreadyMigrated).toBe(false);

      const second = await migrateContactIds({ store, installSalt: INSTALL_SALT, dbPath });
      expect(second.alreadyMigrated).toBe(true);
      expect(second.backupPath).toBeUndefined();
      expect(Object.values(second.counts).every((n) => n === 0)).toBe(true);
    } finally {
      await store.close();
    }
  });
});
