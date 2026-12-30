// What a person wrote after a message to them was written (s46-gate, D180). A reply that waited is judged against the
// message it answers, not against the moment it is approved: whoever approves may not have seen what came in between.
// They say that they have with the mark `replies.show` gives, which names the last row of every record at that moment.
// The mark is signed with the install's own key for that one reply and that person, with every account that was known as
// theirs, and for the text it had then: a changed number or text, a mark of another reply, or one from before an account
// was linked says nothing.
//
// The same mark names what of ours was out then (s46-approve): a message of ours the approver was shown may be written
// on top of, any later one may not. And it names what could not be read, so that a yes never covers a gap nobody was
// shown.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Store } from '../store/sqlite.js';
import { mailName, seenMail } from './mailboxes.js';
import type { OutMessage } from './out.js';
import { type InstallFile, type Person, personOf } from './person.js';
import { addressIds, threadKey } from './record.js';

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
  /** The one mail address it goes to. */
  readonly address?: string;
  /** A digest of the text it has in Cardea. */
  readonly text: string;
  /** The subject of a new mail that waits in Cardea; one whose draft lies in a mailbox has it there. */
  readonly subject?: string;
}
/** Who a held reply is for: what is shown before the yes, the mark and the check all mean this person. */
export const heldPerson = (
  files: readonly InstallFile[],
  salt: string,
  { contactId, address }: HeldFor,
): Promise<Person> =>
  address === undefined
    ? personOf(files, salt, [contactId])
    : personOf(files, salt, [contactId, ...addressIds(salt, { email: address })], [address]);

/** The digest `HeldFor.text` is. */
export const textOf = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

export interface NewerMessage {
  readonly channelId: string;
  readonly at: string;
  /** Heard by another receptionist of the install. */
  readonly other: boolean;
  /** How a mark names it, for one that is on no record. */
  readonly name?: string;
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
    text: string;
    address: string | null;
    subject: string | null;
  }>(
    `select channel_id as channel, thread_id as thread, in_reply_to as answers, record_seq as seq, created_at as at,
            contact_id as contact, parts_left as left, coalesce(edited_text, draft_text) as text,
            coalesce(mail_to, json_extract(kept_mail, '$.to')) as address,
            case when json_extract(kept_mail, '$.parent') = '' then json_extract(kept_mail, '$.subject') end as subject
       from held_replies where id = ?`,
    [replyId],
  );
  if (reply === undefined) return undefined;
  const held = {
    replyId,
    contactId: reply.contact,
    text: textOf(reply.text),
    ...(reply.address === null ? {} : { address: reply.address }),
    ...(reply.subject === null ? {} : { subject: reply.subject }),
  };
  const of = { held, partsLeft: Number(reply.left) };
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

/** A send no record has yet is named by itself; the rest by the number of the row. */
const sendKey = (salt: string, sendId: string) =>
  createHmac('sha256', salt).update(`sent:${sendId}`, 'utf8').digest('hex').slice(0, 12);

const signature = (salt: string, held: HeldFor, people: ReadonlySet<string>, rows: string): string =>
  createHmac('sha256', salt)
    .update(JSON.stringify(['seen', held.replyId, held.contactId, held.text, [...people].sort(), rows]), 'utf8')
    .digest('hex');

/**
 * The mark for everything on record now, for whoever approves this one reply. `sends` are those shown with it that no
 * record has: sends, mail found in a mailbox, and what could not be read.
 */
export async function seenMark(
  files: readonly InstallFile[],
  salt: string,
  held: HeldFor,
  sends: readonly string[] = [],
): Promise<string> {
  const parts: string[] = [];
  for (const { receptionistId, db } of files) {
    const row = await db.get<{ seq: number }>('select coalesce(max(seq), 0) as seq from message_record');
    parts.push(`${keyOf(salt, receptionistId)}-${Number(row?.seq ?? 0)}`);
  }
  parts.push(...sends.map((sendId) => `${sendKey(salt, sendId)}-1`));
  const rows = parts.join('.');
  const { maybe } = await heldPerson(files, salt, held);
  return `${rows}_${signature(salt, held, maybe, rows)}`;
}

export const SEEN_MARK = /^[0-9a-f]{12}-\d{1,15}(\.[0-9a-f]{12}-\d{1,15})*_[0-9a-f]{64}$/;

/** What a mark says was seen: up to which row of each record, of whom, and which sends that no record has. */
export interface Seen {
  row(receptionistId: string): number;
  has(out: OutMessage): boolean;
  /** Whether it names this one, which is on no record: a mail that was found, or a gap. */
  names(name: string): boolean;
  readonly people: ReadonlySet<string>;
}
const NOTHING_SEEN: Seen = { row: () => 0, has: () => false, names: () => false, people: new Set() };

/** What a mark names; nothing for one this install did not give for this reply and this person. */
export async function readMark(
  files: readonly InstallFile[],
  salt: string,
  held: HeldFor | undefined,
  mark: string | undefined,
): Promise<Seen> {
  if (held === undefined || mark === undefined || !SEEN_MARK.test(mark)) return NOTHING_SEEN;
  const [rows, signed] = mark.split('_') as [string, string];
  const { maybe } = await heldPerson(files, salt, held);
  const own = signature(salt, held, maybe, rows);
  if (!timingSafeEqual(Buffer.from(signed, 'hex'), Buffer.from(own, 'hex'))) return NOTHING_SEEN;
  const named = new Map(rows.split('.').map((part) => part.split('-') as [string, string]));
  const row = (receptionistId: string) => Number(named.get(keyOf(salt, receptionistId)) ?? 0);
  const names = (name: string) => named.has(sendKey(salt, name));
  return {
    row,
    names,
    has: (out) =>
      out.row === undefined
        ? out.sendId !== undefined && names(out.sendId)
        : maybe.has(out.row.contactId) && out.row.seq <= row(out.receptionistId),
    people: maybe,
  };
}

/**
 * The mark for the same yes given with another text: whoever approves a reply and changes its text in one go has seen
 * what was shown with it. Undefined for a mark that says nothing.
 */
export async function carryMark(
  files: readonly InstallFile[],
  salt: string,
  held: HeldFor,
  mark: string,
  text: string,
): Promise<string | undefined> {
  if ((await readMark(files, salt, held, mark)) === NOTHING_SEEN) return undefined;
  const [rows] = mark.split('_') as [string];
  const { maybe } = await heldPerson(files, salt, held);
  return `${rows}_${signature(salt, { ...held, text: textOf(text) }, maybe, rows)}`;
}

/** Everything heard from these ids after `basis` that `seen` does not name, newest first. */
export async function newerThan(
  files: readonly InstallFile[],
  own: string,
  people: Iterable<string>,
  basis: Basis,
  seen: Seen = NOTHING_SEEN,
): Promise<NewerMessage[]> {
  const ids = JSON.stringify([...people]);
  const shown = JSON.stringify([...seen.people]);
  const found: NewerMessage[] = [];
  for (const { receptionistId, db } of files) {
    const bySeq = receptionistId === own && basis.seq !== undefined;
    const rows = await db.all<{ channelId: string; at: string }>(
      `select channel_id as channelId, at from message_record
        where contact_id in (select value from json_each(?)) and direction = 'heard'
          and not (seq <= ? and contact_id in (select value from json_each(?)))
          and ${bySeq ? 'seq > ?' : 'at > ?'}
        order by seq desc limit 200`,
      [ids, seen.row(receptionistId), shown, bySeq ? (basis.seq as number) : basis.at],
    );
    found.push(...rows.map((row) => ({ ...row, other: receptionistId !== own })));
    for (const mail of await seenMail(db, people)) {
      const name = mailName(receptionistId, mail);
      if (mail.direction === 'heard' && mail.at > basis.at && !seen.names(name))
        found.push({ channelId: mail.channelId, at: mail.at, other: receptionistId !== own, name });
    }
  }
  return found.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}
