// Where a meeting's chat is kept (PANT-2758): the one module that reads and writes `meeting_chat`. An
// import (PANT-2758) and the live reader (PANT-2761) both add through `add`, which stores each message
// once by its dedupe key, and contact extraction (PANT-2759) reads through `list`.
//
// Author and text are outside text: stored as text, never interpreted here, never logged.
import { newOpaqueId } from '../../log/audit.js';
import type { Store } from '../../store/sqlite.js';
import type { MeetingChatMessage, MeetingChatSource, StoredChatMessage } from './types.js';

interface Row {
  id: string;
  meeting_id: string;
  seq: number;
  author: string;
  at: string;
  text: string;
  source: MeetingChatSource;
  dedupe_key: string;
}

const toMessage = (row: Row): StoredChatMessage => ({
  id: row.id,
  meetingId: row.meeting_id,
  seq: Number(row.seq),
  author: row.author,
  at: row.at,
  text: row.text,
  source: row.source,
  dedupeKey: row.dedupe_key,
});

export interface ChatAddResult {
  /** The messages stored now, in order. */
  added: number;
  /** Messages that were stored already, or came twice in what was given. */
  duplicates: number;
}

export interface MeetingChatStore {
  /**
   * Stores the messages of one meeting that it does not hold yet, in the order given and in one
   * transaction. Every message must name `meetingId`.
   */
  add(meetingId: string, messages: readonly MeetingChatMessage[]): Promise<ChatAddResult>;
  /** The messages of one meeting in the order they were stored, after `after` (a `seq`). */
  list(meetingId: string, page: { limit: number; after?: number }): Promise<StoredChatMessage[]>;
  count(meetingId: string): Promise<number>;
  /** How many of `keys` the meeting's chat holds already. */
  known(meetingId: string, keys: readonly string[]): Promise<number>;
}

export function createMeetingChatStore(db: Store, now: () => number = Date.now): MeetingChatStore {
  return {
    add: (meetingId, messages) =>
      db.transaction(async (tx) => {
        const at = new Date(now()).toISOString();
        const last = await tx.get<{ seq: number | null }>(
          'select max(seq) as seq from meeting_chat where meeting_id = ?',
          [meetingId],
        );
        let seq = Number(last?.seq ?? 0);
        let added = 0;
        for (const message of messages) {
          if (message.meetingId !== meetingId) throw new Error('a chat message names another meeting');
          const stored = await tx.run(
            `insert into meeting_chat (id, meeting_id, seq, author, at, text, source, dedupe_key, created_at)
               values (?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (meeting_id, dedupe_key) do nothing`,
            [
              newOpaqueId(),
              meetingId,
              seq + 1,
              message.author,
              message.at,
              message.text,
              message.source,
              message.dedupeKey,
              at,
            ],
          );
          if (stored.changes > 0) {
            seq++;
            added++;
          }
        }
        return { added, duplicates: messages.length - added };
      }),

    list: async (meetingId, { limit, after = 0 }) =>
      (
        await db.all<Row>(
          `select id, meeting_id, seq, author, at, text, source, dedupe_key from meeting_chat
             where meeting_id = ? and seq > ? order by seq limit ?`,
          [meetingId, after, limit],
        )
      ).map(toMessage),

    known: async (meetingId, keys) =>
      Number(
        (
          await db.get<{ n: number }>(
            'select count(*) as n from meeting_chat where meeting_id = ? and dedupe_key in (select value from json_each(?))',
            [meetingId, JSON.stringify(keys)],
          )
        )?.n ?? 0,
      ),

    count: async (meetingId) =>
      Number(
        (await db.get<{ n: number }>('select count(*) as n from meeting_chat where meeting_id = ?', [meetingId]))?.n ??
          0,
      ),
  };
}
