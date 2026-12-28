import type { ScopeStorage } from '@cardea/conversation';
import type { SqlStore } from './graph-storage.js';
import { KV_MOVE_MARKER_KEY } from './move-kv.js';

const CLEANUP = 'memory.builtin/kv-cleanup-v1';

// A copy marker can predate later writes to the same namespace. Work from the
// graph back to exact slots, never delete the whole prefix.
export async function cleanupKv(db: SqlStore, checkpoint: () => Promise<boolean>): Promise<void> {
  const state = 'select value from adapter_kv where key = ?';
  if ((await db.get<{ value: string }>(state, [CLEANUP]))?.value === 'done') return;
  const pending = await db.transaction(async (tx) => {
    if (!(await tx.get(state, [KV_MOVE_MARKER_KEY]))) return false;
    const prior = await tx.get<{ value: string }>(state, [CLEANUP]);
    if (prior) return prior.value === 'pending';

    await tx.exec('pragma secure_delete = on');
    await tx.run(`insert into kg_lookup(slot,node_id,source_id,string_value)
      select substr(k.key, length('memory.builtin/')+1), n.id,
             json_extract(k.value,'$.sourceReceptionistId'), json_type(k.value,'$.value') is 'text'
      from kg_nodes n join adapter_kv k
        on k.key = 'memory.builtin/e:' || json_array(n.contact_id,json_extract(n.props_json,'$.key'))
      where json_valid(k.value) and (
        (n.kind = 'interaction' and n.contact_id is not null
         and (json_extract(n.props_json,'$.key') = 'last_call' or json_extract(n.props_json,'$.key') glob 'call/*')
         and json_extract(k.value,'$.value.callId') is json_extract(n.props_json,'$.callId'))
        or (n.contact_id is null and n.visibility = 'public' and json_extract(k.value,'$.visibility') = 'public'
         and json_extract(k.value,'$.value.id') = n.id)
      )`);
    const removed = await tx.run(`delete from adapter_kv where key in
      (select 'memory.builtin/' || slot from kg_lookup) or key = 'memory.builtin/public-index'`);
    await tx.run('insert into adapter_kv(key,value) values (?,?)', [CLEANUP, removed.changes ? 'pending' : 'done']);
    return removed.changes > 0;
  });
  // A busy reader or a crash leaves the checkpoint pending for the next open.
  if (pending && (await checkpoint())) await db.run("update adapter_kv set value='done' where key=?", [CLEANUP]);
}

// Keep the engine's normal assurance, scope and provenance checks on exact reads.
// Public list/search continue to use only the caller projection.
export function withGraphLookup(storage: ScopeStorage, db: SqlStore): ScopeStorage {
  return {
    async get(key) {
      const current = await storage.get(key);
      if (current !== undefined || !key.startsWith('e:')) return current;
      const row = await db.get<{
        id: string;
        kind: string;
        title: string;
        body: string;
        updated_at: string;
        props_json: string;
        visibility: string;
        provenance: string;
        source_id: string | null;
        string_value: number;
      }>(
        `select n.*, l.source_id, l.string_value from kg_lookup l join kg_nodes n on n.id=l.node_id
         where l.slot=? and l.slot='e:' || json_array(n.contact_id,json_extract(n.props_json,'$.key'))
         and ((n.contact_id is null and n.visibility='public') or (n.contact_id is not null and n.kind='interaction'))`,
        [key],
      );
      if (!row) return undefined;
      const { id, kind, title, body, updated_at, visibility, provenance } = row;
      const { callId, endedAt, outcome } = JSON.parse(row.props_json);
      const value =
        kind !== 'interaction'
          ? { id, kind, title, body, updated_at }
          : row.string_value
            ? body
            : { callId, endedAt, outcome, summary: body };
      return JSON.stringify({ v: 1, value, visibility, provenance, sourceReceptionistId: row.source_id ?? undefined });
    },
    set: (key, value) => storage.set(key, value),
    delete: (key) => storage.delete(key),
  };
}
