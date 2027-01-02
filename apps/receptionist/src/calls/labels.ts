// What the operator said a conversation was, and whether it is put away (PANT-4926). One row beside the call, which is
// written once at its end; a row with neither a label nor an archive time is deleted, so none stands for nothing.
import type { Store } from '../store/sqlite.js';
import type { CallLabel } from './conversations.js';

export interface LabelState {
  label: CallLabel | null;
  archivedAt: string | null;
}

/** What is to change: a label (null clears it), and archived or not. What is left out stays as it is. */
export interface LabelChange {
  label?: CallLabel | null;
  archived?: boolean;
}

/** Changes the label row of a call; undefined when there is no such call. Asking again changes nothing. */
export async function changeLabel(
  db: Store,
  callId: string,
  change: LabelChange,
  at: string,
): Promise<(LabelState & { changed: boolean }) | undefined> {
  return db.transaction(async (tx) => {
    const call = await tx.get<{ id: string }>('select id from calls where id = ?', [callId]);
    if (call === undefined) return undefined;
    const row = await tx.get<{ label: CallLabel | null; archived_at: string | null }>(
      'select label, archived_at from call_labels where call_id = ?',
      [callId],
    );
    const was: LabelState = { label: row?.label ?? null, archivedAt: row?.archived_at ?? null };
    const label = change.label === undefined ? was.label : change.label;
    const archivedAt =
      change.archived === undefined ? was.archivedAt : change.archived ? (was.archivedAt ?? at) : null;
    if (label === was.label && archivedAt === was.archivedAt) return { ...was, changed: false };
    if (label === null && archivedAt === null) {
      await tx.run('delete from call_labels where call_id = ?', [callId]);
    } else {
      await tx.run(
        `insert into call_labels (call_id, label, archived_at, updated_at) values (?, ?, ?, ?)
           on conflict (call_id) do update set label = excluded.label, archived_at = excluded.archived_at,
             updated_at = excluded.updated_at`,
        [callId, label, archivedAt, at],
      );
    }
    return { label, archivedAt, changed: true };
  });
}
