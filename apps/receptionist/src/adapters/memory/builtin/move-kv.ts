// One-time data move of `memory.builtin` key-value records from `adapter_kv` into the SQLite
// knowledge graph (M5.11, plan section 4.3). Runs once on first open after migration 0008, leaves
// the old `adapter_kv` rows in place for one release, and writes a marker row so subsequent opens
// change nothing.
import { createHash } from 'node:crypto';
import type { MemoryProvenance } from '@cardea/conversation';
import { type GraphStorage, KNOWLEDGE_ID_PATTERN, PublicEntrySchema } from '@cardea/conversation/public';
import type { Store } from '../../../store/sqlite.js';

function readProvenance(stored: unknown): MemoryProvenance {
  return stored === 'operator' || stored === 'transcript' || stored === 'summary' ? stored : 'external';
}

export const KV_MOVE_MARKER_KEY = 'memory.builtin/kv-migrated-v1';
const ENTRY_PREFIX = 'memory.builtin/e:';

export interface MoveKvResult {
  readonly moved: boolean;
  readonly interactions: number;
  readonly publicEntries: number;
}

function safeNodeId(prefix: string, raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const candidate = `${prefix}-${cleaned}`;
  if (KNOWLEDGE_ID_PATTERN.test(candidate)) return candidate;
  const hash = createHash('sha256').update(`${prefix}:${raw}`, 'utf8').digest('hex').slice(0, 16);
  return `${prefix}-${hash}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Copies existing `memory.builtin` records in `adapter_kv` into `kg_nodes`, `kg_fts`, `kg_public`
 * and `kg_public_fts`. Idempotent: a marker row ensures it runs at most once per database.
 */
export async function moveKvToGraph(db: Store, graphStorage: GraphStorage): Promise<MoveKvResult> {
  const marker = await db.get<{ value: string }>('select value from adapter_kv where key = ?', [KV_MOVE_MARKER_KEY]);
  if (marker !== undefined) {
    return { moved: false, interactions: 0, publicEntries: 0 };
  }

  const rows = await db.all<{ key: string; value: string }>(
    "select key, value from adapter_kv where key like 'memory.builtin/e:%' order by key asc",
  );

  let interactions = 0;
  let publicEntries = 0;
  const now = new Date().toISOString();

  for (const row of rows) {
    let slot: unknown;
    let record: unknown;
    try {
      slot = JSON.parse(row.key.slice(ENTRY_PREFIX.length));
      record = JSON.parse(row.value);
    } catch {
      continue;
    }
    if (!Array.isArray(slot) || slot.length !== 2) continue;
    const [contactId, memKey] = slot as [unknown, unknown];
    if (typeof memKey !== 'string' || !isRecord(record) || !('value' in record)) continue;

    const provenance = readProvenance(record.provenance);

    if (
      typeof contactId === 'string' &&
      contactId.length > 0 &&
      (memKey.startsWith('call/') || memKey === 'last_call')
    ) {
      const val = record.value;
      const callId = isRecord(val) && typeof val.callId === 'string' ? val.callId : undefined;
      const endedAt = isRecord(val) && typeof val.endedAt === 'string' ? val.endedAt : now;
      const outcome = isRecord(val) && typeof val.outcome === 'string' ? val.outcome : undefined;
      const summary =
        isRecord(val) && typeof val.summary === 'string'
          ? val.summary
          : typeof val === 'string'
            ? val
            : JSON.stringify(val);

      const nodeId =
        memKey === 'last_call' ? safeNodeId('last-call', contactId) : safeNodeId('call', memKey.slice('call/'.length));

      const title = (memKey === 'last_call' ? 'Last call' : `Call ${callId ?? memKey.slice('call/'.length)}`).slice(
        0,
        200,
      );
      const body = summary.slice(0, 4000);

      await graphStorage.putNode({
        id: nodeId,
        kind: 'interaction',
        title,
        body,
        props: {
          key: memKey,
          ...(callId !== undefined ? { callId } : {}),
          ...(endedAt !== undefined ? { endedAt } : {}),
          ...(outcome !== undefined ? { outcome } : {}),
        },
        visibility: 'private',
        provenance,
        contactId,
        created_at: endedAt,
        updated_at: endedAt,
      });
      await graphStorage.indexText('all', nodeId, title, body);
      interactions++;
      continue;
    }

    if (contactId === null && record.visibility === 'public') {
      const parsedResult = PublicEntrySchema.safeParse(record.value);
      if (!parsedResult.success) continue;
      const parsed = parsedResult.data;

      await graphStorage.putNode({
        id: parsed.id,
        kind: parsed.kind,
        title: parsed.title,
        body: parsed.body,
        props: { key: memKey },
        visibility: 'public',
        provenance,
        created_at: parsed.updated_at,
        updated_at: parsed.updated_at,
      });
      await graphStorage.indexText('all', parsed.id, parsed.title, parsed.body);
      await db.run(
        `insert into kg_public (id, kind, title, body, updated_at)
         values (?, ?, ?, ?, ?)
         on conflict (id) do update set
           kind = excluded.kind,
           title = excluded.title,
           body = excluded.body,
           updated_at = excluded.updated_at`,
        [parsed.id, parsed.kind, parsed.title, parsed.body, parsed.updated_at],
      );
      await graphStorage.indexText('public', parsed.id, parsed.title, parsed.body);
      publicEntries++;
    }
  }

  await db.run('insert into adapter_kv (key, value) values (?, ?) on conflict (key) do nothing', [
    KV_MOVE_MARKER_KEY,
    now,
  ]);

  return { moved: true, interactions, publicEntries };
}
