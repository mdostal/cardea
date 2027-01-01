// The conversation a held reply belongs to, as the recording policy kept it: shown with the reply and filed
// with Human Review when an approval is asked for (PANT-3807).
import { DM } from '../adapters/channel/dm-bridge.js';
import { LINKEDIN } from '../adapters/channel/linkedin-paste.js';
import { threadKey } from '../outgoing/record.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { Store } from '../store/sqlite.js';
import type { StoredHeldReply } from './store.js';

export interface ConversationLine {
  readonly speaker: 'party' | 'receptionist' | 'operator';
  readonly text: string;
  readonly at: string;
}

/** The newest lines of a thread that are shown: a mail thread can go on for years. */
const LINES_MAX = 40;

/**
 * The conversation as the recording policy kept it: each message as it was heard, and each of ours as it was sent
 * (s46-record), also while the conversation still runs. A conversation from before that record is read from its
 * transcript; for manual pastes, the per-turn call records are grouped by their durable profile thread.
 */
export async function readConversationLines(store: Store, reply: StoredHeldReply): Promise<ConversationLine[]> {
  const heard = "channel_id = ? and thread_id = ? and direction = 'heard' and words is not null";
  const thread = [reply.channelId, threadKey(await ensureContactSalt(store), reply.channelId, reply.threadId)];
  const recorded = await store.all<ConversationLine>(
    `select case when direction = 'heard' then 'party' when purpose = 'operator' then 'operator' else 'receptionist' end
              as speaker, words as text, at
       from message_record
      where channel_id = ? and thread_id = ? and words is not null
        and at >= (select min(at) from message_record where ${heard})
      order by at, seq`,
    [...thread, ...thread],
  );
  const before = await store.all<ConversationLine>(
    `SELECT CASE t.role WHEN 'assistant' THEN 'receptionist' ELSE t.role END AS speaker,
            t.text, c.started_at AS at
       FROM calls c JOIN call_turns t ON t.call_id = c.id
      WHERE c.recording_state != 'off' AND c.contact_id = ? AND c.channel_id = ?
        AND (c.id = ? OR (? IN (?,?) AND c.id IN (
          SELECT session_id FROM held_replies WHERE channel_id = ? AND thread_id = ?
        )))
        AND c.id NOT IN (SELECT session_id FROM message_record WHERE ${heard} AND session_id IS NOT NULL)
      ORDER BY c.started_at, c.rowid, t.idx`,
    [
      reply.contactId,
      reply.channelId,
      reply.sessionId,
      reply.channelId,
      LINKEDIN,
      DM,
      reply.channelId,
      reply.threadId,
      ...thread,
    ],
  );
  return [...before, ...recorded].slice(-LINES_MAX);
}
