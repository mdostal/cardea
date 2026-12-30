// What was heard from a person and what really left to them (s46-record, D180): one durable row per message, call
// and invitation in the receptionist's own file, written at that moment. This, and not the transcript, says who
// spoke last: a transcript is written when a conversation ends, and holds drafts that never went out.
//
// Words are kept only where the recording policy keeps them; without them the day, channel and direction stay.
import { createHmac } from 'node:crypto';
import { deriveContactId } from '../contracts/contact.js';
import { contactIdFor } from '../knowledge/contact-id.js';
import type { Store } from '../store/sqlite.js';

/** Why something leaves (D181). */
export const PURPOSES = ['draft', 'reply', 'first', 'follow_up', 'answer', 'operator', 'call', 'calendar'] as const;
export type Purpose = (typeof PURPOSES)[number];

/** Of a line in a file: the longest that is kept, as the transcript's own cap for one message. */
const WORDS_MAX = 32_000;

export interface RecordedLine {
  /** The address itself, not the contact it is linked to. */
  readonly contactId: string;
  readonly channelId: string;
  readonly threadId?: string | undefined;
  readonly kind?: 'message' | 'call' | 'calendar';
  /** The adapter's reference of a message heard, the send's own id of one that left. */
  readonly ref: string;
  readonly sessionId?: string | undefined;
  readonly at: string;
  /** Absent when the words may not be kept. */
  readonly words?: string | undefined;
}

/**
 * How a thread or a message heard is named here: on some platforms the id of a private chat is the account of the
 * person in it, so neither is written as it is, as a contact's address is not (D58). An id named so already stays.
 */
const DIGEST = /^th_[0-9a-f]{24}$/;
export const threadKey = (salt: string, channelId: string, id: string): string =>
  id === '' || DIGEST.test(id)
    ? id
    : `th_${createHmac('sha256', salt).update(`thread:${channelId}:${id}`, 'utf8').digest('hex').slice(0, 24)}`;

async function insert(
  db: Store,
  salt: string,
  line: RecordedLine,
  direction: 'heard' | 'left',
  purpose: Purpose | null,
) {
  const { changes } = await db.run(
    `insert or ignore into message_record
       (contact_id, channel_id, thread_id, kind, direction, message_ref, session_id, purpose, at, words)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      line.contactId,
      line.channelId,
      threadKey(salt, line.channelId, line.threadId ?? ''),
      line.kind ?? 'message',
      direction,
      direction === 'heard' ? threadKey(salt, line.channelId, line.ref) : line.ref,
      line.sessionId ?? null,
      purpose,
      new Date(line.at).toISOString(),
      line.words?.slice(0, WORDS_MAX) ?? null,
    ],
  );
  return changes > 0;
}

/** A message heard; the same one told twice is one row. True when it was new. */
export const recordHeard = (db: Store, salt: string, line: RecordedLine): Promise<boolean> =>
  insert(db, salt, line, 'heard', null);

/** A message, call or invitation that left. */
export const recordLeft = (db: Store, salt: string, line: RecordedLine & { purpose: Purpose }): Promise<boolean> =>
  insert(db, salt, line, 'left', line.purpose);

/** Adds the session and the words of a message heard, once it is known that they may be kept. */
export async function recordWords(
  db: Store,
  salt: string,
  of: { channelId: string; threadId: string; ref: string },
  add: { sessionId: string; words?: string | undefined },
): Promise<void> {
  await db.run(
    `update message_record set session_id = ?, words = coalesce(?, words)
      where channel_id = ? and thread_id = ? and direction = 'heard' and message_ref = ?`,
    [
      add.sessionId,
      add.words?.slice(0, WORDS_MAX) ?? null,
      of.channelId,
      threadKey(salt, of.channelId, of.threadId),
      threadKey(salt, of.channelId, of.ref),
    ],
  );
}

/** Every id one address has here: a mail address has two, by how it was first met (D58). Unusable: none. */
export function addressIds(salt: string, address: { email?: string | null; phone?: string | null }): string[] {
  const ids = new Set<string>();
  const email = address.email?.trim().toLowerCase();
  if (email) {
    ids.add(deriveContactId(salt, 'email', email));
    ids.add(contactIdFor(salt, 'email', email));
  }
  if (address.phone) {
    try {
      ids.add(contactIdFor(salt, 'phone', address.phone));
    } catch {
      // Words that hold no number, such as "the same one".
    }
  }
  return [...ids];
}

/** Notes that this contact gave an address (on a call, say): it may be theirs, which is enough to stop a message. */
export async function recordTie(
  db: Store,
  salt: string,
  contactId: string,
  address: { email?: string | null; phone?: string | null },
  at: string,
): Promise<void> {
  for (const kind of ['email', 'phone'] as const)
    for (const other of addressIds(salt, { [kind]: address[kind] })) {
      if (other !== contactId)
        await db.run(
          `insert into address_ties (contact_id, other_id, at, kind) values (?, ?, ?, ?)
             on conflict (contact_id, other_id) do update set kind = excluded.kind`,
          [contactId, other, at, kind],
        );
    }
}

/** One row as a reader gets it. */
export interface RecordRow {
  readonly seq: number;
  readonly contactId: string;
  readonly channelId: string;
  readonly threadId: string;
  readonly kind: 'message' | 'call' | 'calendar';
  readonly direction: 'heard' | 'left';
  readonly ref: string;
  readonly purpose: Purpose | null;
  readonly at: string;
  readonly words: string | null;
}

export const RECORD_COLUMNS = `seq, contact_id as contactId, channel_id as channelId, thread_id as threadId, kind, direction,
  message_ref as ref, purpose, at, words`;

/** The newest `limit` rows with any of these addresses, oldest first. */
export async function recordOf(db: Store, contactIds: readonly string[], limit = 40): Promise<RecordRow[]> {
  const rows = await db.all<RecordRow>(
    `select ${RECORD_COLUMNS} from message_record where contact_id in (select value from json_each(?))
      order by at desc, seq desc limit ?`,
    [JSON.stringify(contactIds), limit],
  );
  return rows.reverse();
}
