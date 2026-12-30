// Re-keys a receptionist's database from its pre-D58 per-receptionist contact salt to the
// install-wide contact salt (s8-install-contact-identity).
// - Creates a 0600 backup before making any change (when `dbPath` is given).
// - Re-derives every contact id that can be derived from a stored raw value (`kg_node_keys`,
//   `kg_nodes`, organisation node ids, `calls`, `messages`, `contact_links`, `booking_requests`,
//   `memory_conversations` + FTS, `conversation_vectors`, `adapter_kv`, `call_events`, `audit_log`).
// - Rows that cannot be re-derived (such as anonymous calls) keep their old id; known old->new
//   pairs are recorded in `old_contact_ids` so history and forget still find them.
// - Idempotent and resumable: a second run on a migrated file changes nothing.
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync } from 'node:fs';
import { contactIdFor } from '../knowledge/contact-id.js';
import { CONTACT_SALT_KEY } from './contact-salt.js';
import type { Store } from './sqlite.js';

export const MIGRATED_MARKER_KEY = 'contact_salt_migrated_to';

export interface MigrateContactIdsOptions {
  /** Open receptionist Store (already migrated to include `old_contact_ids`). */
  store: Store;
  /** The install-wide contact salt from `instance.db`. */
  installSalt: string;
  /** Path to `cardea.db`; when provided, a backup is written before any change. */
  dbPath?: string;
  /** Optional clock for deterministic timestamps. */
  now?: () => Date;
}

export interface MigrateContactIdsCounts {
  kgNodeKeys: number;
  kgNodes: number;
  organisations: number;
  calls: number;
  messages: number;
  contactLinks: number;
  bookingRequests: number;
  memoryConversations: number;
  conversationVectors: number;
  adapterKv: number;
  callEvents: number;
  auditLog: number;
  oldContactIdsRecorded: number;
  unmappedCalls: number;
}

export interface MigrateContactIdsResult {
  alreadyMigrated: boolean;
  backupPath?: string;
  counts: MigrateContactIdsCounts;
}

function zeroCounts(): MigrateContactIdsCounts {
  return {
    kgNodeKeys: 0,
    kgNodes: 0,
    organisations: 0,
    calls: 0,
    messages: 0,
    contactLinks: 0,
    bookingRequests: 0,
    memoryConversations: 0,
    conversationVectors: 0,
    adapterKv: 0,
    callEvents: 0,
    auditLog: 0,
    oldContactIdsRecorded: 0,
    unmappedCalls: 0,
  };
}

function saltFingerprint(salt: string): string {
  return createHash('sha256').update(salt, 'utf8').digest('hex');
}

function orgNodeId(salt: string, name: string, domain: string | undefined): string {
  return `org-${createHash('sha256')
    .update(`${salt}:${(domain ?? name).trim().toLowerCase()}`, 'utf8')
    .digest('hex')
    .slice(0, 24)}`;
}

async function hasTable(store: Store, name: string): Promise<boolean> {
  const row = await store.get("select 1 as found from sqlite_master where type = 'table' and name = ?", [name]);
  return row !== undefined;
}

function replaceAllIds(text: string, oldToNew: ReadonlyMap<string, string>): string {
  let out = text;
  for (const [oldId, newId] of oldToNew) {
    if (out.includes(oldId)) {
      out = out.split(oldId).join(newId);
    }
  }
  return out;
}

/**
 * Migrates one receptionist database from its per-receptionist contact salt to `installSalt`.
 * Safe to call repeatedly: if already migrated to `installSalt`, returns `alreadyMigrated: true`
 * with all zero counts and makes no writes or backups.
 */
export async function migrateContactIds(opts: MigrateContactIdsOptions): Promise<MigrateContactIdsResult> {
  const { store, installSalt, dbPath } = opts;
  const now = (opts.now ?? (() => new Date()))().toISOString();
  const targetFingerprint = saltFingerprint(installSalt);

  const marker = await store.get<{ value: string }>('select value from meta where key = ?', [MIGRATED_MARKER_KEY]);
  if (marker?.value === targetFingerprint) {
    return { alreadyMigrated: true, counts: zeroCounts() };
  }

  let backupPath: string | undefined;
  if (dbPath !== undefined && existsSync(dbPath)) {
    const candidate = `${dbPath}.pre-contact-salt.bak`;
    if (!existsSync(candidate)) {
      copyFileSync(dbPath, candidate);
      chmodSync(candidate, 0o600);
    }
    backupPath = candidate;
  }

  const oldSaltRow = await store.get<{ value: string }>('select value from meta where key = ?', [CONTACT_SALT_KEY]);
  const oldSalt = oldSaltRow?.value;

  const counts = zeroCounts();

  await store.transaction(async (tx) => {
    const oldToNew = new Map<string, string>();
    const newIds = new Set<string>();

    // Seed from any previously recorded mappings (supports resume).
    if (await hasTable(tx, 'old_contact_ids')) {
      const existing = await tx.all<{ old_contact_id: string; new_contact_id: string }>(
        'select old_contact_id, new_contact_id from old_contact_ids',
      );
      for (const row of existing) {
        oldToNew.set(row.old_contact_id, row.new_contact_id);
        newIds.add(row.new_contact_id);
      }
    }

    // 1. Re-derive contact ids from `kg_node_keys` (raw phone / email values).
    if (await hasTable(tx, 'kg_node_keys')) {
      const keys = await tx.all<{
        node_id: string;
        kind: string;
        value: string;
        normalised: string;
        contact_id: string | null;
      }>('select node_id, kind, value, normalised, contact_id from kg_node_keys');

      for (const row of keys) {
        if (row.kind !== 'phone' && row.kind !== 'email') continue;
        if (row.value.trim().length === 0) continue;
        let newId: string;
        try {
          newId = contactIdFor(installSalt, row.kind, row.value);
        } catch {
          continue;
        }
        newIds.add(newId);
        if (row.contact_id !== null && row.contact_id !== newId) {
          oldToNew.set(row.contact_id, newId);
        }
        if (oldSalt !== undefined && oldSalt !== installSalt) {
          try {
            const oldDerived = contactIdFor(oldSalt, row.kind, row.value);
            if (oldDerived !== newId) oldToNew.set(oldDerived, newId);
          } catch {
            // Ignore values that fail normalisation under the old salt.
          }
        }
        if (row.contact_id !== newId) {
          const res = await tx.run(
            'update kg_node_keys set contact_id = ? where node_id = ? and kind = ? and normalised = ?',
            [newId, row.node_id, row.kind, row.normalised],
          );
          counts.kgNodeKeys += res.changes;
        }
      }
    }

    // Record all discovered old -> new pairs in `old_contact_ids`.
    if (await hasTable(tx, 'old_contact_ids')) {
      for (const [oldId, newId] of oldToNew) {
        if (oldId === newId) continue;
        const res = await tx.run(
          'insert into old_contact_ids (old_contact_id, new_contact_id, migrated_at) values (?, ?, ?) on conflict (old_contact_id) do nothing',
          [oldId, newId, now],
        );
        counts.oldContactIdsRecorded += res.changes;
      }
    }

    // 2. Update `kg_nodes.contact_id` and re-derive organisation node ids.
    if (await hasTable(tx, 'kg_nodes')) {
      for (const [oldId, newId] of oldToNew) {
        const res = await tx.run('update kg_nodes set contact_id = ? where contact_id = ?', [newId, oldId]);
        counts.kgNodes += res.changes;
      }

      const orgs = await tx.all<{ id: string; title: string; props_json: string }>(
        "select id, title, props_json from kg_nodes where kind in ('organization', 'organisation')",
      );
      for (const org of orgs) {
        let domain: string | undefined;
        try {
          const props = JSON.parse(org.props_json) as Record<string, unknown>;
          if (typeof props.domain === 'string' && props.domain.trim().length > 0) {
            domain = props.domain;
          }
        } catch {
          // Use title alone if props_json is not valid JSON.
        }
        const newOrgId = orgNodeId(installSalt, org.title, domain);
        if (newOrgId === org.id) continue;
        const collision = await tx.get('select 1 as found from kg_nodes where id = ?', [newOrgId]);
        if (collision !== undefined) continue;
        await tx.run('update kg_nodes set id = ? where id = ?', [newOrgId, org.id]);
        if (await hasTable(tx, 'kg_node_keys')) {
          await tx.run('update kg_node_keys set node_id = ? where node_id = ?', [newOrgId, org.id]);
        }
        if (await hasTable(tx, 'kg_edges')) {
          await tx.run('update kg_edges set from_id = ? where from_id = ?', [newOrgId, org.id]);
          await tx.run('update kg_edges set to_id = ? where to_id = ?', [newOrgId, org.id]);
        }
        if (await hasTable(tx, 'kg_fts')) {
          await tx.run('update kg_fts set node_id = ? where node_id = ?', [newOrgId, org.id]);
        }
        counts.organisations++;
      }
    }

    // 3. Update `calls.contact_id` and count unmapped calls (e.g. anonymous calls).
    if (await hasTable(tx, 'calls')) {
      for (const [oldId, newId] of oldToNew) {
        const res = await tx.run('update calls set contact_id = ? where contact_id = ?', [newId, oldId]);
        counts.calls += res.changes;
      }
      const allCalls = await tx.all<{ contact_id: string }>('select contact_id from calls');
      for (const row of allCalls) {
        if (!newIds.has(row.contact_id)) counts.unmappedCalls++;
      }
    }

    // 4. Update `messages.contact_id`.
    if (await hasTable(tx, 'messages')) {
      for (const [oldId, newId] of oldToNew) {
        const res = await tx.run('update messages set contact_id = ? where contact_id = ?', [newId, oldId]);
        counts.messages += res.changes;
      }
    }

    // 5. Update `contact_links`.
    if (await hasTable(tx, 'contact_links')) {
      const links = await tx.all<{
        alias_contact_id: string;
        contact_id: string;
        alias_kind: string;
        linked_by: string;
        approval_id: string | null;
        created_at: string;
      }>('select alias_contact_id, contact_id, alias_kind, linked_by, approval_id, created_at from contact_links');
      for (const link of links) {
        const newAlias = oldToNew.get(link.alias_contact_id) ?? link.alias_contact_id;
        const newContact = oldToNew.get(link.contact_id) ?? link.contact_id;
        if (newAlias === link.alias_contact_id && newContact === link.contact_id) continue;
        await tx.run('delete from contact_links where alias_contact_id = ?', [link.alias_contact_id]);
        if (newAlias !== newContact) {
          await tx.run(
            'insert or replace into contact_links (alias_contact_id, contact_id, alias_kind, linked_by, approval_id, created_at) values (?, ?, ?, ?, ?, ?)',
            [newAlias, newContact, link.alias_kind, link.linked_by, link.approval_id, link.created_at],
          );
        }
        counts.contactLinks++;
      }
    }

    // 6. Update `booking_requests.contact_id`.
    if (await hasTable(tx, 'booking_requests')) {
      for (const [oldId, newId] of oldToNew) {
        const res = await tx.run('update booking_requests set contact_id = ? where contact_id = ?', [newId, oldId]);
        counts.bookingRequests += res.changes;
      }
    }

    // 7. Update `memory_conversations` and `memory_conversations_fts`.
    if (await hasTable(tx, 'memory_conversations')) {
      const hasFts = await hasTable(tx, 'memory_conversations_fts');
      for (const [oldId, newId] of oldToNew) {
        const res = await tx.run('update memory_conversations set contact_id = ? where contact_id = ?', [newId, oldId]);
        if (res.changes > 0) {
          counts.memoryConversations += res.changes;
          if (hasFts) {
            await tx.run('delete from memory_conversations_fts where contact_id = ?', [oldId]);
            const rows = await tx.all<{ id: string; contact_id: string; text: string }>(
              'select id, contact_id, text from memory_conversations where contact_id = ?',
              [newId],
            );
            await tx.run('delete from memory_conversations_fts where contact_id = ?', [newId]);
            for (const row of rows) {
              await tx.run('insert into memory_conversations_fts (id, contact_id, text) values (?, ?, ?)', [
                row.id,
                row.contact_id,
                row.text,
              ]);
            }
          }
        }
      }
    }

    // 8. Update `conversation_vectors.contact_id`.
    if (await hasTable(tx, 'conversation_vectors')) {
      for (const [oldId, newId] of oldToNew) {
        const res = await tx.run('update conversation_vectors set contact_id = ? where contact_id = ?', [newId, oldId]);
        counts.conversationVectors += res.changes;
      }
    }

    // 9. Update `adapter_kv` keys and values containing old contact ids.
    if ((await hasTable(tx, 'adapter_kv')) && oldToNew.size > 0) {
      const kvRows = await tx.all<{ key: string; value: string }>('select key, value from adapter_kv');
      for (const row of kvRows) {
        const newKey = replaceAllIds(row.key, oldToNew);
        const newValue = replaceAllIds(row.value, oldToNew);
        if (newKey === row.key && newValue === row.value) continue;
        await tx.run('delete from adapter_kv where key = ?', [row.key]);
        await tx.run(
          'insert into adapter_kv (key, value) values (?, ?) on conflict (key) do update set value = excluded.value',
          [newKey, newValue],
        );
        counts.adapterKv++;
      }
    }

    // 10. Update `call_events.data_json`.
    if ((await hasTable(tx, 'call_events')) && oldToNew.size > 0) {
      const eventRows = await tx.all<{ call_id: string; seq: number; data_json: string }>(
        'select call_id, seq, data_json from call_events',
      );
      for (const row of eventRows) {
        const nextData = replaceAllIds(row.data_json, oldToNew);
        if (nextData === row.data_json) continue;
        await tx.run('update call_events set data_json = ? where call_id = ? and seq = ?', [
          nextData,
          row.call_id,
          row.seq,
        ]);
        counts.callEvents++;
      }
    }

    // 11. Update `audit_log.contact_id` and `audit_log.subject_id`.
    if (await hasTable(tx, 'audit_log')) {
      for (const [oldId, newId] of oldToNew) {
        const r1 = await tx.run('update audit_log set contact_id = ? where contact_id = ?', [newId, oldId]);
        const r2 = await tx.run('update audit_log set subject_id = ? where subject_id = ?', [newId, oldId]);
        counts.auditLog += r1.changes + r2.changes;
      }
    }

    // 12. The record of what was heard and what left, and which addresses were given together.
    if (await hasTable(tx, 'message_record')) {
      for (const [oldId, newId] of oldToNew) {
        await tx.run('update message_record set contact_id = ? where contact_id = ?', [newId, oldId]);
        await tx.run('update or replace address_ties set contact_id = ? where contact_id = ?', [newId, oldId]);
        await tx.run('update or replace address_ties set other_id = ? where other_id = ?', [newId, oldId]);
      }
    }
    // What was read of a mailbox is read again.
    for (const table of ['mail_seen', 'mail_looks'])
      if (await hasTable(tx, table)) await tx.run(`delete from ${table}`);

    // 13. Mark migration complete and remove the obsolete per-receptionist salt.
    await tx.run('insert into meta (key, value) values (?, ?) on conflict (key) do update set value = excluded.value', [
      MIGRATED_MARKER_KEY,
      targetFingerprint,
    ]);
    await tx.run('delete from meta where key = ?', [CONTACT_SALT_KEY]);
  });

  return {
    alreadyMigrated: false,
    ...(backupPath !== undefined ? { backupPath } : {}),
    counts,
  };
}
