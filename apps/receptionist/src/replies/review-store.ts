// What a held reply's approval in Human Review needs kept (PANT-3807, migration 0079): the request it was
// filed as, the text and conversation it was filed for, and what came of it; and per conversation, the last
// message heard, so an approval stops counting once someone writes again.
import { createHash } from 'node:crypto';
import { threadKey } from '../outgoing/record.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { Store } from '../store/sqlite.js';
import type { ReviewOutcome, ReviewState } from './store.js';

/** The conversation state of a new message, which answers none. */
export const NO_THREAD = 'none';

/** A short fingerprint of `text`, exactly as it is: one changed character is another fingerprint. */
export const textHashOf = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * A fingerprint of everything an approval is for (PANT-3807): the text, the subject, every recipient and how
 * many attachments. One changed character in any of them is another fingerprint, so it is asked for again.
 */
export const contentHashOf = (content: {
  readonly text: string;
  readonly to: readonly string[];
  readonly subject?: string | undefined;
  readonly attachments?: number | undefined;
}): string =>
  textHashOf(
    JSON.stringify([
      content.text,
      content.subject ?? null,
      [...content.to].map((to) => to.toLowerCase()).sort(),
      content.attachments ?? 0,
    ]),
  );

/**
 * How a thread or message is named in `thread_heard`. On a chat platform the id of a private chat is the account of the
 * person in it, so it is kept as a digest (D58); a mail thread says nobody's name and stays as it always was, so an
 * approval that was waiting before this still counts.
 */
async function keptAs(store: Store, channelId: string): Promise<(id: string) => string> {
  if (/^channel\.(gmail|imap)(?![\w-])/.test(channelId)) return (id) => id;
  const salt = await ensureContactSalt(store);
  return (id) => threadKey(salt, channelId, id);
}

/** Notes that `messageRef` was heard in a conversation; every message heard changes its state. */
export async function noteHeard(
  store: Store,
  channelId: string,
  threadId: string,
  messageRef: string,
  now: Date,
): Promise<void> {
  const kept = await keptAs(store, channelId);
  await store.run(
    `insert into thread_heard (channel_id, thread_id, message_ref, heard, at) values (?, ?, ?, 1, ?)
     on conflict (channel_id, thread_id) do update set message_ref = excluded.message_ref, heard = heard + 1, at = excluded.at`,
    [channelId, kept(threadId), kept(messageRef), now.toISOString()],
  );
}

/**
 * The conversation's state now, whether anything was heard in it, and whether `ref` is not the last of it. None heard yet
 * is its own state.
 */
export async function threadStateOf(
  store: Store,
  channelId: string,
  threadId: string,
): Promise<{ state: string; any: boolean; newerThan(ref: string): boolean }> {
  const kept = await keptAs(store, channelId);
  const row = await store.get<{ message_ref: string; heard: number }>(
    'select message_ref, heard from thread_heard where channel_id = ? and thread_id = ?',
    [channelId, kept(threadId)],
  );
  const parts = [channelId, threadId, row?.message_ref ?? '', String(row?.heard ?? 0)];
  return {
    state: createHash('sha256').update(parts.join('\u0000'), 'utf8').digest('hex').slice(0, 32),
    any: row !== undefined,
    newerThan: (ref) => row !== undefined && row.message_ref !== kept(ref),
  };
}

/** What is kept of a held reply's request, hashes included; never shown, only used to check. */
export interface ReviewRecord {
  readonly state: ReviewState | null;
  readonly requestId: string | null;
  readonly requestHash: string | null;
  readonly textHash: string | null;
  readonly threadState: string | null;
  readonly outcome: ReviewOutcome | null;
  /** The mark of what the request showed. */
  readonly seen: string | null;
}

export async function reviewOf(store: Store, id: string): Promise<ReviewRecord | undefined> {
  const row = await store.get<{
    review_state: ReviewState | null;
    review_request_id: string | null;
    review_request_hash: string | null;
    review_text_hash: string | null;
    review_thread_state: string | null;
    review_outcome: ReviewOutcome | null;
    yes_seen: string | null;
  }>(
    `select review_state, review_request_id, review_request_hash, review_text_hash, review_thread_state, review_outcome, yes_seen
     from held_replies where id = ?`,
    [id],
  );
  if (row === undefined) return undefined;
  return {
    state: row.review_state,
    requestId: row.review_request_id,
    requestHash: row.review_request_hash,
    textHash: row.review_text_hash,
    threadState: row.review_thread_state,
    outcome: row.review_outcome,
    seen: row.yes_seen,
  };
}

export interface ReviewPatch {
  state: ReviewState;
  requestId?: string | null;
  requestHash?: string | null;
  textHash?: string | null;
  threadState?: string | null;
  outcome?: ReviewOutcome | null;
  note?: string | null;
  seen?: string | null;
  now: Date;
}

const COLUMNS = {
  requestId: 'review_request_id',
  requestHash: 'review_request_hash',
  textHash: 'review_text_hash',
  threadState: 'review_thread_state',
  outcome: 'review_outcome',
  note: 'review_note',
  seen: 'yes_seen',
} as const;

/** Records where the approval stands; fields left out keep their value. */
export async function setReview(store: Store, id: string, patch: ReviewPatch): Promise<void> {
  const sets = ['review_state = ?', 'review_at = ?'];
  const values: (string | null)[] = [patch.state, patch.now.toISOString()];
  for (const [field, column] of Object.entries(COLUMNS) as [keyof typeof COLUMNS, string][]) {
    if (patch[field] !== undefined) {
      sets.push(`${column} = ?`);
      values.push(patch[field] ?? null);
    }
  }
  await store.run(`update held_replies set ${sets.join(', ')} where id = ?`, [...values, id]);
}

/** Its approval counts no longer; with Human Review on it is asked for again. */
export const forgetReview = (store: Store, id: string) =>
  store.run(
    `update held_replies set review_state = null, review_request_id = null, review_outcome = null, review_note = null,
       review_at = null, yes_seen = null where id = ?`,
    [id],
  );

/**
 * Moves an approval from `asked` to `used` once: of two ticks or processes, only one gets true. The held reply
 * must still be held, so a reply sent or dropped another way is never sent again.
 */
export async function claimReviewUse(store: Store, id: string, requestId: string, now: Date): Promise<boolean> {
  const res = await store.run(
    `update held_replies set review_state = 'used', review_at = ?
     where id = ? and review_state = 'asked' and review_request_id = ? and state = 'held'`,
    [now.toISOString(), id, requestId],
  );
  return res.changes > 0;
}
