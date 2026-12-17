import { LINKEDIN } from '../adapters/channel/linkedin-paste.js';
// Held replies service (s6-replies-that-wait, D61): coordinates storing, listing, showing,
// editing, approving (atomic single-send), dropping, and expiring held replies, plus notifying the
// operator through the notices dispatcher.
import type { ThreadRef } from '../contracts/channel.js';
import { openReceptionistFile } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import { outreachSkips } from './outreach.js';
import {
  claimHeldReplyForSend,
  dropHeldReply,
  editHeldReply,
  expireHeldReplies,
  getHeldReply,
  type HeldReplyState,
  holdReply,
  listHeldReplies,
  markHeldReplySent,
  releaseHeldReplyClaim,
  type StoredHeldReply,
} from './store.js';

export interface ConversationLine {
  readonly speaker: 'party' | 'receptionist' | 'operator';
  readonly text: string;
  readonly at: string;
}

export interface HeldReplyWithConversation {
  readonly reply: StoredHeldReply;
  readonly conversation: readonly ConversationLine[];
}

export interface RepliesServiceDeps {
  /** Delivers an approved held reply to its channel thread. */
  deliver(slug: Slug, reply: StoredHeldReply, text: string): Promise<void>;
  /** Resumes a waiting text-channel session after its held reply is approved or dropped. */
  resume?(slug: Slug, channelId: string, sessionId: string): void;
  /** Sends a fixed operator notice (no caller text) through the notices dispatcher. */
  notify?(slug: Slug, text: string): Promise<void>;
  /** Optional clock override for tests. */
  clock?: { now(): number };
}

export interface RepliesService {
  skipped(home: HomePath, slug: Slug): ReturnType<typeof outreachSkips>;
  hold(
    home: HomePath,
    slug: Slug,
    input: {
      sessionId: string;
      channelId: string;
      thread: ThreadRef;
      inReplyTo?: string | null;
      contactId: string;
      draftText: string;
      expireDays: number;
    },
  ): Promise<{ ok: true; reply: StoredHeldReply } | { ok: false; reason: string }>;
  list(home: HomePath, slug: Slug, opts?: { state?: HeldReplyState; limit?: number }): Promise<StoredHeldReply[]>;
  show(home: HomePath, slug: Slug, id: string): Promise<HeldReplyWithConversation | undefined>;
  edit(
    home: HomePath,
    slug: Slug,
    id: string,
    text: string,
  ): Promise<{ ok: true; reply: StoredHeldReply } | { ok: false; reason: string }>;
  approve(
    home: HomePath,
    slug: Slug,
    id: string,
    text?: string,
  ): Promise<{ ok: true; reply: StoredHeldReply } | { ok: false; reason: string }>;
  drop(
    home: HomePath,
    slug: Slug,
    id: string,
  ): Promise<{ ok: true; reply: StoredHeldReply } | { ok: false; reason: string }>;
  expire(home: HomePath, slug: Slug): Promise<StoredHeldReply[]>;
}

/** The recording policy controls which turns were kept. For manual pastes,
 * group the per-turn call records by their durable profile thread. */
async function readConversationLines(store: Store, reply: StoredHeldReply): Promise<ConversationLine[]> {
  return store.all<ConversationLine>(
    `SELECT CASE t.role WHEN 'assistant' THEN 'receptionist' ELSE t.role END AS speaker,
            t.text, c.started_at AS at
       FROM calls c JOIN call_turns t ON t.call_id = c.id
      WHERE c.recording_state != 'off' AND c.contact_id = ? AND c.channel_id = ?
        AND (c.id = ? OR (? = ? AND c.id IN (
          SELECT session_id FROM held_replies WHERE channel_id = ? AND thread_id = ?
        )))
      ORDER BY c.started_at, c.rowid, t.idx`,
    [reply.contactId, reply.channelId, reply.sessionId, reply.channelId, LINKEDIN, LINKEDIN, reply.threadId],
  );
}

async function runExpiry(
  store: Store,
  slug: Slug,
  now: Date,
  notify?: (slug: Slug, text: string) => Promise<void>,
): Promise<StoredHeldReply[]> {
  const expired = await expireHeldReplies(store, now);
  for (const item of expired) {
    // Mark the conversation for the operator via a notice (no caller text).
    await notify?.(
      slug,
      `A held reply (${item.id}) on ${item.channelId} expired without action and was dropped. Conversation ${item.sessionId} needs your attention.`,
    );
  }
  return expired;
}

/** Why approving or editing a Gmail draft in Cardea is refused. */
export const GMAIL_DRAFT_REASON = 'Manage this draft in Gmail.';

/**
 * Where a held reply of a channel is approved, edited and sent: `cardea` (the replies operations send
 * it) or `in_gmail` (every Gmail connection, the default account's and another's,
 * `channel.gmail:<account>`: the operator sends the draft from Gmail). The Inbox page (PANT-2943) reads
 * the same answer, so it offers Approve exactly where `replies.approve` would send. Approve-before-send
 * for Gmail (PANT-2940, S13.2b) changes this one place.
 */
export function heldReplySentFrom(channelId: string): 'cardea' | 'in_gmail' {
  return /^channel\.gmail(:|$)/.test(channelId) ? 'in_gmail' : 'cardea';
}

export function createRepliesService(deps: RepliesServiceDeps): RepliesService {
  const nowDate = () => new Date(deps.clock?.now() ?? Date.now());

  const withStore = async <T>(home: HomePath, slug: Slug, fn: (store: Store) => Promise<T>): Promise<T> => {
    const opened = await openReceptionistFile(home, slug);
    try {
      return await fn(opened.store);
    } finally {
      await opened.close();
    }
  };

  const changeLocal = <T>(home: HomePath, slug: Slug, id: string, change: (store: Store) => Promise<T>) =>
    withStore(home, slug, async (store) => {
      if (heldReplySentFrom((await getHeldReply(store, id))?.channelId ?? '') === 'in_gmail')
        return { ok: false as const, reason: GMAIL_DRAFT_REASON };
      return change(store);
    });

  return {
    skipped: (home, slug) => withStore(home, slug, outreachSkips),
    async hold(home, slug, input) {
      const res = await withStore(home, slug, (store) =>
        holdReply(store, {
          sessionId: input.sessionId,
          channelId: input.channelId,
          threadId: input.thread.id,
          threadKind: 'direct',
          inReplyTo: input.inReplyTo ?? null,
          contactId: input.contactId,
          draftText: input.draftText,
          expireDays: input.expireDays,
          now: nowDate(),
        }),
      );
      if (res.ok) {
        await deps.notify?.(slug, `A reply is waiting for your approval on ${input.channelId} (${res.reply.id}).`);
      }
      return res;
    },

    list(home, slug, opts) {
      return withStore(home, slug, async (store) => {
        await runExpiry(store, slug, nowDate(), deps.notify);
        return listHeldReplies(store, opts);
      });
    },

    show(home, slug, id) {
      return withStore(home, slug, async (store) => {
        await runExpiry(store, slug, nowDate(), deps.notify);
        const reply = await getHeldReply(store, id);
        if (reply === undefined) return undefined;
        const conversation = await readConversationLines(store, reply);
        return { reply, conversation };
      });
    },

    edit(home, slug, id, text) {
      return changeLocal(home, slug, id, (store) => editHeldReply(store, id, text, nowDate()));
    },

    async approve(home, slug, id, text) {
      const now = nowDate();
      const claimed = await changeLocal(home, slug, id, (store) =>
        claimHeldReplyForSend(store, id, { ...(text === undefined ? {} : { editedText: text }), now }),
      );
      if (!claimed.ok) return claimed;

      try {
        await deps.deliver(slug, claimed.reply, claimed.textToSend);
      } catch (error) {
        await withStore(home, slug, (store) => releaseHeldReplyClaim(store, id, nowDate())).catch(() => {});
        const msg = error instanceof Error ? error.message : 'delivery failed';
        return { ok: false, reason: `Could not send reply ${id}: ${msg}` };
      }

      const sent = await withStore(home, slug, (store) => markHeldReplySent(store, id, claimed.textToSend, nowDate()));
      deps.resume?.(slug, sent.channelId, sent.sessionId);
      return { ok: true, reply: sent };
    },

    async drop(home, slug, id) {
      const dropped = await changeLocal(home, slug, id, (store) => dropHeldReply(store, id, { now: nowDate() }));
      if (dropped.ok) {
        deps.resume?.(slug, dropped.reply.channelId, dropped.reply.sessionId);
      }
      return dropped;
    },

    expire(home, slug) {
      return withStore(home, slug, (store) => runExpiry(store, slug, nowDate(), deps.notify));
    },
  };
}
