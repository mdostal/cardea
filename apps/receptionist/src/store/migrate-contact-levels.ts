// The two databases cannot be attached. Commit the install copy (including a retry
// marker) before removing either source table, with the receptionist file locked.
import { deriveContactId } from '../contracts/contact.js';
import { handoverContactId } from '../handover/identity.js';
import type { Store } from './sqlite.js';

function legacyId(salt: string, key: string): string {
  const split = key.indexOf(':');
  const kind = key.slice(0, split);
  if (kind !== 'email' && kind !== 'phone' && kind !== 'profile') {
    throw new Error('Unknown legacy contact key kind.');
  }
  const value = key.slice(split + 1);
  // The old phone validator accepted punctuation alone. Preserve such records
  // without attributing them to a real caller or blocking the whole upgrade.
  if (kind === 'phone' && !/[0-9]/.test(value)) return deriveContactId(salt, 'local', `legacy:${key}`);
  return handoverContactId(salt, { [kind]: value });
}

interface LegacyLevel {
  contact_key: string;
  person_name: string;
  level: string;
  reason: string;
  handover_id: string | null;
  updated_at: string;
}

interface LegacyHandover {
  contact_key: string;
  id: string;
  source: string;
  person_name: string;
  person_email: string | null;
  person_phone: string | null;
  person_profile: string | null;
  thread_json: string;
  asked_for: string;
  status: string;
  outcome: string | null;
  outcome_reason: string | null;
  created_at: string;
  updated_at: string;
}

const pending = (store: Store) =>
  store.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'legacy_contact_levels'");

export async function migrateContactLevels(store: Store, install: Store, receptionistId: string, salt: string) {
  if (!(await pending(store))) return;
  await store.transaction(async (local) => {
    if (!(await pending(local))) return;
    const marker = `migrated_contact_levels:${receptionistId}`;
    await install.transaction(async (tx) => {
      if (await tx.get('SELECT 1 FROM meta WHERE key = ?', [marker])) return;
      for (const h of await local.all<LegacyHandover>('SELECT * FROM legacy_handovers')) {
        await tx.run(
          `INSERT INTO handovers
           (id, receptionist_id, source, contact_id, person_name, person_email, person_phone, person_profile,
            thread_json, asked_for, status, outcome, outcome_reason, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            h.id,
            receptionistId,
            h.source,
            legacyId(salt, h.contact_key),
            h.person_name,
            h.person_email,
            h.person_phone,
            h.person_profile,
            h.thread_json,
            h.asked_for,
            h.status,
            h.outcome,
            h.outcome_reason,
            h.created_at,
            h.updated_at,
          ],
        );
      }
      // The latest decision wins, independent of file open order. Break exact ties
      // by stable receptionist id, then by key for equivalent spellings in one file.
      for (const row of await local.all<LegacyLevel>('SELECT * FROM legacy_contact_levels ORDER BY contact_key')) {
        await tx.run(
          `INSERT INTO contact_levels
             (contact_id, source_receptionist_id, person_name, level, reason, handover_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(contact_id) DO UPDATE SET
             source_receptionist_id = excluded.source_receptionist_id,
             person_name = excluded.person_name, level = excluded.level, reason = excluded.reason,
             handover_id = excluded.handover_id, updated_at = excluded.updated_at
           WHERE (excluded.updated_at, excluded.source_receptionist_id) >
                 (contact_levels.updated_at, contact_levels.source_receptionist_id)`,
          [
            legacyId(salt, row.contact_key),
            receptionistId,
            row.person_name,
            row.level,
            row.reason,
            row.handover_id,
            row.updated_at,
          ],
        );
      }
      await tx.run('INSERT INTO meta (key, value) VALUES (?, ?)', [marker, new Date().toISOString()]);
    });
    await local.exec('DROP TABLE legacy_contact_levels; DROP TABLE legacy_handovers;');
  });
}
