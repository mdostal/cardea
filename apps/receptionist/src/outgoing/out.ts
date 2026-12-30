// What of ours is out to a person without an answer (s46-gate, s46-approve): read from the record of every receptionist
// and from the install's list of sends. The gate stops on it, and `replies show` shows it, so that a yes can name it.
import { createHmac } from 'node:crypto';
import { FIXED_PARTS, type Outgoing, replyPart } from './message.js';
import type { InstallFile } from './person.js';
import { RECORD_COLUMNS, type RecordRow } from './record.js';
import type { OutgoingSends } from './sends.js';

/** One message of ours that nobody has answered yet. */
export interface OutMessage {
  readonly ref: string;
  readonly channelId: string;
  readonly at: string;
  readonly receptionistId: string;
  /** Another receptionist of the install wrote it: only its channel and its day are said. */
  readonly other: boolean;
  /** What it said, where the words were kept; never those of another receptionist. */
  readonly words: string | null;
  /** The row of its record and whose id it went to; none for one that is only on the list of sends. */
  readonly row?: { readonly seq: number; readonly contactId: string };
  /** The send, for one handed over that no record has. */
  readonly sendId?: string;
}

export interface Between {
  /** Ours since they were last heard, newest first. */
  readonly open: readonly OutMessage[];
  /** When they were last heard, and by whom: another value later means they wrote in between. */
  readonly heard: string;
}

/** The id of one part of the answer to a message heard: the same part is the same send. */
export const answerId = (
  salt: string,
  receptionistId: string,
  { channelId, thread }: Pick<Outgoing, 'channelId' | 'thread'>,
  ref: string,
  part: string,
): string =>
  `ans_${createHmac('sha256', salt)
    .update(JSON.stringify([receptionistId, channelId, thread, ref, part]), 'utf8')
    .digest('hex')
    .slice(0, 24)}`;

/**
 * The fixed lines of the message this one answers belong to it, and so do the parts of this very reply that left before
 * its rest was held: they are not "on top of" anything.
 */
export const together = (
  salt: string,
  receptionistId: string,
  message: Pick<Outgoing, 'channelId' | 'thread' | 'answers'>,
  partsLeft = 0,
): string[] => {
  const { answers } = message;
  if (answers === undefined) return [];
  const parts = [...FIXED_PARTS, ...Array.from({ length: partsLeft }, (_, n) => replyPart(n))];
  return parts.map((part) => answerId(salt, receptionistId, message, answers.ref, part));
};

/** What was last said between us and one person, over every receptionist and channel. `skip`: refs that do not count. */
export async function saidBetween(
  files: readonly InstallFile[],
  sends: Pick<OutgoingSends, 'leftTo'>,
  own: string,
  maybe: Iterable<string>,
  skip: ReadonlySet<string> = new Set(),
): Promise<Between> {
  const people = [...maybe];
  let heard: { at: string; key: string } | undefined;
  const left: OutMessage[] = [];
  const recorded = new Set<string>();
  for (const { receptionistId, db } of files) {
    const rows = await db.all<RecordRow>(
      `select ${RECORD_COLUMNS} from message_record where contact_id in (select value from json_each(?))
         order by at desc, seq desc limit 200`,
      [JSON.stringify(people)],
    );
    const last = rows.find((row) => row.direction === 'heard');
    if (last && (heard === undefined || last.at > heard.at))
      heard = { at: last.at, key: `${receptionistId}:${last.seq}` };
    for (const row of rows) {
      if (row.direction !== 'left') continue;
      recorded.add(row.ref);
      if (row.purpose === 'calendar' || skip.has(row.ref)) continue;
      // Within one file the order of writing decides; it also holds for two within one millisecond.
      if (last && (last.at > row.at || (last.at === row.at && last.seq > row.seq))) continue;
      const other = receptionistId !== own;
      left.push({
        ref: row.ref,
        channelId: row.channelId,
        at: row.at,
        receptionistId,
        other,
        words: other ? null : row.words,
        row: { seq: Number(row.seq), contactId: row.contactId },
      });
    }
  }
  // Handed over and not on any record yet: a crash, or another process.
  for (const send of await sends.leftTo(people)) {
    if (recorded.has(send.messageRef) || skip.has(send.messageRef) || skip.has(send.sendId)) continue;
    left.push({
      ref: send.messageRef,
      channelId: send.channelId,
      at: send.at,
      receptionistId: send.receptionistId,
      other: send.receptionistId !== own,
      words: null,
      sendId: send.sendId,
    });
  }
  return {
    open: left
      .filter(({ at }) => heard === undefined || at >= heard.at)
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)),
    heard: heard?.key ?? '',
  };
}
