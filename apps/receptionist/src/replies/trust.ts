import type { ReplyKind } from '../channels/autonomy.js';
import type { Store } from '../store/sqlite.js';

export const CLEAN_REQUIRED = 5;
export const REPLY_KINDS = ['text', 'link'] as const;
export function replyKind(text: string) {
  return /https?:\/\/|www\./i.test(text) ? 'link' : 'text';
}

interface Counts extends ReplyKind {
  approved: number;
  edited: number;
  dropped: number;
  clean: number;
  promoted: number;
}

export async function trustList(store: Store) {
  const rows = await store.all<Counts>('SELECT * FROM reply_trust ORDER BY route,kind');
  return rows.map((row) => ({
    ...row,
    promoted: !!row.promoted,
    suggest: !row.promoted && row.clean >= CLEAN_REQUIRED,
  }));
}

export async function changeTrust(store: Store, key: ReplyKind, promote: boolean) {
  const result = await store.run('UPDATE reply_trust SET promoted=? WHERE route=? AND kind=? AND clean>=?', [
    Number(promote),
    key.route,
    key.kind,
    promote ? CLEAN_REQUIRED : 0,
  ]);
  return result.changes === 1;
}

// Re-read after the provider and policy checks. A newer message, takeover or
// quarantine invalidates the draft even if the original route is promoted.
export async function maySend(store: Store, id: string, channel: string) {
  return !!(await store.get(
    `SELECT 1 FROM held_replies h
    JOIN reply_trust t ON h.route=t.route AND h.reply_kind=t.kind
    JOIN inbound_threads i ON i.channel_id=h.channel_id AND i.thread_id=h.thread_id
    WHERE h.id=? AND h.channel_id=? AND h.state IN ('held','sending')
      AND t.promoted=1 AND i.message_id=h.in_reply_to AND i.route=h.route AND i.held=0
      AND i.session_id=h.session_id AND h.edited_text IS NULL AND h.expires_at>?
      AND NOT EXISTS (SELECT 1 FROM quarantine q WHERE q.channel_id=h.channel_id AND q.thread_id=h.thread_id AND q.state='quarantined')
      AND NOT EXISTS (SELECT 1 FROM thread_owners o WHERE o.connection=h.channel_id AND o.thread=h.thread_id AND o.owner<>'cardea')`,
    [id, channel, new Date().toISOString()],
  ));
}
