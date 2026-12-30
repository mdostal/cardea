// What a person wrote after a message to them was written (s46-gate, D180). A reply that waited is judged against the
// message it answers, not against the moment it is approved: whoever approves may not have seen what came in between.
// They say that they have with the mark `replies.show` gives, which names the last row of every record at that moment.
import { createHmac } from 'node:crypto';
import type { Store } from '../store/sqlite.js';
import type { InstallFile } from './person.js';
import { threadKey } from './record.js';

/** Up to where the conversation had been read when the message was written. */
export interface Basis {
  readonly at: string;
  /** The row of the receptionist's own record; without it the time decides. */
  readonly seq?: number;
}

export interface NewerMessage {
  readonly channelId: string;
  readonly at: string;
  /** Heard by another receptionist of the install. */
  readonly other: boolean;
}

/** The message a held reply answers, or the moment it was written; undefined when there is no such reply. */
export async function basisOf(store: Store, salt: string, replyId: string): Promise<Basis | undefined> {
  const reply = await store.get<{
    channel: string;
    thread: string;
    answers: string | null;
    seq: number | null;
    at: string;
  }>(
    `select channel_id as channel, thread_id as thread, in_reply_to as answers, record_seq as seq, created_at as at
       from held_replies where id = ?`,
    [replyId],
  );
  if (reply === undefined) return undefined;
  const heard =
    reply.answers === null
      ? undefined
      : await store.get<{ seq: number; at: string }>(
          `select seq, at from message_record
            where channel_id = ? and thread_id = ? and direction = 'heard' and message_ref = ?`,
          [reply.channel, threadKey(salt, reply.channel, reply.thread), threadKey(salt, reply.channel, reply.answers)],
        );
  if (heard !== undefined) return { at: heard.at, seq: Number(heard.seq) };
  return { at: reply.at, ...(reply.seq === null ? {} : { seq: Number(reply.seq) }) };
}

const keyOf = (salt: string, receptionistId: string) =>
  createHmac('sha256', salt).update(`seen:${receptionistId}`, 'utf8').digest('hex').slice(0, 12);

/** The mark for everything on record now. */
export async function seenMark(files: readonly InstallFile[], salt: string): Promise<string> {
  const parts: string[] = [];
  for (const { receptionistId, db } of files) {
    const row = await db.get<{ seq: number }>('select coalesce(max(seq), 0) as seq from message_record');
    parts.push(`${keyOf(salt, receptionistId)}-${Number(row?.seq ?? 0)}`);
  }
  return parts.join('.');
}

export const SEEN_MARK = /^[0-9a-f]{12}-\d{1,15}(\.[0-9a-f]{12}-\d{1,15})*$/;

/** Everything heard from these ids after `basis` that `seen` does not name, newest first. */
export async function newerThan(
  files: readonly InstallFile[],
  own: string,
  salt: string,
  people: Iterable<string>,
  basis: Basis,
  seen = '',
): Promise<NewerMessage[]> {
  const ids = JSON.stringify([...people]);
  const marks = new Map(seen.split('.').map((part) => part.split('-') as [string, string]));
  const found: NewerMessage[] = [];
  for (const { receptionistId, db } of files) {
    const bySeq = receptionistId === own && basis.seq !== undefined;
    const rows = await db.all<{ channelId: string; at: string }>(
      `select channel_id as channelId, at from message_record
        where contact_id in (select value from json_each(?)) and direction = 'heard' and seq > ?
          and ${bySeq ? 'seq > ?' : 'at > ?'}
        order by seq desc limit 20`,
      [ids, Number(marks.get(keyOf(salt, receptionistId)) ?? 0), bySeq ? (basis.seq as number) : basis.at],
    );
    found.push(...rows.map((row) => ({ ...row, other: receptionistId !== own })));
  }
  return found.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}
