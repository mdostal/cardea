// The conversation a held reply belongs to, as the recording policy kept it: shown with the reply and filed
// with Human Review when an approval is asked for (PANT-3807).
import { DM } from '../adapters/channel/dm-bridge.js';
import { LINKEDIN } from '../adapters/channel/linkedin-paste.js';
import type { Store } from '../store/sqlite.js';
import type { StoredHeldReply } from './store.js';

export interface ConversationLine {
  readonly speaker: 'party' | 'receptionist' | 'operator';
  readonly text: string;
  readonly at: string;
}

/** The recording policy controls which turns were kept. For manual pastes,
 * group the per-turn call records by their durable profile thread. */
export async function readConversationLines(store: Store, reply: StoredHeldReply): Promise<ConversationLine[]> {
  return store.all<ConversationLine>(
    `SELECT CASE t.role WHEN 'assistant' THEN 'receptionist' ELSE t.role END AS speaker,
            t.text, c.started_at AS at
       FROM calls c JOIN call_turns t ON t.call_id = c.id
      WHERE c.recording_state != 'off' AND c.contact_id = ? AND c.channel_id = ?
        AND (c.id = ? OR (? IN (?,?) AND c.id IN (
          SELECT session_id FROM held_replies WHERE channel_id = ? AND thread_id = ?
        )))
      ORDER BY c.started_at, c.rowid, t.idx`,
    [reply.contactId, reply.channelId, reply.sessionId, reply.channelId, LINKEDIN, DM, reply.channelId, reply.threadId],
  );
}
