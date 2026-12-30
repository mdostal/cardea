// A mailbox owns its drafts. Give the adapter only the two transitions for its own channel.
import type { HeldReplyDraft } from '../channels/text/runner.js';
import { type KeptDraft, type KeptMail, SendUnknownError } from '../contracts/outgoing.js';
import { noteMail } from '../outgoing/mailboxes.js';
import { recordTie } from '../outgoing/record.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { Store } from '../store/sqlite.js';
import { setThreadOwner } from '../threads/owners.js';
import { reviewNeeded } from './review.js';
import {
  claimHeldReplyForSend,
  getHeldReply,
  holdReply,
  markHeldReplySent,
  recordSentReply,
  settleFailedSend,
} from './store.js';
import { tidyReply } from './tidy.js';
import { maySend } from './trust.js';

export function mailboxReplies(store: Store, channelId: string, expireDays: number) {
  /** A reply that started a thread is in it from now on: a dispatch finds its answers there, and it is Cardea's. */
  const inThread = async (tx: Store, id: string, thread: string) => {
    if (thread === '') return;
    await tx.run('UPDATE held_replies SET thread_id=? WHERE channel_id=? AND id=?', [thread, channelId, id]);
    const item = await tx.run("UPDATE dispatch_items SET thread=? WHERE reply_id=? AND coalesce(thread, '') <> ?", [
      thread,
      id,
      thread,
    ]);
    if (item.changes > 0) await setThreadOwner(tx, { connection: channelId, thread, owner: 'cardea', by: 'dispatch' });
  };
  // One being sent counts as waiting too: `getHeldReply` says `held` for it.
  const waiting = async (id: string) => {
    const held = await getHeldReply(store, id);
    return held?.channelId === channelId && held.state === 'held' ? held : undefined;
  };
  return {
    waits: async (id: string) => (await waiting(id)) !== undefined,
    async kept(id: string): Promise<KeptDraft | undefined> {
      const held = await waiting(id);
      if (held?.keptMail == null) return undefined;
      return {
        mail: held.keptMail,
        text: held.editedText ?? held.draftText,
        thread: held.threadId,
        session: held.sessionId,
        contactId: held.contactId,
      };
    },
    async keep(id: string, mail: KeptMail, reason: string) {
      const { changes } = await store.run(
        `UPDATE held_replies SET kept_mail=?, stop_reason=?, yes_seen=NULL, updated_at=?
          WHERE channel_id=? AND id=? AND state='held'`,
        [JSON.stringify(mail), reason, new Date().toISOString(), channelId, id],
      );
      return changes > 0;
    },
    placed: (id: string, thread: string, note: string, seen?: string) =>
      store.transaction(async (tx) => {
        await tx.run(
          `UPDATE held_replies SET state='held', kept_mail=NULL, stop_reason=?, yes_seen=?, updated_at=?
            WHERE channel_id=? AND id=? AND state IN ('held','sending')`,
          [note, seen ?? null, new Date().toISOString(), channelId, id],
        );
        await inThread(tx, id, thread);
      }),
    started: (id: string, thread: string) => store.transaction((tx) => inThread(tx, id, thread)),
    contact: async (id: string) => (await waiting(id))?.contactId,
    yes: async (id: string) => (await waiting(id))?.yesSeen ?? undefined,
    async remark(id: string, reason: string) {
      await store.run("UPDATE held_replies SET stop_reason=? WHERE channel_id=? AND id=? AND state='held'", [
        reason,
        channelId,
        id,
      ]);
    },
    async hold(input: HeldReplyDraft & { kept?: KeptMail | undefined; to?: string | undefined }) {
      if (input.to !== undefined)
        await recordTie(
          store,
          await ensureContactSalt(store),
          input.contactId,
          { email: input.to },
          new Date().toISOString(),
        );
      const held = await holdReply(store, {
        channelId,
        sessionId: input.sessionId,
        threadId: input.thread.id,
        inReplyTo: input.inReplyTo,
        contactId: input.contactId,
        draftText: input.text,
        expireDays,
        stopReason: input.stopped,
        keepWords: input.keep,
        keptMail: input.kept,
        mailTo: input.to,
      });
      if (!held.ok) {
        // A restart may follow the insert but precede the mailbox checkpoint.
        const previous = await store.get<{ id: string }>(
          "SELECT id FROM held_replies WHERE session_id=? AND channel_id=? AND in_reply_to=? AND state='held'",
          [input.sessionId, channelId, input.inReplyTo],
        );
        if (previous) return previous.id;
        throw new Error('Reply already waiting');
      }
      return held.reply.id;
    },
    async automatic(
      id: string,
      send: (expected: string, stillAllowed: () => Promise<boolean>) => Promise<{ text: string }>,
    ) {
      const allowed = () => maySend(store, id, channelId);
      if (!(await allowed())) return false;
      // An approval in Human Review is never skipped by sending on its own (PANT-3807).
      const held = await getHeldReply(store, id);
      if (held !== undefined && (await reviewNeeded(store, held))) return false;
      const claim = await claimHeldReplyForSend(store, id);
      if (!claim.ok) return false;
      let sent: { text: string };
      try {
        sent = await send(claim.reply.draftText, allowed);
      } catch (error) {
        await settleFailedSend(store, id, error);
        return error instanceof SendUnknownError;
      }
      await markHeldReplySent(store, id, sent.text, new Date(), { automatic: true });
      return true;
    },
    async finish(id: string, sent: boolean, text?: string, at?: Date, mail?: string) {
      const now = new Date().toISOString();
      const salt = await ensureContactSalt(store);
      // The operator may have rewritten the draft. Never claim the generated text was sent.
      await store.transaction(async (tx) => {
        const { changes } = await tx.run(
          sent
            ? "UPDATE held_replies SET state='sent', sent_text=?, sent_at=?,updated_at=? WHERE channel_id=? AND id=? AND state='held'"
            : "UPDATE held_replies SET state='dropped', dropped_at=?,updated_at=?,drop_reason=CASE WHEN channel_id LIKE 'channel.imap%' THEN 'imap' ELSE 'gmail' END WHERE channel_id=? AND id=? AND state='held'",
          sent ? [text ?? null, at?.toISOString() ?? now, now, channelId, id] : [now, now, channelId, id],
        );
        if (sent && changes > 0) {
          if (mail !== undefined) await noteMail(tx, salt, id, mail);
          await recordSentReply(tx, salt, id);
        }
        if (changes > 0) await tidyReply(tx, salt, id);
      });
    },
  };
}
