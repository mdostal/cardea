// Held replies store (s6-replies-that-wait, D61): persists text-channel drafts that wait for the
// operator to approve, edit or drop. Enforces one held reply per conversation at a time, preserves
// both the original draft and any edited text, guarantees single-send on concurrent approvals via
// an atomic `held -> sending` claim, and drops expired drafts after `replies.expire_days`.
import { randomUUID } from 'node:crypto';
import { DM } from '../adapters/channel/dm-bridge.js';
import { LINKEDIN } from '../adapters/channel/linkedin-paste.js';
import { type KeptMail, SendUnknownError, StoppedError } from '../contracts/outgoing.js';
import { recordLeft } from '../outgoing/record.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { Store } from '../store/sqlite.js';
import { threadQuarantined } from '../triage/quarantine.js';
import { mayKeepWords, tidyReply } from './tidy.js';
import { replyKind } from './trust.js';

/** Why a reply is refused for a quarantined thread. */
export const QUARANTINED_REPLY_REASON = 'This conversation is quarantined; nothing is drafted or sent for it.';

export const HELD_REPLY_STATES = ['held', 'sent', 'dropped'] as const;
export type HeldReplyState = (typeof HELD_REPLY_STATES)[number];

/**
 * Where a held reply's approval in Human Review stands (PANT-3807, migration 0079):
 * `unavailable` the service could not be reached or is not set up, `refused` it refused the request,
 * `asked` waiting for the owner, `denied`/`expired`/`cancelled` as the owner or service left it, `stale` a new
 * message came in before it was filed, `thread_changed` one came in after, `used` the approval was taken and the
 * send is under way, `done` the result was recorded.
 */
export const REVIEW_STATES = [
  'unavailable',
  'refused',
  'asked',
  'denied',
  'expired',
  'cancelled',
  'stale',
  'thread_changed',
  'used',
  'done',
] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];
export const REVIEW_OUTCOMES = ['sent', 'failed', 'unknown'] as const;
export type ReviewOutcome = (typeof REVIEW_OUTCOMES)[number];

/** Internal DB state includes `sending` as the atomic in-flight lock. */
type StoredState = HeldReplyState | 'sending';

export interface StoredHeldReply {
  readonly id: string;
  readonly sessionId: string;
  readonly channelId: string;
  readonly threadId: string;
  readonly threadKind: 'direct' | 'shared';
  readonly inReplyTo: string | null;
  readonly contactId: string;
  readonly draftText: string;
  readonly editedText: string | null;
  readonly sentText: string | null;
  readonly state: HeldReplyState;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly expiresAt: string;
  readonly sentAt: string | null;
  readonly droppedAt: string | null;
  readonly dropReason: string | null;
  /** Where its approval in Human Review stands (PANT-3807); null when none was needed. */
  readonly reviewState: ReviewState | null;
  readonly reviewRequestId: string | null;
  /** What happened when the approved text was sent: reported back to Human Review too. */
  readonly reviewOutcome: ReviewOutcome | null;
  readonly reviewNote: string | null;
  readonly reviewAt: string | null;
  /** Why it was not sent, or will not be as things stand (s46-gate); words of ours for the operator. */
  readonly stopReason: string | null;
  /** Handed to the service with no answer: it counts as sent until the operator says it did not go out. */
  readonly sendUnknown: boolean;
  /** A mail draft that is not in the mailbox: Cardea keeps it, and a yes here writes or sends it (s46-approve). */
  readonly keptMail: KeptMail | null;
  /** The mark of the yes it was written with, or of the request filed for it: what was out then. */
  readonly yesSeen: string | null;
}

interface HeldReplyRow {
  id: string;
  session_id: string;
  channel_id: string;
  thread_id: string;
  thread_kind: string;
  in_reply_to: string | null;
  contact_id: string;
  draft_text: string;
  edited_text: string | null;
  sent_text: string | null;
  state: StoredState;
  created_at: string;
  updated_at: string;
  expires_at: string;
  sent_at: string | null;
  dropped_at: string | null;
  drop_reason: string | null;
  review_state: ReviewState | null;
  review_request_id: string | null;
  review_request_hash: string | null;
  review_text_hash: string | null;
  review_thread_state: string | null;
  review_outcome: ReviewOutcome | null;
  review_note: string | null;
  review_at: string | null;
  stop_reason?: string | null;
  send_unknown?: number;
  kept_mail?: string | null;
  yes_seen?: string | null;
}

/** How an approved reply is sent. */
export interface SendHow {
  /** A setting sends it, no person approved this text. */
  readonly automatic?: boolean;
  /** What the person who approved it had seen of the conversation: the mark `replies.show` gave them. */
  readonly seen?: string;
}

const mapRow = (row: HeldReplyRow): StoredHeldReply => ({
  id: row.id,
  sessionId: row.session_id,
  channelId: row.channel_id,
  threadId: row.thread_id,
  threadKind: row.thread_kind === 'shared' ? 'shared' : 'direct',
  inReplyTo: row.in_reply_to,
  contactId: row.contact_id,
  draftText: row.draft_text,
  editedText: row.edited_text,
  sentText: row.sent_text,
  state: row.state === 'sending' ? 'held' : row.state,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  expiresAt: row.expires_at,
  sentAt: row.sent_at,
  droppedAt: row.dropped_at,
  dropReason: row.drop_reason,
  reviewState: row.review_state ?? null,
  reviewRequestId: row.review_request_id ?? null,
  reviewOutcome: row.review_outcome ?? null,
  reviewNote: row.review_note ?? null,
  reviewAt: row.review_at ?? null,
  stopReason: row.state === 'held' || row.state === 'sending' ? (row.stop_reason ?? null) : null,
  sendUnknown: Number(row.send_unknown ?? 0) === 1,
  keptMail: row.kept_mail == null ? null : (JSON.parse(row.kept_mail) as KeptMail),
  yesSeen: row.yes_seen ?? null,
});

export interface HoldReplyInput {
  sessionId: string;
  channelId: string;
  threadId: string;
  threadKind?: 'direct' | 'shared';
  inReplyTo?: string | null;
  contactId: string;
  draftText: string;
  expireDays: number;
  /** Why it waits, when the check before sending stopped it or will. */
  stopReason?: string | undefined;
  /** Whether its words may be kept once it is sent, as the recording policy said when it was written. */
  keepWords?: boolean | undefined;
  /** How many parts of this reply left already, when it is the rest of one. */
  partsLeft?: number | undefined;
  /** For a mail draft that is not written into the mailbox. */
  keptMail?: KeptMail | null | undefined;
  /** The one address a mail goes to. */
  readonly mailTo?: string | undefined;
  now?: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Stores a new held reply for a conversation. Refuses if the conversation already has one held. */
export async function holdReply(
  store: Store,
  input: HoldReplyInput,
): Promise<{ ok: true; reply: StoredHeldReply } | { ok: false; reason: string }> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + input.expireDays * DAY_MS).toISOString();
  const id = `rpl_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  // A quarantined thread is never replied to (PANT-2942, G28).
  if (await threadQuarantined(store, input.channelId, input.threadId)) {
    return { ok: false, reason: QUARANTINED_REPLY_REASON };
  }

  try {
    await store.run(
      `INSERT INTO held_replies (
        id, session_id, channel_id, thread_id, thread_kind, in_reply_to, contact_id,
        draft_text, edited_text, sent_text, state, created_at, updated_at, expires_at, stop_reason, keep_words, parts_left, kept_mail, mail_to, record_seq, route, reply_kind
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'held', ?, ?, ?, ?, ?, ?, ?, ?, (SELECT coalesce(max(seq), 0) FROM message_record),
      (SELECT route FROM inbound_threads WHERE channel_id=? AND thread_id=? AND session_id=? AND message_id=? AND held=0 AND route<>'quarantine_scam'), ?)`,
      [
        id,
        input.sessionId,
        input.channelId,
        input.threadId,
        input.threadKind ?? 'direct',
        input.inReplyTo ?? null,
        input.contactId,
        input.draftText,
        nowIso,
        nowIso,
        expiresAt,
        input.stopReason ?? null,
        input.keepWords === undefined ? null : Number(input.keepWords),
        input.partsLeft ?? 0,
        input.keptMail == null ? null : JSON.stringify(input.keptMail),
        input.mailTo ?? null,
        input.channelId,
        input.threadId,
        input.sessionId,
        input.inReplyTo ?? null,
        replyKind(input.draftText),
      ],
    );
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('UNIQUE') || msg.includes('unique')) {
      return {
        ok: false,
        reason: `Conversation ${input.sessionId} already has a held reply waiting for the operator.`,
      };
    }
    throw error;
  }

  const row = await store.get<HeldReplyRow>('SELECT * FROM held_replies WHERE id = ?', [id]);
  if (row === undefined) throw new Error('held reply could not be read after insert');
  return { ok: true, reply: mapRow(row) };
}

export async function listHeldReplies(
  store: Store,
  opts: { state?: HeldReplyState; limit?: number } = {},
): Promise<StoredHeldReply[]> {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 200));
  const rows =
    opts.state !== undefined
      ? await store.all<HeldReplyRow>(
          'SELECT * FROM held_replies WHERE state = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
          [opts.state, limit],
        )
      : await store.all<HeldReplyRow>('SELECT * FROM held_replies ORDER BY created_at DESC, rowid DESC LIMIT ?', [
          limit,
        ]);
  return rows.map(mapRow);
}

export async function getHeldReply(store: Store, id: string): Promise<StoredHeldReply | undefined> {
  const row = await store.get<HeldReplyRow>('SELECT * FROM held_replies WHERE id = ?', [id]);
  return row === undefined ? undefined : mapRow(row);
}

export async function getActiveHeldReplyForSession(
  store: Store,
  sessionId: string,
): Promise<StoredHeldReply | undefined> {
  const row = await store.get<HeldReplyRow>(
    "SELECT * FROM held_replies WHERE session_id = ? AND state IN ('held', 'sending') LIMIT 1",
    [sessionId],
  );
  return row === undefined ? undefined : mapRow(row);
}

/** Updates the edited text of a held reply while keeping `draft_text` unchanged (S6.11). */
export async function editHeldReply(
  store: Store,
  id: string,
  editedText: string,
  now: Date = new Date(),
): Promise<{ ok: true; reply: StoredHeldReply } | { ok: false; reason: string }> {
  const trimmed = editedText.trim();
  if (trimmed.length === 0) return { ok: false, reason: 'Reply text cannot be empty.' };
  const nowIso = now.toISOString();
  const res = await store.run(
    "UPDATE held_replies SET edited_text = ?, updated_at = ? WHERE id = ? AND state = 'held'",
    [trimmed, nowIso, id],
  );
  if (res.changes === 0) {
    const existing = await getHeldReply(store, id);
    if (existing === undefined) return { ok: false, reason: `No held reply ${id}.` };
    return { ok: false, reason: `Reply ${id} is already ${existing.state} and cannot be edited.` };
  }
  const updated = await getHeldReply(store, id);
  if (updated === undefined) return { ok: false, reason: `No held reply ${id}.` };
  return { ok: true, reply: updated };
}

/**
 * Atomically claims a held reply for single-send delivery (S6.12). Only one concurrent caller wins;
 * every other caller sees `ok: false` and sends nothing.
 */
export async function claimHeldReplyForSend(
  store: Store,
  id: string,
  opts: { editedText?: string; now?: Date } = {},
): Promise<{ ok: true; reply: StoredHeldReply; textToSend: string } | { ok: false; reason: string }> {
  const nowIso = (opts.now ?? new Date()).toISOString();
  const edited = opts.editedText !== undefined ? opts.editedText.trim() : undefined;
  if (edited !== undefined && edited.length === 0) {
    return { ok: false, reason: 'Reply text cannot be empty.' };
  }

  return store.transaction(async (tx) => {
    const held = await getHeldReply(tx, id);
    if (held?.channelId === LINKEDIN || held?.channelId === DM) {
      return { ok: false as const, reason: 'Send manually in the original app, then use linkedin mark-sent.' };
    }
    if (held && (await threadQuarantined(tx, held.channelId, held.threadId))) {
      return { ok: false as const, reason: QUARANTINED_REPLY_REASON };
    }
    const res =
      edited !== undefined
        ? await tx.run(
            "UPDATE held_replies SET state = 'sending', edited_text = ?, updated_at = ? WHERE id = ? AND state = 'held'",
            [edited, nowIso, id],
          )
        : await tx.run("UPDATE held_replies SET state = 'sending', updated_at = ? WHERE id = ? AND state = 'held'", [
            nowIso,
            id,
          ]);
    if (res.changes === 0) {
      const row = await tx.get<HeldReplyRow>('SELECT * FROM held_replies WHERE id = ?', [id]);
      if (row === undefined) return { ok: false as const, reason: `No held reply ${id}.` };
      if (row.state === 'sending') {
        return { ok: false as const, reason: `Reply ${id} is already being sent.` };
      }
      return { ok: false as const, reason: `Reply ${id} is already ${row.state}.` };
    }
    const row = await tx.get<HeldReplyRow>('SELECT * FROM held_replies WHERE id = ?', [id]);
    if (row === undefined) return { ok: false as const, reason: `No held reply ${id}.` };
    const reply = mapRow(row);
    return { ok: true as const, reply, textToSend: reply.editedText ?? reply.draftText };
  });
}

export async function markHeldReplySent(
  store: Store,
  id: string,
  sentText: string,
  now: Date = new Date(),
  { automatic = false, unknown = false }: { automatic?: boolean; unknown?: boolean } = {},
): Promise<StoredHeldReply> {
  const nowIso = now.toISOString();
  const salt = await ensureContactSalt(store);
  await store.transaction(async (tx) => {
    const { changes } = await tx.run(
      "UPDATE held_replies SET state = 'sent', automatic=?, send_unknown = ?, sent_text = ?, sent_at = ?, updated_at = ? WHERE id = ? AND state = 'sending'",
      [Number(automatic), Number(unknown), sentText, nowIso, nowIso, id],
    );
    if (changes > 0) {
      await recordSentReply(tx, salt, id);
      await tidyReply(tx, salt, id);
    }
  });
  const row = await getHeldReply(store, id);
  if (row === undefined) throw new Error(`held reply ${id} missing after mark sent`);
  return row;
}

/**
 * A reply that went out, on the record as it was sent and not as it was drafted (s46-record). Its words are kept as
 * those of its conversation are; a message Cardea started has no conversation, and its text is the operator's own.
 */
export async function recordSentReply(tx: Store, salt: string, id: string): Promise<void> {
  const reply = await getHeldReply(tx, id);
  if (reply?.sentAt == null) return;
  const kept = await mayKeepWords(tx, reply);
  await recordLeft(tx, salt, {
    contactId: reply.contactId,
    channelId: reply.channelId,
    threadId: reply.threadId,
    ref: reply.id,
    sessionId: reply.sessionId,
    purpose: 'reply',
    at: reply.sentAt,
    ...(kept && reply.sentText !== null ? { words: reply.sentText } : {}),
  });
}

/** Back to waiting: nothing left. `stopped` is why the check before sending held it, shown with the reply. */
export async function releaseHeldReplyClaim(
  store: Store,
  id: string,
  now: Date = new Date(),
  stopped: string | null = null,
): Promise<void> {
  await store.run(
    "UPDATE held_replies SET state = 'held', stop_reason = ?, updated_at = ? WHERE id = ? AND state = 'sending'",
    [stopped, now.toISOString(), id],
  );
}

/**
 * What a failed send of a claimed reply leaves behind (s46-gate, D181): a send whose end nobody knows counts as sent
 * and is never repeated; after any other failure nothing left, and the reply waits again with the reason.
 */
export async function settleFailedSend(
  store: Store,
  id: string,
  error: unknown,
  now: Date = new Date(),
): Promise<void> {
  if (error instanceof SendUnknownError) {
    await markHeldReplySent(store, id, error.text, now, { unknown: true });
    return;
  }
  await releaseHeldReplyClaim(store, id, now, error instanceof StoppedError ? error.message : null);
}

export async function dropHeldReply(
  store: Store,
  id: string,
  opts: { reason?: string; now?: Date } = {},
): Promise<{ ok: true; reply: StoredHeldReply } | { ok: false; reason: string }> {
  const nowIso = (opts.now ?? new Date()).toISOString();
  const salt = await ensureContactSalt(store);
  const res = await store.transaction(async (tx) => {
    const dropped = await tx.run(
      "UPDATE held_replies SET state = 'dropped', dropped_at = ?, drop_reason = ?, updated_at = ? WHERE id = ? AND state = 'held'",
      [nowIso, opts.reason ?? 'operator_dropped', nowIso, id],
    );
    if (dropped.changes > 0) await tidyReply(tx, salt, id);
    return dropped;
  });
  if (res.changes === 0) {
    const existing = await getHeldReply(store, id);
    if (existing === undefined) return { ok: false, reason: `No held reply ${id}.` };
    return { ok: false, reason: `Reply ${id} is already ${existing.state} and cannot be dropped.` };
  }
  const updated = await getHeldReply(store, id);
  if (updated === undefined) return { ok: false, reason: `No held reply ${id}.` };
  return { ok: true, reply: updated };
}

/**
 * Drops all held replies whose `expires_at <= now` and returns them so the caller can mark each
 * conversation for the operator.
 */
export async function expireHeldReplies(store: Store, now: Date = new Date()): Promise<StoredHeldReply[]> {
  const nowIso = now.toISOString();
  const salt = await ensureContactSalt(store);
  return store.transaction(async (tx) => {
    const expired = await tx.all<HeldReplyRow>(
      "SELECT * FROM held_replies WHERE state = 'held' AND expires_at <= ? ORDER BY created_at ASC",
      [nowIso],
    );
    if (expired.length === 0) return [];
    await tx.run(
      "UPDATE held_replies SET state = 'dropped', dropped_at = ?, drop_reason = 'expired', updated_at = ? WHERE state = 'held' AND expires_at <= ?",
      [nowIso, nowIso, nowIso],
    );
    for (const { id } of expired) await tidyReply(tx, salt, id);
    return expired.map((row) =>
      mapRow({ ...row, state: 'dropped', dropped_at: nowIso, drop_reason: 'expired', updated_at: nowIso }),
    );
  });
}
