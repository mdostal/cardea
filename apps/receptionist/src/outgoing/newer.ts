// What a person wrote after a message to them was written (s46-gate, D180). A reply that waited is judged against the
// message it answers, not against the moment it is approved: whoever approves may not have seen what came in between.
// They say that they have with the mark `replies.show` gives, which names the last row of every record at that moment.
// The mark is signed with the install's own key for that one reply and that person, with every account that was known as
// theirs: a changed number, a mark of another reply, or one from before an account was linked says nothing.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Store } from '../store/sqlite.js';
import { type InstallFile, personOf } from './person.js';
import { threadKey } from './record.js';

/** Up to where the conversation had been read when the message was written. */
export interface Basis {
  readonly at: string;
  /** The row of the receptionist's own record; without it the time decides. */
  readonly seq?: number;
  /** The held reply it is, and who it was held for: a mark counts for these alone. */
  readonly held?: HeldFor;
  /** How many parts of this very reply left before the rest was held. */
  readonly partsLeft?: number;
}

export interface HeldFor {
  readonly replyId: string;
  readonly contactId: string;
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
    contact: string;
    left: number;
  }>(
    `select channel_id as channel, thread_id as thread, in_reply_to as answers, record_seq as seq, created_at as at,
            contact_id as contact, parts_left as left
       from held_replies where id = ?`,
    [replyId],
  );
  if (reply === undefined) return undefined;
  const of = { held: { replyId, contactId: reply.contact }, partsLeft: Number(reply.left) };
  const heard =
    reply.answers === null
      ? undefined
      : await store.get<{ seq: number; at: string }>(
          `select seq, at from message_record
            where channel_id = ? and thread_id = ? and direction = 'heard' and message_ref = ?`,
          [reply.channel, threadKey(salt, reply.channel, reply.thread), threadKey(salt, reply.channel, reply.answers)],
        );
  if (heard !== undefined) return { ...of, at: heard.at, seq: Number(heard.seq) };
  return { ...of, at: reply.at, ...(reply.seq === null ? {} : { seq: Number(reply.seq) }) };
}

const keyOf = (salt: string, receptionistId: string) =>
  createHmac('sha256', salt).update(`seen:${receptionistId}`, 'utf8').digest('hex').slice(0, 12);

async function signature(files: readonly InstallFile[], salt: string, held: HeldFor, rows: string): Promise<string> {
  const { maybe } = await personOf(files, salt, [held.contactId]);
  return createHmac('sha256', salt)
    .update(JSON.stringify(['seen', held.replyId, held.contactId, [...maybe].sort(), rows]), 'utf8')
    .digest('hex');
}

/** The mark for everything on record now, for whoever approves this one reply. */
export async function seenMark(files: readonly InstallFile[], salt: string, held: HeldFor): Promise<string> {
  const parts: string[] = [];
  for (const { receptionistId, db } of files) {
    const row = await db.get<{ seq: number }>('select coalesce(max(seq), 0) as seq from message_record');
    parts.push(`${keyOf(salt, receptionistId)}-${Number(row?.seq ?? 0)}`);
  }
  const rows = parts.join('.');
  return `${rows}_${await signature(files, salt, held, rows)}`;
}

export const SEEN_MARK = /^[0-9a-f]{12}-\d{1,15}(\.[0-9a-f]{12}-\d{1,15})*_[0-9a-f]{64}$/;

/** The rows a mark names; none for one this install did not give for this reply and this person. */
async function rowsSeen(
  files: readonly InstallFile[],
  salt: string,
  held: HeldFor | undefined,
  mark: string | undefined,
): Promise<Map<string, string>> {
  if (held === undefined || mark === undefined || !SEEN_MARK.test(mark)) return new Map();
  const [rows, signed] = mark.split('_') as [string, string];
  const own = await signature(files, salt, held, rows);
  if (!timingSafeEqual(Buffer.from(signed, 'hex'), Buffer.from(own, 'hex'))) return new Map();
  return new Map(rows.split('.').map((part) => part.split('-') as [string, string]));
}

/** Everything heard from these ids after `basis` that `seen` does not name, newest first. */
export async function newerThan(
  files: readonly InstallFile[],
  own: string,
  salt: string,
  people: Iterable<string>,
  basis: Basis,
  seen?: string,
): Promise<NewerMessage[]> {
  const ids = JSON.stringify([...people]);
  const marks = await rowsSeen(files, salt, basis.held, seen);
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
