// A mailbox owns its drafts. Give the adapter only the two transitions for its own channel.
import type { HeldReplyDraft } from '../channels/text/runner.js';
import type { Store } from '../store/sqlite.js';
import { holdReply } from './store.js';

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
    async finish(id: string, sent: boolean) {
      const now = new Date().toISOString();
      // The operator may have rewritten the draft. Never claim the generated text was sent.
      await store.run(
        sent
          ? "UPDATE held_replies SET state='sent', sent_at=?,updated_at=? WHERE channel_id=? AND id=? AND state='held'"
          : "UPDATE held_replies SET state='dropped', dropped_at=?,updated_at=?,drop_reason=CASE WHEN channel_id LIKE 'channel.imap%' THEN 'imap' ELSE 'gmail' END WHERE channel_id=? AND id=? AND state='held'",
        [now, now, channelId, id],
      );
    },
  };
}
