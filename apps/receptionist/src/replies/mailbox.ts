// A mailbox owns its drafts. Give the adapter only the two transitions for its own channel.
import type { HeldReplyDraft } from '../channels/text/runner.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { Store } from '../store/sqlite.js';
import { reviewNeeded } from './review.js';
import {
  claimHeldReplyForSend,
  getHeldReply,
  holdReply,
  markHeldReplySent,
  recordSentReply,
  releaseHeldReplyClaim,
} from './store.js';
import { maySend } from './trust.js';

export function mailboxReplies(store: Store, channelId: string, expireDays: number) {
  return {
    async hold(input: HeldReplyDraft) {
      const held = await holdReply(store, {
        channelId,
        sessionId: input.sessionId,
        threadId: input.thread.id,
        inReplyTo: input.inReplyTo,
        contactId: input.contactId,
        draftText: input.text,
        expireDays,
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
      } catch {
        await releaseHeldReplyClaim(store, id);
        return false;
      }
      await markHeldReplySent(store, id, sent.text, new Date(), true);
      return true;
    },
    async finish(id: string, sent: boolean, text?: string) {
      const now = new Date().toISOString();
      const salt = await ensureContactSalt(store);
      // The operator may have rewritten the draft. Never claim the generated text was sent.
      await store.transaction(async (tx) => {
        const { changes } = await tx.run(
          sent
            ? "UPDATE held_replies SET state='sent', sent_text=?, sent_at=?,updated_at=? WHERE channel_id=? AND id=? AND state='held'"
            : "UPDATE held_replies SET state='dropped', dropped_at=?,updated_at=?,drop_reason=CASE WHEN channel_id LIKE 'channel.imap%' THEN 'imap' ELSE 'gmail' END WHERE channel_id=? AND id=? AND state='held'",
          sent ? [text ?? null, now, now, channelId, id] : [now, now, channelId, id],
        );
        if (sent && changes > 0) await recordSentReply(tx, salt, id);
      });
    },
  };
}
