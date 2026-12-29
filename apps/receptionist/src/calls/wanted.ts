// "Did you want this call?" (PANT-4179, s36-wanted): the operator's mark of the caller on one finished call, apart
// from `call_reviews`, which marks the receptionist's work. One press: `yes`, `no` or `spam`; it can be changed, and
// taking it back deletes it. A mark set by an AI client is kept as such (`ai_client`), so a comparison can leave it out.
//
// No mark changes how a later call is handled: nothing on the path of a call reads this file or its table. Only the
// `calls.wanted` operation, `calls.show` and the conversation filters do (test/calls/wanted.test.ts holds it to that).
import type { Store } from '../store/sqlite.js';

export const WANTED_MARKS = ['yes', 'no', 'spam'] as const;
export type WantedMark = (typeof WANTED_MARKS)[number];

/** Who pressed it: a person (terminal, browser, a script on the API) or an AI client (MCP). */
export const WANTED_BY = ['person', 'ai_client'] as const;
export type WantedBy = (typeof WANTED_BY)[number];

export interface StoredWanted {
  callId: string;
  mark: WantedMark;
  by: WantedBy;
  /** When it was first marked; a change keeps it. */
  markedAt: string;
  updatedAt: string;
}

interface WantedRow {
  call_id: string;
  mark: WantedMark;
  set_by: WantedBy;
  marked_at: string;
  updated_at: string;
}

const toStored = (row: WantedRow): StoredWanted => ({
  callId: row.call_id,
  mark: row.mark,
  by: row.set_by,
  markedAt: row.marked_at,
  updatedAt: row.updated_at,
});

/** The mark of one call; undefined when it has none. */
export async function readWanted(store: Store, callId: string): Promise<StoredWanted | undefined> {
  const row = await store.get<WantedRow>(
    'select call_id, mark, set_by, marked_at, updated_at from call_wanted where call_id = ?',
    [callId],
  );
  return row === undefined ? undefined : toStored(row);
}

/**
 * Sets or changes the mark of a call, or takes it back with `null`. Undefined when there is no such call; for a mark
 * taken back, `wanted` is null and `changed` says whether there was one.
 */
export async function writeWanted(
  store: Store,
  callId: string,
  change: { mark: WantedMark | null; by: WantedBy; at: string },
): Promise<{ wanted: StoredWanted | null; changed: boolean } | undefined> {
  return store.transaction(async (tx) => {
    const call = await tx.get<{ id: string }>('select id from calls where id = ?', [callId]);
    if (call === undefined) return undefined;
    const before = await readWanted(tx, callId);
    if (change.mark === null) {
      if (before === undefined) return { wanted: null, changed: false };
      await tx.run('delete from call_wanted where call_id = ?', [callId]);
      return { wanted: null, changed: true };
    }
    if (before !== undefined && before.mark === change.mark && before.by === change.by) {
      return { wanted: before, changed: false };
    }
    const markedAt = before?.markedAt ?? change.at;
    await tx.run(
      `insert into call_wanted (call_id, mark, set_by, marked_at, updated_at) values (?, ?, ?, ?, ?)
         on conflict(call_id) do update set mark = excluded.mark, set_by = excluded.set_by,
           updated_at = excluded.updated_at`,
      [callId, change.mark, change.by, markedAt, change.at],
    );
    return {
      wanted: { callId, mark: change.mark, by: change.by, markedAt, updatedAt: change.at },
      changed: true,
    };
  });
}
