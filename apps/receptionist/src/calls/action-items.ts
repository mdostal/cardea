// Action items as rows of their own (PANT-3658, s29-meeting-notes). The notes job writes one row per
// item beside the notes; the comparison with Circleback appends its items here instead of writing the
// whole notes value back, so a done mark set meanwhile stays. Notes stored before this get their rows
// the first time they are read, in the order of the stored value, so `idx` is the place the operator
// already knew (`calls.actions.send` numbers items the same way). Text, owner name, words and speaker
// came from caller words: untrusted, read with `read_sensitive` only. The rows go with the notes.
import type { Store } from '../store/sqlite.js';
import { type ActionKind, type ActionOwner, type CallAction, type CallNotes, NOTES_MAX_ACTIONS } from './notes.js';

/** One stored action item with its place in the notes and its done mark. */
export interface ActionItem {
  callId: string;
  index: number;
  text: string;
  owner: ActionOwner;
  ownerName: string | null;
  kind: ActionKind;
  words: string | null;
  saidBy: string | null;
  from: 'cardea' | 'circleback';
  due: string | null;
  dueWords: string | null;
  doneAt: string | null;
}

interface ItemRow {
  call_id: string;
  idx: number;
  text: string;
  owner: ActionOwner;
  owner_name: string | null;
  kind: ActionKind;
  words: string | null;
  said_by: string | null;
  source: 'cardea' | 'circleback';
  due: string | null;
  due_words: string | null;
  done_at: string | null;
}

const toItem = (row: ItemRow): ActionItem => ({
  callId: row.call_id,
  index: row.idx,
  text: row.text,
  owner: row.owner,
  ownerName: row.owner_name,
  kind: row.kind,
  words: row.words,
  saidBy: row.said_by,
  from: row.source,
  due: row.due,
  dueWords: row.due_words,
  doneAt: row.done_at,
});

/** The item as the notes value holds it, for the places that send or compare items. */
export const asAction = (item: ActionItem): CallAction => ({
  text: item.text,
  owner: item.owner,
  ownerName: item.ownerName,
  kind: item.kind,
  words: item.words,
  saidBy: item.saidBy,
  ...(item.from === 'circleback' ? { from: 'circleback' as const } : {}),
  due: item.due,
  dueWords: item.dueWords,
});

/** A day as stored: only the form YYYY-MM-DD, anything else (older or hand-edited values) as none. */
const dayOf = (due: string | null | undefined) => (due && /^\d{4}-\d{2}-\d{2}$/u.test(due) ? due : null);

/** Appends `actions` after the call's last item; an item that is already there is left as it is. */
export async function addItems(db: Store, callId: string, actions: readonly CallAction[]): Promise<number> {
  const last = await db.get<{ n: number | null }>('select max(idx) as n from call_action_items where call_id = ?', [
    callId,
  ]);
  let next = (last?.n ?? -1) + 1;
  let added = 0;
  for (const action of actions) {
    if (next >= NOTES_MAX_ACTIONS * 2) break;
    const due = dayOf(action.due);
    const result = await db.run(
      `insert or ignore into call_action_items
         (call_id, idx, text, owner, owner_name, kind, words, said_by, source, due, due_words)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        callId,
        next,
        action.text,
        action.owner,
        action.ownerName,
        action.kind ?? 'agreed',
        action.words ?? null,
        action.saidBy ?? null,
        action.from ?? 'cardea',
        due,
        due ? (action.dueWords ?? null) : null,
      ],
    );
    next += 1;
    added += result.changes;
  }
  return added;
}

/**
 * Gives written notes their item rows when they have none yet: notes stored before PANT-3658, read for
 * the first time. Nothing happens to notes that have rows, so ticks are never touched.
 */
export async function ensureItems(db: Store, callId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const row = await tx.get<{ result: string | null }>(
      `select result from call_notes n where call_id = ? and state = 'written'
         and not exists (select 1 from call_action_items i where i.call_id = n.call_id)`,
      [callId],
    );
    if (!row?.result) return;
    const notes = JSON.parse(row.result) as CallNotes;
    await addItems(tx, callId, notes.actions ?? []);
  });
}

/** The items of one call, the first place first; gives older notes their rows first. */
export async function listItems(db: Store, callId: string): Promise<ActionItem[]> {
  await ensureItems(db, callId);
  const rows = await db.all<ItemRow>('select * from call_action_items where call_id = ? order by idx', [callId]);
  return rows.map(toItem);
}

/**
 * The items of every call, open ones first by the day they are due (those with none last), then the
 * newest call first. Done ones only when `done` is set.
 */
export async function listAllItems(db: Store, opts: { done: boolean; limit: number }): Promise<ActionItem[]> {
  const older = await db.all<{ call_id: string }>(
    `select call_id from call_notes n where state = 'written'
       and not exists (select 1 from call_action_items i where i.call_id = n.call_id)
       and json_array_length(result, '$.actions') > 0`,
  );
  for (const { call_id } of older) await ensureItems(db, call_id);
  const rows = await db.all<ItemRow>(
    `select i.* from call_action_items i join calls c on c.id = i.call_id
     where ? or i.done_at is null
     order by i.done_at is not null, i.due is null, i.due, c.ended_at desc, i.call_id, i.idx
     limit ?`,
    [opts.done ? 1 : 0, opts.limit],
  );
  return rows.map(toItem);
}

/** Sets or clears one item's done mark; undefined when the call has no such item. */
export async function tickItem(
  db: Store,
  callId: string,
  index: number,
  done: boolean,
  at: string,
): Promise<{ doneAt: string | null; changed: boolean } | undefined> {
  await ensureItems(db, callId);
  return db.transaction(async (tx) => {
    const row = await tx.get<{ done_at: string | null }>(
      'select done_at from call_action_items where call_id = ? and idx = ?',
      [callId, index],
    );
    if (row === undefined) return undefined;
    if ((row.done_at !== null) === done) return { doneAt: row.done_at, changed: false };
    const doneAt = done ? at : null;
    await tx.run('update call_action_items set done_at = ? where call_id = ? and idx = ?', [doneAt, callId, index]);
    return { doneAt, changed: true };
  });
}
