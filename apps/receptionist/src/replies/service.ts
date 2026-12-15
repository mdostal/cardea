// Held replies service (s6-replies-that-wait, D61): coordinates storing, listing, showing,
// editing, approving (atomic single-send), dropping, and expiring held replies, plus notifying the
// operator through the notices dispatcher.
import type { ThreadRef } from '../contracts/channel.js';
import { openReceptionistFile } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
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

/** Reads the conversation lines for a session from `call_events` (plain text, never HTML). */
async function readConversationLines(store: Store, sessionId: string): Promise<ConversationLine[]> {
  const rows = await store.all<{ type: string; at: string; data_json: string }>(
    `SELECT type, at, data_json FROM call_events
     WHERE session_id = ? AND type IN ('turn.party', 'turn.receptionist', 'turn.operator')
     ORDER BY seq ASC`,
    [sessionId],
  );
  const lines: ConversationLine[] = [];
  for (const row of rows) {
    try {
      const data = JSON.parse(row.data_json) as { text?: unknown };
      if (typeof data.text !== 'string' || data.text.length === 0) continue;
      const speaker = row.type === 'turn.party' ? 'party' : row.type === 'turn.operator' ? 'operator' : 'receptionist';
      lines.push({ speaker, text: data.text, at: row.at });
    } catch {
      // Ignore malformed event rows.
    }
  }
  return lines;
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
      if ((await getHeldReply(store, id))?.channelId === 'channel.gmail')
        return { ok: false as const, reason: 'Manage this draft in Gmail.' };
      return change(store);
    });

  return {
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
        const conversation = await readConversationLines(store, reply.sessionId);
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
