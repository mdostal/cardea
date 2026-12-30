import { DM } from '../adapters/channel/dm-bridge.js';
import { LINKEDIN } from '../adapters/channel/linkedin-paste.js';
// Held replies service (s6-replies-that-wait, D61): coordinates storing, listing, showing,
// editing, approving (atomic single-send), dropping, and expiring held replies, plus notifying the
// operator through the notices dispatcher.
import { type Autonomy, draftsIn, effectiveAutonomy, sendsOnApproval, storedAutonomy } from '../channels/autonomy.js';
import { connectionKey } from '../channels/connection.js';
import type { ThreadRef } from '../contracts/channel.js';
import { SendUnknownError, StoppedError } from '../contracts/outgoing.js';
import { withInstallFiles } from '../outgoing/files.js';
import { basisOf, carryMark } from '../outgoing/newer.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import { openReceptionistFile, type ReceptionistStore } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import { type ConversationLine, readConversationLines } from './conversation.js';
import { outreachSkips } from './outreach.js';
import { HUMAN_REVIEW_REASON, reviewNeeded } from './review.js';
import { NOTHING_SHOWN, readShown, type Shown } from './shown.js';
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
  type SendHow,
  type StoredHeldReply,
  settleFailedSend,
} from './store.js';

export type { ConversationLine };

/** The reply, its conversation, and what was out and came in since: to be read before a yes. */
export interface HeldReplyWithConversation extends Shown {
  readonly reply: StoredHeldReply;
  readonly conversation: readonly ConversationLine[];
  /** What a yes here does; null for a reply that waits no more. */
  readonly yes: YesDoes | null;
}

/**
 * `sends` it; `writes` a mail draft that Cardea kept into the mailbox, on a connection that only drafts;
 * `in_human_review`: the yes is given there; `by_hand`: it is sent in the mailbox or the app, not from here.
 */
export const YES_DOES = ['sends', 'writes', 'in_human_review', 'by_hand'] as const;
export type YesDoes = (typeof YES_DOES)[number];

type Answer = { ok: true } | { ok: false; reason: string };

/** The connections a receptionist has stored, and whether it may respond at all (PANT-2940). */
export interface MailConnections {
  channels: readonly {
    id: string;
    account?: string | undefined;
    audience: 'operator_only' | 'guests';
    autonomy?: Autonomy | undefined;
  }[];
  responding: boolean;
}

export interface RepliesServiceDeps {
  /** Delivers an approved held reply to its channel thread. */
  deliver(slug: Slug, reply: StoredHeldReply, text: string, how?: SendHow): Promise<void>;
  /**
   * Sends a held reply the platform holds as a draft (a Gmail draft, PANT-2940), once approved: the
   * text that left, as the platform held it. Only the running service has the channel to do it.
   */
  sendHeld?(slug: Slug, reply: StoredHeldReply, how?: SendHow): Promise<{ text: string }>;
  /** Writes a mail draft that Cardea kept into the mailbox, once approved on a connection that only drafts. */
  writeHeld?(slug: Slug, reply: StoredHeldReply, how?: SendHow): Promise<void>;
  /**
   * Asks the running service to approve a held reply this process cannot send itself (a CLI
   * process); undefined when no service runs.
   */
  forward?(home: HomePath, slug: Slug, id: string, text?: string, seen?: string): Promise<Answer | undefined>;
  /** Reads the stored connections; without it no Gmail draft is ever sent from here. */
  mailConnections?(store: Store): Promise<MailConnections>;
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
      stopReason?: string | undefined;
      keepWords?: boolean | undefined;
      partsLeft?: number | undefined;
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
    opts?: SendHow,
  ): Promise<{ ok: true; reply: StoredHeldReply } | { ok: false; reason: string }>;
  drop(
    home: HomePath,
    slug: Slug,
    id: string,
  ): Promise<{ ok: true; reply: StoredHeldReply } | { ok: false; reason: string }>;
  expire(home: HomePath, slug: Slug): Promise<StoredHeldReply[]>;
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

/** Mailbox drafts belong to the operator, including on named accounts. */
const isImap = (channelId: string) => /^channel\.imap(:|$)/.test(channelId);
/** A draft that lies in the mailbox; one that Cardea keeps itself is edited, dropped and approved here (s46-approve). */
const inMailbox = (reply: Pick<StoredHeldReply, 'channelId' | 'keptMail'> | undefined) =>
  reply !== undefined && reply.keptMail === null && (isImap(reply.channelId) || isGmail(reply.channelId));
const IMAP_DRAFT_REASON = 'Manage this draft in your IMAP mail client. Cardea cannot send it.';
const isGmail = (channelId: string) => /^channel\.gmail(:|$)/.test(channelId);

/** Why approving or editing a Gmail draft in Cardea is refused. */
export const GMAIL_DRAFT_REASON = 'Manage this draft in Gmail.';

/**
 * Where a held reply of a channel is approved, edited and sent: `cardea` (the replies operations send
 * it) or `in_gmail` (every Gmail connection, the default account's and another's,
 * `channel.gmail:<account>`: the operator sends the draft from Gmail). The Inbox page (PANT-2943) reads
 * the same answer, so it offers Approve exactly where `replies.approve` would send. This is the answer
 * from the channel alone; `replySentFrom` also reads the connection's autonomy mode (PANT-2940).
 */
export function heldReplySentFrom(channelId: string): 'cardea' | 'in_gmail' | 'in_imap' | 'manual' {
  if (isImap(channelId)) return 'in_imap';
  if (channelId === DM || channelId === LINKEDIN) return 'manual';
  return isGmail(channelId) ? 'in_gmail' : 'cardea';
}

/**
 * Whether Cardea may send this held Gmail draft on approval (PANT-2940, D88): only while its
 * connection is in approve-before-send or auto-screen, and nothing holds it at observe-only.
 * Undefined for a reply that is not a mail. A draft that Cardea kept (s46-approve) may also be approved on a connection
 * that only drafts, IMAP too: `write` then says that the yes writes it into the mailbox and sends nothing.
 */
async function mailSendCheck(
  store: Store,
  slug: Slug,
  id: string,
  read: RepliesServiceDeps['mailConnections'],
): Promise<{ ok: true; write?: true } | { ok: false; reason: string } | undefined> {
  const reply = await getHeldReply(store, id);
  if (reply === undefined || !(isGmail(reply.channelId) || isImap(reply.channelId))) return undefined;
  const kept = reply.keptMail !== null;
  if (isImap(reply.channelId) && !kept) return { ok: false, reason: IMAP_DRAFT_REASON };
  if (read === undefined) return { ok: false, reason: GMAIL_DRAFT_REASON };
  const { channels, responding } = await read(store);
  const entry = channels.find((c) => connectionKey(c) === reply.channelId);
  if (entry === undefined)
    return {
      ok: false,
      reason: `${reply.channelId} is no longer connected; ${kept ? 'copy this draft or drop it' : 'manage this draft in Gmail'}.`,
    };
  const now = effectiveAutonomy(entry, responding);
  if (sendsOnApproval(now.mode) && isGmail(reply.channelId)) return { ok: true };
  if (kept) {
    if (draftsIn(now.mode)) return { ok: true, write: true };
    return { ok: false, reason: `${reply.channelId} only observes now: Cardea neither writes nor sends this draft.` };
  }
  const stored = storedAutonomy(entry);
  if (sendsOnApproval(stored)) {
    const until =
      now.heldBy === 'operator_only'
        ? 'it serves guests'
        : 'the level is responding and response_rules.may_respond is true';
    return {
      ok: false,
      reason: `${reply.channelId} only observes until ${until}; manage this draft in Gmail.`,
    };
  }
  return {
    ok: false,
    reason: `Cardea does not send on ${reply.channelId} (${stored}): send or delete this draft in Gmail, or let Cardea send what you approve with cardea settings set ${slug} autonomy.${reply.channelId} approve_before_send.`,
  };
}

/**
 * Where approving this held reply sends it, now (PANT-2940, PANT-2943): `cardea` when
 * `replies.approve` would send it (any channel the replies operations send on, or a Gmail draft whose
 * connection is in approve_before_send or auto_screen and not held at observe-only), else `in_gmail`.
 */
export async function replySentFrom(
  store: Store,
  slug: Slug,
  replyId: string,
  read: RepliesServiceDeps['mailConnections'],
): Promise<'cardea' | 'in_gmail' | 'in_imap' | 'manual'> {
  const reply = await getHeldReply(store, replyId);
  if (!reply) return 'cardea';
  if (reply.keptMail !== null) return 'cardea';
  const where = heldReplySentFrom(reply.channelId);
  if (where !== 'in_gmail') return where;
  return (await mailSendCheck(store, slug, replyId, read))?.ok ? 'cardea' : 'in_gmail';
}

/** Whether a yes makes Cardea itself send it now: that is what Human Review is asked about. */
export async function cardeaSends(
  store: Store,
  slug: Slug,
  replyId: string,
  read: RepliesServiceDeps['mailConnections'],
): Promise<boolean> {
  const mail = await mailSendCheck(store, slug, replyId, read);
  return mail === undefined
    ? (await replySentFrom(store, slug, replyId, read)) === 'cardea'
    : mail.ok && mail.write !== true;
}

async function yesDoes(
  store: Store,
  slug: Slug,
  reply: StoredHeldReply,
  read: RepliesServiceDeps['mailConnections'],
): Promise<YesDoes> {
  const mail = await mailSendCheck(store, slug, reply.id, read);
  if (mail?.ok === false || heldReplySentFrom(reply.channelId) === 'manual') return 'by_hand';
  if (mail?.write === true) return 'writes';
  return (await reviewNeeded(store, reply)) ? 'in_human_review' : 'sends';
}

export function createRepliesService(deps: RepliesServiceDeps): RepliesService {
  const nowDate = () => new Date(deps.clock?.now() ?? Date.now());

  const withStore = async <T>(home: HomePath, slug: Slug, fn: (store: ReceptionistStore) => Promise<T>): Promise<T> => {
    const opened = await openReceptionistFile(home, slug);
    try {
      return await fn(opened.store);
    } finally {
      await opened.close();
    }
  };

  const changeLocal = <T>(home: HomePath, slug: Slug, id: string, change: (store: Store) => Promise<T>) =>
    withStore(home, slug, async (store) => {
      // Gmail holds the draft: it is edited or dropped there, and sent only by an approval (PANT-2940).
      const reply = await getHeldReply(store, id);
      if (inMailbox(reply))
        return { ok: false as const, reason: isImap(reply?.channelId ?? '') ? IMAP_DRAFT_REASON : GMAIL_DRAFT_REASON };
      return change(store);
    });

  /** Keeps what came of a send that failed, and says it. */
  async function notSent(home: HomePath, slug: Slug, reply: StoredHeldReply, error: unknown) {
    await withStore(home, slug, (store) => settleFailedSend(store, reply.id, error, nowDate())).catch(() => {});
    if (error instanceof SendUnknownError) deps.resume?.(slug, reply.channelId, reply.sessionId);
    const msg = error instanceof Error ? error.message : 'delivery failed';
    return {
      ok: false as const,
      reason:
        error instanceof StoppedError || error instanceof SendUnknownError
          ? msg
          : `Could not send reply ${reply.id}: ${msg}`,
    };
  }

  /** The answer of the running service, when this process holds no connections and one runs. */
  async function byService(home: HomePath, slug: Slug, id: string, text?: string, seen?: string) {
    const forwarded = await deps.forward?.(home, slug, id, text, seen);
    if (forwarded === undefined || !forwarded.ok) return forwarded;
    const reply = await withStore(home, slug, (store) => getHeldReply(store, id));
    return reply === undefined ? { ok: false as const, reason: `No held reply ${id}.` } : { ok: true as const, reply };
  }

  /** The yes as it counts for the text given with it, which whoever gave it saw what was shown for. */
  const withText = (
    home: HomePath,
    slug: Slug,
    id: string,
    text: string | undefined,
    how: SendHow,
  ): Promise<SendHow> =>
    text === undefined || how.seen === undefined
      ? Promise.resolve(how)
      : withStore(home, slug, async (store) => {
          const salt = await ensureContactSalt(store);
          const { seen: mark, ...rest } = how;
          const held = (await basisOf(store, salt, id))?.held;
          const seen =
            held === undefined || mark === undefined
              ? undefined
              : // A record that cannot be read stops the send itself, with its reason.
                await withInstallFiles(store, (files) => carryMark(files, salt, held, mark, text)).catch(
                  () => undefined,
                );
          return seen === undefined ? rest : { ...rest, seen };
        });

  /**
   * Sends one approved Gmail draft, once: claimed first, so a second approval finds it taken. With `write` the mail is
   * one Cardea kept on a connection that only drafts: it goes into the mailbox and the reply waits on, saying so.
   */
  async function approveMail(
    home: HomePath,
    slug: Slug,
    id: string,
    how: SendHow,
    { text, write = false }: { text?: string | undefined; write?: boolean | undefined } = {},
  ): Promise<{ ok: true; reply: StoredHeldReply } | { ok: false; reason: string }> {
    const forwarded = await byService(home, slug, id, text, how.seen);
    if (forwarded !== undefined) return forwarded;
    const { sendHeld, writeHeld } = deps;
    if (sendHeld === undefined || (write && writeHeld === undefined))
      return { ok: false, reason: 'The receptionist service must be running to send an approved reply.' };
    const carried = await withText(home, slug, id, text, how);
    const claimed = await withStore(home, slug, (store) =>
      claimHeldReplyForSend(store, id, { ...(text === undefined ? {} : { editedText: text }), now: nowDate() }),
    );
    if (!claimed.ok) return claimed;
    if (write && writeHeld !== undefined) {
      try {
        await writeHeld(slug, claimed.reply, carried);
      } catch (error) {
        return notSent(home, slug, claimed.reply, error);
      }
      const placed = await withStore(home, slug, (store) => getHeldReply(store, id));
      return placed === undefined ? { ok: false, reason: `No held reply ${id}.` } : { ok: true, reply: placed };
    }
    let sent: string;
    try {
      ({ text: sent } = await sendHeld(slug, claimed.reply, carried));
    } catch (error) {
      return notSent(home, slug, claimed.reply, error);
    }
    // What left is the draft as Gmail held it, the operator's edits included.
    const reply = await withStore(home, slug, (store) => markHeldReplySent(store, id, sent, nowDate()));
    deps.resume?.(slug, reply.channelId, reply.sessionId);
    return { ok: true, reply };
  }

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
          stopReason: input.stopReason,
          keepWords: input.keepWords,
          partsLeft: input.partsLeft,
          now: nowDate(),
        }),
      );
      if (res.ok) {
        await deps.notify?.(
          slug,
          `A reply is waiting for your approval on ${input.channelId} (${res.reply.id}).${input.stopReason ? ` ${input.stopReason}` : ''}`,
        );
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
        // The mark first: a message that comes in while the lines are read is not named by it.
        const shown =
          reply.state === 'held' ? await readShown(store, reply, { now: nowDate().getTime() }) : NOTHING_SHOWN;
        const conversation = await readConversationLines(store, reply);
        const yes = reply.state === 'held' ? await yesDoes(store, slug, reply, deps.mailConnections) : null;
        return { reply, conversation, ...shown, yes };
      });
    },

    edit(home, slug, id, text) {
      return changeLocal(home, slug, id, (store) => editHeldReply(store, id, text, nowDate()));
    },

    async approve(home, slug, id, text, how = {}) {
      // With Human Review on for this kind, the approval is given there, for the exact text (PANT-3807).
      // A yes that only writes a draft sends nothing: it needs none there, and nobody would be asked for one.
      const { held, waits, mail } = await withStore(home, slug, async (store) => {
        const held = await getHeldReply(store, id);
        const mail = await mailSendCheck(store, slug, id, deps.mailConnections);
        const writes = mail?.ok === true && mail.write === true;
        return { held, mail, waits: held?.state === 'held' && !writes && (await reviewNeeded(store, held)) };
      });
      if (waits) return { ok: false, reason: HUMAN_REVIEW_REASON };
      if (mail !== undefined) {
        if (!mail.ok) return mail;
        if (text !== undefined && inMailbox(held))
          return { ok: false, reason: 'Edit this draft in Gmail; approving sends it as Gmail holds it.' };
        return approveMail(home, slug, id, how, { text, write: mail.write });
      }
      const forwarded = await byService(home, slug, id, text, how.seen);
      if (forwarded !== undefined) return forwarded;
      const now = nowDate();
      const carried = await withText(home, slug, id, text, how);
      const claimed = await changeLocal(home, slug, id, (store) =>
        claimHeldReplyForSend(store, id, { ...(text === undefined ? {} : { editedText: text }), now }),
      );
      if (!claimed.ok) return claimed;

      try {
        await deps.deliver(slug, claimed.reply, claimed.textToSend, carried);
      } catch (error) {
        return notSent(home, slug, claimed.reply, error);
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
