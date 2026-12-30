// Reading the operator's mailboxes by address before something is sent (s46-gmail, D180): what they wrote to a person by
// hand, in any thread, counts as much as what Cardea sent. The running service has the connections and puts each one's
// search in here; every other process sees what the last search left in the files (`mail_seen`) and that it is no fresh
// look. A search is bounded: ten seconds for all of them together, a few addresses, a few mails each. A live answer and
// what the operator types themselves never come here.
import { connectionKey } from '../channels/connection.js';
import { StoppedError } from '../contracts/outgoing.js';
import { readSettings } from '../settings/service.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { Store } from '../store/sqlite.js';
import { emailsIn } from './emails.js';
import type { FoundMail, MailSearch } from './found-mail.js';
import type { InstallFile, Person } from './person.js';
import { addressIds, threadKey } from './record.js';

/** How long all mailboxes together may take. */
export const MAIL_WAIT_MS = 10_000;
/** The most addresses of one person that are searched. */
export const MAIL_ADDRESSES = 4;
/** What was found is kept this long at most. */
export const MAIL_KEPT_MS = 24 * 60 * 60_000;
const SWEEP_MS = 60 * 60_000;

interface Served {
  readonly store: ReceptionistStore;
  readonly search: MailSearch;
}
const served = new Map<string, Served>();
const keyOf = (home: string, receptionistId: string, channelId: string) =>
  JSON.stringify([home, receptionistId, channelId]);

/** Lets the check search this connection until the returned function is called. */
export function serveMailbox(store: ReceptionistStore, channelId: string, search: MailSearch): () => Promise<void> {
  if (store.install === undefined) return async () => {};
  const key = keyOf(store.install.home, store.receptionistId, channelId);
  const mine: Served = { store, search };
  served.set(key, mine);
  const tidy = () => void sweep(store, Date.now()).catch(() => {});
  // What a process that was killed left behind.
  tidy();
  const timer = setInterval(tidy, SWEEP_MS);
  timer.unref?.();
  return async () => {
    clearInterval(timer);
    if (served.get(key) === mine) served.delete(key);
    for (const table of ['mail_seen', 'mail_looks'])
      await store.run(`delete from ${table} where channel_id = ?`, [channelId]);
  };
}

/** Takes out what was read more than a day ago. */
export async function sweep(store: Store, now: number): Promise<void> {
  const before = [new Date(now - MAIL_KEPT_MS).toISOString()];
  await store.run(
    `delete from mail_seen where not exists (select 1 from mail_looks l
       where l.channel_id = mail_seen.channel_id and l.contact_id = mail_seen.contact_id and l.at >= ?)`,
    before,
  );
  await store.run('delete from mail_looks where at < ?', before);
}

const isGmail = (channelId: string) => /^channel\.gmail(:|$)/.test(channelId);
export const isMail = (channelId: string) => isGmail(channelId) || /^channel\.imap(:|$)/.test(channelId);
const BY_HAND = /^channel\.(linkedin-paste|dm-bridge)(:|$)/;

/** What the mail with somebody was read as. */
export interface MailRead {
  /** Mailboxes that should have been read and were not: nothing goes out. */
  readonly failed: readonly string[];
  /** Those that this process has no connection to: the service will read them. */
  readonly away: readonly string[];
  /** What no search covers, a sentence each: a yes may be given with that shown, a setting never sends. */
  readonly gaps: readonly string[];
}

export const MAIL_FAILED = (channelIds: readonly string[]) =>
  `Not sent: ${channelIds.join(' and ')} could not be read just now, so it is not known what was last said to this person by mail. Nothing goes out to them until it can be. Look at the connection under Channels, then try again.`;

const GAP_CONNECTION = (channelId: string) =>
  `Other mail with this person in ${channelId} was not read: only what Cardea itself heard and sent there is known, not what you wrote by hand.`;
const GAP_MAIL =
  'Other mail with this person was not read: only what Cardea itself heard and sent is known, not what you wrote by hand in another thread.';
const GAP_ADDRESS =
  'This person has a mail address that was not searched, so other mail with them may exist that nobody read.';
const GAP_HAND = 'LinkedIn and pasted messages cannot be read: only what was pasted here is known.';

interface Connection {
  readonly channelId: string;
  readonly file: InstallFile;
}

/** Every mailbox the receptionists of this install are connected to. */
async function connections(files: readonly InstallFile[]): Promise<Connection[]> {
  const found: Connection[] = [];
  for (const file of files) {
    const { document } = await readSettings(file.db);
    for (const entry of document.channels ?? []) {
      const channelId = connectionKey(entry);
      if (isMail(channelId)) found.push({ channelId, file });
    }
  }
  return found;
}

async function replace(
  served: Served,
  salt: string,
  channelId: string,
  address: string,
  mails: readonly FoundMail[],
  now: number,
) {
  const [contactId] = addressIds(salt, { email: address });
  await sweep(served.store, now);
  await served.store.transaction(async (tx) => {
    await tx.run('delete from mail_seen where channel_id = ? and contact_id = ?', [channelId, contactId]);
    for (const mail of mails)
      await tx.run(
        `insert or replace into mail_seen (channel_id, contact_id, ref, thread_id, direction, at, words)
           values (?, ?, ?, ?, ?, ?, ?)`,
        [
          channelId,
          contactId,
          threadKey(salt, channelId, mail.id),
          threadKey(salt, channelId, mail.thread),
          mail.left ? 'left' : 'heard',
          mail.at,
          mail.words === '' ? null : mail.words,
        ],
      );
    await tx.run('insert or replace into mail_looks (channel_id, contact_id, at) values (?, ?, ?)', [
      channelId,
      contactId,
      new Date(now).toISOString(),
    ]);
  });
}

/** Rejects when `work` takes longer, and lets it know. */
async function within<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(stop.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('the mailbox did not answer in time'));
          stop.abort();
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export interface MailLook {
  /** A look not older than this is good enough; left out, nothing is searched and only the gaps are said. */
  readonly maxAgeMs?: number;
  readonly now: number;
  readonly waitMs?: number;
  warn?(error: unknown, message: string): void;
}

/** Searches the mail with these people, where the last look is too old, and says what is still not known. */
export async function readMail(
  files: readonly InstallFile[],
  salt: string,
  {
    home,
    persons,
    emails = [],
    channelId,
  }: { home: string; persons: readonly Person[]; emails?: readonly string[]; channelId?: string },
  { maxAgeMs, now, waitMs = MAIL_WAIT_MS, warn = () => {} }: MailLook,
): Promise<MailRead> {
  const maybe = new Set(persons.flatMap((person) => [...person.maybe]));
  const ids = JSON.stringify([...maybe]);
  const on = new Set<string>(channelId === undefined ? [] : [channelId]);
  const mailIds = new Set(persons.flatMap((person) => [...person.unnamed]));
  const known = new Set(
    [...emails, ...persons.flatMap((person) => [...person.emails])].map((e) => e.trim().toLowerCase()),
  );
  for (const { db } of files) {
    for (const row of await db.all<{ channel: string; contact: string }>(
      `select distinct channel_id as channel, contact_id as contact from message_record
        where contact_id in (select value from json_each(?))`,
      [ids],
    )) {
      on.add(row.channel);
      if (isMail(row.channel)) mailIds.add(row.contact);
    }
  }
  const covered = () => new Set([...known].flatMap((email) => addressIds(salt, { email })));
  // An address they gave in a chat is a tie by its id alone; where their words are kept, it stands there.
  let have = covered();
  if ([...mailIds].some((id) => !have.has(id)))
    for (const { db } of files)
      for (const { words } of await db.all<{ words: string }>(
        `select words from message_record where contact_id in (select value from json_each(?)) and direction = 'heard'
            and words like '%@%' order by at desc limit 50`,
        [ids],
      ))
        for (const email of emailsIn(words))
          if (addressIds(salt, { email }).some((id) => mailIds.has(id))) known.add(email.toLowerCase());
  have = covered();

  const gaps: string[] = [];
  const failed = new Set<string>();
  const away = new Set<string>();
  const addresses = [...known].slice(0, MAIL_ADDRESSES);
  const unsearched = known.size > addresses.length || [...mailIds].some((id) => !have.has(id));
  if (known.size > 0 || mailIds.size > 0) {
    const all = await connections(files);
    const searchable = all.filter((one) => isGmail(one.channelId));
    for (const { channelId: one } of all) if (!isGmail(one)) gaps.push(GAP_CONNECTION(one));
    if (searchable.length > 0) {
      if (unsearched) gaps.push(GAP_ADDRESS);
    } else if (gaps.length === 0 && (emails.length > 0 || [...on].some(isMail))) gaps.push(GAP_MAIL);
    if (maxAgeMs !== undefined && searchable.length > 0 && addresses.length > 0) {
      const oldest = new Date(now - maxAgeMs).toISOString();
      const open = new Set<string>();
      try {
        await within(waitMs, (signal) =>
          Promise.all(
            searchable.flatMap(({ channelId: channel, file }) =>
              addresses.map(async (address) => {
                const last = await file.db.get<{ at: string }>(
                  'select at from mail_looks where channel_id = ? and contact_id = ?',
                  [channel, addressIds(salt, { email: address })[0]],
                );
                if (last !== undefined && last.at >= oldest) return;
                const reader = served.get(keyOf(home, file.receptionistId, channel));
                if (reader === undefined) {
                  away.add(channel);
                  return;
                }
                const key = `${file.receptionistId} ${channel} ${address}`;
                open.add(key);
                try {
                  const mails = await reader.search(address, signal);
                  // Given up meanwhile: what comes late is not written down.
                  if (signal.aborted) return;
                  await replace(reader, salt, channel, address, mails, now);
                  open.delete(key);
                } catch (error) {
                  if (signal.aborted) return;
                  open.delete(key);
                  failed.add(channel);
                  warn(error, 'a mailbox could not be searched before sending');
                }
              }),
            ),
          ),
        );
      } catch (error) {
        warn(error, 'a mailbox did not answer in time before sending');
        for (const key of open) failed.add(key.split(' ')[1] as string);
      }
    }
  }
  if ([...on].some((one) => BY_HAND.test(one))) gaps.push(GAP_HAND);
  return { failed: [...failed], away: [...away], gaps };
}

/** Throws when a mailbox that has to be read was not. */
export function mustBeRead({ failed, away }: MailRead): void {
  const missing = [...failed, ...away];
  if (missing.length > 0) throw new StoppedError(MAIL_FAILED(missing));
}

/** A row of `mail_seen` that no record has. */
export interface SeenMail {
  readonly channelId: string;
  readonly ref: string;
  readonly direction: 'heard' | 'left';
  readonly at: string;
  readonly words: string | null;
}

/** What was found in the mailboxes of one receptionist, newest first; without what its record already has as heard. */
export const seenMail = (db: Store, people: Iterable<string>): Promise<SeenMail[]> =>
  db.all<SeenMail>(
    `select m.channel_id as channelId, m.ref, m.direction, m.at, m.words from mail_seen m
      where m.contact_id in (select value from json_each(?))
        and not exists (select 1 from message_record r where r.channel_id = m.channel_id
          and r.direction = 'heard' and m.direction = 'heard' and r.message_ref = m.ref)
      order by m.at desc`,
    [JSON.stringify([...people])],
  );

/**
 * Whether a mail found in the mailbox is one Cardea sent: the record names its own by another id, so a mail of ours to
 * this person that left within five minutes of it is taken for the same one.
 */
export const isOurs = (at: string, sent: readonly string[]): boolean =>
  sent.some((ours) => Math.abs(Date.parse(ours) - Date.parse(at)) <= 5 * 60_000);

/** How a mail found by a search is named in a mark. */
export const mailName = (receptionistId: string, { channelId, ref }: Pick<SeenMail, 'channelId' | 'ref'>): string =>
  `mail:${receptionistId}:${channelId}:${ref}`;
