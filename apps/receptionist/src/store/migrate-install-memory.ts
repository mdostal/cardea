// One-time idempotent migration of caller cards, `last_call`, `memory_conversations`,
// `conversation_index` and `conversation_vectors` from a receptionist's `cardea.db` into
// `<home>/install/memory.db` (D58, S8-02).
// When one caller has cards at two receptionists, their lines are merged and each keeps its
// source receptionist id.
import { CARD_KEY, mergeCards, readCard } from '../calls/card.js';
import { LAST_CALL_KEY } from '../calls/memory-writer.js';
import type { InstallMemoryStore } from './install-memory-store.js';
import type { Store } from './sqlite.js';

export interface MigrateInstallMemoryResult {
  readonly migrated: boolean;
  readonly cards: number;
  readonly conversations: number;
  readonly vectors: number;
}

const MEMORY_PREFIX = 'memory.builtin/';

function markerKey(receptionistId: string): string {
  return `migrated_install_memory:${receptionistId}`;
}

async function hasTable(store: Store, name: string): Promise<boolean> {
  const row = await store.get("select 1 as found from sqlite_master where type = 'table' and name = ?", [name]);
  return row !== undefined;
}

function parseEnvelope(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

async function trackContactKey(tx: Store, contactId: string, key: string): Promise<void> {
  const indexKey = `${MEMORY_PREFIX}c:${contactId}`;
  const row = await tx.get<{ value: string }>('select value from adapter_kv where key = ?', [indexKey]);
  let list: string[] = [];
  if (row !== undefined) {
    try {
      const parsed: unknown = JSON.parse(row.value);
      if (Array.isArray(parsed)) list = parsed.filter((k): k is string => typeof k === 'string');
    } catch {
      list = [];
    }
  }
  if (!list.includes(key)) {
    await tx.run(
      'insert into adapter_kv (key, value) values (?, ?) on conflict (key) do update set value = excluded.value',
      [indexKey, JSON.stringify([...list, key])],
    );
  }
}

/**
 * Moves existing caller cards and memory rows from one receptionist's `store` into `installMemory`.
 * Safe to call on every open: runs once per receptionist and records a marker in `installMemory.meta`.
 */
export async function migrateToInstallMemory(input: {
  store: Store;
  installMemory: InstallMemoryStore;
  receptionistId: string;
}): Promise<MigrateInstallMemoryResult> {
  const { store, installMemory, receptionistId } = input;
  const marker = markerKey(receptionistId);
  const done = await installMemory.get<{ value: string }>('select value from meta where key = ?', [marker]);
  if (done !== undefined) return { migrated: false, cards: 0, conversations: 0, vectors: 0 };

  const kvRows = (await hasTable(store, 'adapter_kv'))
    ? await store.all<{ key: string; value: string }>(
        `select key, value from adapter_kv where key like '${MEMORY_PREFIX}e:[%'`,
      )
    : [];

  const convRows = (await hasTable(store, 'memory_conversations'))
    ? await store.all<{
        conversation_id: string;
        contact_id: string;
        day: string;
        started_at: string;
        channel: string;
        text: string;
        indexed_at: string;
      }>('select conversation_id, contact_id, day, started_at, channel, text, indexed_at from memory_conversations')
    : [];

  const indexRows = (await hasTable(store, 'conversation_index'))
    ? await store.all<{ call_id: string }>('select call_id from conversation_index')
    : [];

  const vectorRows = (await hasTable(store, 'conversation_vectors'))
    ? await store.all<{
        call_id: string;
        passage_idx: number;
        contact_id: string;
        day: string;
        model: string;
        passage: string;
        vector: Uint8Array;
      }>('select call_id, passage_idx, contact_id, day, model, passage, vector from conversation_vectors')
    : [];

  let cards = 0;
  let conversations = 0;
  let vectors = 0;

  await installMemory.transaction(async (tx) => {
    for (const row of kvRows) {
      const slotJson = row.key.slice(`${MEMORY_PREFIX}e:`.length);
      let contactId: unknown;
      let key: unknown;
      try {
        [contactId, key] = JSON.parse(slotJson) as [unknown, unknown];
      } catch {
        continue;
      }
      if (typeof contactId !== 'string' || contactId.length === 0) continue;
      if (key !== CARD_KEY && key !== LAST_CALL_KEY) continue;

      const env = parseEnvelope(row.value);
      if (env === undefined || !('value' in env)) continue;

      if (key === CARD_KEY) {
        const incoming = readCard(env.value);
        if (incoming === undefined) continue;
        const existingRow = await tx.get<{ value: string }>('select value from adapter_kv where key = ?', [row.key]);
        const existingEnv = existingRow !== undefined ? parseEnvelope(existingRow.value) : undefined;
        const existingCard = existingEnv !== undefined ? readCard(existingEnv.value) : undefined;
        const merged =
          existingCard !== undefined
            ? mergeCards([
                {
                  receptionistId:
                    typeof existingEnv?.sourceReceptionistId === 'string'
                      ? existingEnv.sourceReceptionistId
                      : receptionistId,
                  card: existingCard,
                },
                { receptionistId, card: incoming },
              ])
            : mergeCards([{ receptionistId, card: incoming }]);
        await tx.run(
          'insert into adapter_kv (key, value) values (?, ?) on conflict (key) do update set value = excluded.value',
          [
            row.key,
            JSON.stringify({
              ...env,
              value: merged,
              sourceReceptionistId: receptionistId,
            }),
          ],
        );
        await trackContactKey(tx, contactId, CARD_KEY);
        cards++;
      } else if (key === LAST_CALL_KEY) {
        const existingRow = await tx.get<{ value: string }>('select value from adapter_kv where key = ?', [row.key]);
        if (existingRow === undefined) {
          await tx.run(
            'insert into adapter_kv (key, value) values (?, ?) on conflict (key) do update set value = excluded.value',
            [row.key, JSON.stringify({ ...env, sourceReceptionistId: receptionistId })],
          );
          await trackContactKey(tx, contactId, LAST_CALL_KEY);
        }
      }
    }

    for (const c of convRows) {
      const res = await tx.run(
        `insert into memory_conversations
           (conversation_id, contact_id, source_receptionist_id, day, started_at, channel, text, indexed_at)
         values (?, ?, ?, ?, ?, ?, ?, ?)
         on conflict (conversation_id) do nothing`,
        [c.conversation_id, c.contact_id, receptionistId, c.day, c.started_at, c.channel, c.text, c.indexed_at],
      );
      if (res.changes > 0) {
        await tx.run(
          'insert into memory_conversations_fts (conversation_id, contact_id, day, body) values (?, ?, ?, ?)',
          [c.conversation_id, c.contact_id, c.day, c.text],
        );
        conversations++;
      }
    }

    for (const idx of indexRows) {
      await tx.run(
        `insert into conversation_index (call_id, contact_id, source_receptionist_id)
         values (?, '', ?)
         on conflict (call_id) do nothing`,
        [idx.call_id, receptionistId],
      );
    }

    for (const v of vectorRows) {
      const res = await tx.run(
        `insert into conversation_vectors
           (call_id, passage_idx, contact_id, source_receptionist_id, day, model, passage, vector)
         values (?, ?, ?, ?, ?, ?, ?, ?)
         on conflict (call_id, passage_idx) do nothing`,
        [v.call_id, v.passage_idx, v.contact_id, receptionistId, v.day, v.model, v.passage, v.vector],
      );
      if (res.changes > 0) vectors++;
    }

    await tx.run('insert into meta (key, value) values (?, ?) on conflict (key) do nothing', [
      marker,
      new Date().toISOString(),
    ]);
  });

  return { migrated: true, cards, conversations, vectors };
}
