// The written messages of one person (s46-gate, PANT-4339): replies held and sent, the mails and pasted messages that
// came in, the lists they were on, and the record of who spoke last. All of it names a person by an address or an id
// of their own, so "forget this person" takes it out of the file of every receptionist of the install.
import { threadKey } from '../outgoing/record.js';
import type { Store } from '../store/sqlite.js';
import { addressTest, idsOfAddress, type RatedItem } from './person-address.js';

const IN = '(select value from json_each(?))';
const list = (values: Iterable<string>): string => JSON.stringify([...new Set(values)]);

/** What one file holds of a person's messages. */
export interface PersonMessages {
  readonly replyIds: readonly string[];
  /** Rows as `channel` and the digest of the thread, the way the record names them. */
  readonly threads: ReadonlySet<string>;
  /** Those of the threads somebody else wrote in too. */
  readonly shared: ReadonlySet<string>;
  readonly inbound: readonly { channel: string; thread: string }[];
  readonly quarantineIds: readonly string[];
  readonly itemIds: readonly string[];
  readonly bookingIds: readonly string[];
  /** Conversations that belong to this person alone. */
  readonly sessions: readonly string[];
  readonly rated: readonly RatedItem[];
  /** Their addresses as they are written in this file. */
  readonly addresses: readonly string[];
  /** A draft of theirs is also in the operator's mailbox, which is not Cardea's to empty. */
  readonly inMailbox: boolean;
}

const rowKey = (salt: string, channel: string, thread: string) => `${channel} ${threadKey(salt, channel, thread)}`;

/** Finds everything `forgetMessages` takes away, and changes nothing. */
export async function messagesOf(
  db: Store,
  salt: string,
  contactIds: readonly string[],
  callIds: readonly string[],
): Promise<PersonMessages> {
  const ids = list(contactIds);
  const calls = list(callIds);
  const theirs = addressTest(salt, contactIds);

  const replies = await db.all<{ id: string; channel: string; thread: string; session: string; state: string }>(
    `select id, channel_id as channel, thread_id as thread, session_id as session, state from held_replies
      where contact_id in ${IN} or session_id in ${IN}`,
    [ids, calls],
  );
  const inbound = (
    await db.all<{ channel: string; thread: string; session: string; address: string }>(
      'select channel_id as channel, thread_id as thread, session_id as session, sender_address as address from inbound_threads',
    )
  ).filter((row) => theirs(row.address));
  const quarantined = (
    await db.all<{ id: string; channel: string; thread: string; address: string }>(
      'select id, channel_id as channel, thread_id as thread, sender_address as address from quarantine',
    )
  ).filter((row) => theirs(row.address));
  const items = (
    await db.all<{ id: string; contact: string; address: string; thread: string | null; channel: string }>(
      `select i.id, i.contact_id as contact, i.address, i.thread, d.connection as channel
         from dispatch_items i join dispatches d on d.id = i.dispatch_id`,
    )
  ).filter((row) => contactIds.includes(row.contact) || theirs(row.address));
  const bookings = (
    await db.all<{ id: string; contact: string; email: string | null; phone: string | null }>(
      'select id, contact_id as contact, attendee_email as email, attendee_phone as phone from booking_requests',
    )
  ).filter((row) => contactIds.includes(row.contact) || theirs(row.email) || theirs(row.phone));
  const recorded = await db.all<{ channel: string; thread: string; session: string | null }>(
    `select distinct channel_id as channel, thread_id as thread, session_id as session from message_record
      where contact_id in ${IN}`,
    [ids],
  );

  const threads = new Set(
    [...replies, ...inbound, ...quarantined, ...items, ...recorded].flatMap(({ channel, thread }) =>
      thread === null || thread === '' ? [] : [rowKey(salt, channel, thread)],
    ),
  );
  const shared = new Set(
    (
      await db.all<{ channel: string; thread: string }>(
        `select distinct channel_id as channel, thread_id as thread from message_record
          where thread_id <> '' and contact_id not in ${IN}`,
        [ids],
      )
    )
      .map(({ channel, thread }) => rowKey(salt, channel, thread))
      .filter((key) => threads.has(key)),
  );
  // A room several people write in is one session under none of their ids: its audit rows are not this person's.
  const sessions = new Set([...replies, ...inbound, ...recorded].flatMap(({ session }) => (session ? [session] : [])));
  const others = await db.all<{ session: string }>(
    `select session_id as session from message_record where session_id in ${IN} and contact_id not in ${IN}
     union select id from calls where id in ${IN} and contact_id not in ${IN}`,
    [list(sessions), ids, list(sessions), ids],
  );
  for (const { session } of others) sessions.delete(session);

  return {
    replyIds: replies.map((row) => row.id),
    threads,
    shared,
    inbound: inbound.map(({ channel, thread }) => ({ channel, thread })),
    quarantineIds: quarantined.map((row) => row.id),
    itemIds: items.map((row) => row.id),
    bookingIds: bookings.map((row) => row.id),
    sessions: [...sessions],
    rated: [
      ...inbound.map(({ channel, thread }): RatedItem => ({ kind: 'thread', channel, id: thread })),
      ...bookings.map(({ id }): RatedItem => ({ kind: 'booking', channel: '', id })),
    ],
    addresses: [
      ...new Set([...inbound, ...quarantined, ...items].map((row) => row.address.trim())),
      ...bookings.flatMap(({ email }) => (theirs(email) ? [(email as string).trim()] : [])),
    ].filter((address) => address !== ''),
    inMailbox: replies.some(
      ({ channel, state }) => state === 'held' && /^channel\.(gmail|imap)(?![\w-])/.test(channel),
    ),
  };
}

/**
 * Everybody something came in from or was queued for since `cutoff`, and everybody with something open however old it
 * is: a reply that waits and has not run out, one whose end is unknown, a place on a list that is still to be written to. None of them is
 * idle, whatever the calls say.
 */
export async function idsWithWork(db: Store, salt: string, cutoff: string, now: string): Promise<Set<string>> {
  const rows = await db.all<{ contact: string | null; address: string | null }>(
    `select null as contact, sender_address as address from inbound_threads where max(received_at, triaged_at) >= ?
     union select null, sender_address from quarantine where quarantined_at >= ?
     union select contact_id, address from dispatch_items where state in ('queued', 'drafted')
       or created_at >= ? or coalesce(sent_at, '') >= ?
     union select contact_id, null from held_replies where (state = 'held' and expires_at > ?) or state = 'sending' or send_unknown = 1
       or created_at >= ? or coalesce(sent_at, '') >= ?`,
    [cutoff, cutoff, cutoff, cutoff, now, cutoff, cutoff],
  );
  return new Set(
    rows.flatMap(({ contact, address }) => [...(contact ? [contact] : []), ...idsOfAddress(salt, address)]),
  );
}

/** The ids these messages have in the audit rows. */
export const auditIds = (found: PersonMessages): string[] => [
  ...found.replyIds,
  ...found.quarantineIds,
  ...found.itemIds,
  ...found.bookingIds,
  ...found.sessions,
];

/** How many messages that is, for the counts the operator sees. */
export const countMessages = (found: PersonMessages): number =>
  found.replyIds.length + found.inbound.length + found.quarantineIds.length + found.itemIds.length;

/** Takes the person out of one table that names a thread by itself. */
async function dropThreads(tx: Store, salt: string, table: string, columns: [string, string], keys: Set<string>) {
  const [channel, thread] = columns;
  const rows = await tx.all<{ channel: string; thread: string }>(
    `select distinct ${channel} as channel, ${thread} as thread from ${table}`,
  );
  for (const row of rows)
    if (keys.has(rowKey(salt, row.channel, row.thread)))
      await tx.run(`delete from ${table} where ${channel} = ? and ${thread} = ?`, [row.channel, row.thread]);
}

/**
 * Deletes a person's messages from one receptionist's file, inside the caller's transaction. A reply that was held goes
 * with its row, so nothing can send it any more. Whoever asked on a list not to be written to stays so: their line
 * keeps the derived id and that one outcome, and no name, address, note or thread.
 */
export async function forgetMessages(
  tx: Store,
  salt: string,
  contactIds: readonly string[],
  callIds: readonly string[],
  found: PersonMessages,
): Promise<void> {
  const ids = list(contactIds);
  const replies = list(found.replyIds);
  const own = new Set([...found.threads].filter((key) => !found.shared.has(key)));

  await tx.run(`delete from held_replies where id in ${IN}`, [replies]);
  await dropThreads(tx, salt, 'thread_heard', ['channel_id', 'thread_id'], new Set(found.threads));
  await dropThreads(tx, salt, 'thread_owners', ['connection', 'thread'], own);
  await dropThreads(tx, salt, 'outreach_skips', ['channel', 'thread'], own);
  for (const { channel, thread } of found.inbound)
    await tx.run('delete from inbound_threads where channel_id = ? and thread_id = ?', [channel, thread]);
  await tx.run(`delete from quarantine where id in ${IN}`, [list(found.quarantineIds)]);
  for (const { kind, channel, id } of found.rated)
    for (const table of ['value_ratings', 'value_kind_tries'])
      await tx.run(`delete from ${table} where item_kind = ? and channel_id = ? and item_id = ?`, [kind, channel, id]);

  const items = list(found.itemIds);
  const asked = list(
    (
      await tx.all<{ id: string }>(
        `select distinct item_id as id from dispatch_outcomes where kind = 'opted_out' and item_id in ${IN}`,
        [items],
      )
    ).map((row) => row.id),
  );
  const of = list(
    (
      await tx.all<{ id: string }>(`select distinct dispatch_id as id from dispatch_items where id in ${IN}`, [items])
    ).map((row) => row.id),
  );
  await tx.run(
    `delete from dispatch_outcomes where item_id in ${IN} and (kind <> 'opted_out' or item_id not in ${IN})`,
    [items, asked],
  );
  await tx.run(
    `update dispatch_outcomes set message_ref = '', thread = null, detail = null, notes = null where item_id in ${IN}`,
    [asked],
  );
  await tx.run(`delete from dispatch_items where id in ${IN} and id not in ${IN}`, [items, asked]);
  await tx.run(
    `update dispatch_items set ref = id, name = null, address = '', note = null, thread = null, reply_id = null,
       wait_reason = null, state = 'closed', claimed_until = null, follow_up_due_at = null where id in ${IN}`,
    [asked],
  );
  // A list with nobody left on it was about them: its wording may say so. The empty shell of one with an "asked not to
  // be written to" stays, without words.
  await tx.run(
    `delete from dispatches where id in ${IN} and not exists (select 1 from dispatch_items i where i.dispatch_id = dispatches.id)`,
    [of],
  );
  await tx.run(
    `update dispatches set reason = '', subject = '', wording = '', follow_up_wording = null, context_json = '[]'
      where id in ${IN} and not exists (select 1 from dispatch_items i where i.dispatch_id = dispatches.id and i.address <> '')`,
    [of],
  );

  await tx.run(`delete from booking_requests where id in ${IN}`, [list(found.bookingIds)]);
  const theirs = addressTest(salt, contactIds);
  for (const row of await tx.all<{ id: string; guests: string }>(
    "select id, guests_json as guests from booking_requests where guests_json is not null and guests_json <> '[]'",
  )) {
    const guests = JSON.parse(row.guests) as { email?: string }[];
    const left = guests.filter(({ email }) => !theirs(email ?? null));
    if (left.length < guests.length)
      await tx.run('update booking_requests set guests_json = ? where id = ?', [JSON.stringify(left), row.id]);
  }

  await tx.run(`delete from message_record where contact_id in ${IN}`, [ids]);
  // What somebody else wrote in one of their conversations: that it was, so nobody writes on top of it, without words.
  await tx.run(`update message_record set words = null where session_id in ${IN}`, [list(callIds)]);
  for (const table of ['mail_seen', 'mail_looks'])
    await tx.run(`delete from ${table} where contact_id in ${IN}`, [ids]);
  await tx.run(`delete from address_ties where contact_id in ${IN} or other_id in ${IN}`, [ids, ids]);
  const subjects = list([...auditIds(found), ...contactIds]);
  await tx.run(`delete from audit_log where subject_id in ${IN} or session_id in ${IN} or contact_id in ${IN}`, [
    subjects,
    subjects,
    ids,
  ]);
  // A mail draft on its way into the mailbox waits in the connection's own store.
  await tx.run(
    `delete from adapter_kv where key like '%pending' and exists
       (select 1 from json_each(?) c where instr(adapter_kv.value, c.value) > 0)`,
    [ids],
  );
}
