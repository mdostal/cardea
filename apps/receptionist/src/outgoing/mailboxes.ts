// Reading the operator's mailboxes by address before something is sent (s46-gmail, s46-imap, D180): what they wrote to a person by
// hand, in any thread, counts as much as what Cardea sent. The running service has the connections and puts each one's
// search in here; every other process sees what the last search left in the files (`mail_seen`) and that it is no fresh
// look. A search is bounded: ten seconds for all of them together, a few addresses, a few mails each. A live answer and
// what the operator types themselves never come here.
import { connectionKey } from '../channels/connection.js';
import { mailAddress, mailboxOf, spellingsOf } from '../contracts/mail-address.js';
import { StoppedError } from '../contracts/outgoing.js';
import { readSettings } from '../settings/service.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { Store } from '../store/sqlite.js';
import { emailsIn } from './emails.js';
import { gapFolder, type MailFound, type MailGap, type MailSearch, MailUnreadError } from './found-mail.js';
import type { InstallFile, Person } from './person.js';
import { addressIds, threadKey } from './record.js';

/** How long all mailboxes together may take. */
export const MAIL_WAIT_MS = 10_000;
/** The most addresses of one person that are searched. */
export const MAIL_ADDRESSES = 4;
/** What was found is kept this long at most. */
export const MAIL_KEPT_MS = 24 * 60 * 60_000;
const SWEEP_MS = 60 * 60_000;

/** A search nobody waits for is tried again after this long, twice as long each time it fails, up to the most. */
export const PAUSE_MS = 30_000;
export const PAUSE_MAX_MS = 5 * 60_000;
/** The most ways to write one address that are asked for. */
const SPELLINGS = 12;

interface Served {
  readonly store: ReceptionistStore;
  readonly search: MailSearch;
  /** Of the people whose search failed: how often, and when it is tried again. */
  readonly pauses: Map<string, { times: number; until: number; why?: string }>;
  /** Searches under way, for those who may share one. */
  readonly running: Map<string, Promise<void>>;
}
const served = new Map<string, Served>();
const keyOf = (home: string, receptionistId: string, channelId: string) =>
  JSON.stringify([home, receptionistId, channelId]);

/** Lets the check search this connection until the returned function is called. */
export function serveMailbox(store: ReceptionistStore, channelId: string, search: MailSearch): () => Promise<void> {
  if (store.install === undefined) return async () => {};
  const key = keyOf(store.install.home, store.receptionistId, channelId);
  const mine: Served = { store, search, pauses: new Map(), running: new Map() };
  served.set(key, mine);
  const tidy = () => void sweep(store, Date.now()).catch(() => {});
  // What a process that was killed left behind.
  tidy();
  const timer = setInterval(tidy, SWEEP_MS);
  timer.unref?.();
  return async () => {
    clearInterval(timer);
    // First, so that a search still under way writes nothing more; what it wrote just before goes with the rest.
    if (served.get(key) === mine) served.delete(key);
    await store.transaction((tx) => clearMail(tx, channelId));
  };
}

/** Takes out what searches found: of one connection, or all of it (at a start, and from a copy). */
export async function clearMail(store: Store, channelId?: string): Promise<void> {
  for (const table of ['mail_seen', 'mail_looks'])
    await store.run(`delete from ${table} where channel_id = coalesce(?, channel_id)`, [channelId ?? null]);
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

export const isMail = (channelId: string) => /^channel\.(gmail|imap)(:|$)/.test(channelId);
const BY_HAND = /^channel\.(linkedin-paste|dm-bridge)(:|$)/;

/** Something no search covers. A mark names it by `name`: the same gap with newer mail in it is another one. */
export interface Gap {
  readonly text: string;
  readonly name: string;
}

/** What the mail with somebody was read as. */
export interface MailRead {
  /** Mailboxes that should have been read and were not: nothing goes out. */
  readonly failed: readonly string[];
  /** What a failed one said about it and what to do, where it did, a clause each. */
  readonly why: ReadonlyMap<string, string>;
  /** Those that this process has no connection to: the service will read them. */
  readonly away: readonly string[];
  /** What no search covers, a sentence each: a yes may be given with that shown, a setting never sends. */
  readonly gaps: readonly Gap[];
}

const LOOK = 'Look at the connection under Channels, then try again.';
export const MAIL_FAILED = (channelIds: readonly string[], why?: ReadonlyMap<string, string>) => {
  const said = [...new Set(channelIds.flatMap((channelId) => why?.get(channelId) ?? LOOK))];
  return `Not sent: ${channelIds.join(' and ')} could not be read just now, so it is not known what was last said to this person by mail. Nothing goes out to them until it can be. ${said.join(' ')}`;
};
const SLOW = (channelId: string) =>
  `${channelId} did not answer in time. Try again in a minute; if it stays so, look at the connection under Channels.`;
/** What was wrong and what the operator can do about it, in words of ours. */
function troubleOf(channelId: string, error: unknown): string | undefined {
  if (!(error instanceof MailUnreadError)) return undefined;
  if (error.trouble === 'sign_in')
    return `The mail server of ${channelId} refused the sign-in. Enter the app password again under Channels, then try again.`;
  if (error.trouble === 'connections')
    return `The mail server of ${channelId} allows no further connection just now: Cardea needs two at the same time. Close another mail program that uses this mailbox, or ask your mail provider for more connections, then try again.`;
  return `${channelId} has no folder "${error.folder ?? ''}". Set the exact name of the folder in the settings of this connection under Channels, then try again.`;
}

const GAP_MAIL =
  'Other mail with this person was not read: only what Cardea itself heard and sent is known, not what you wrote by hand in another thread.';
const GAP_ADDRESS =
  'This person has a mail address that was not searched, so other mail with them may exist that nobody read.';
const GAP_UNCLEAR = (channelId: string) =>
  `In ${channelId} there is mail with this person that Cardea cannot tell apart, so a newer one may exist that was not read.`;
const GAP_SAID: Readonly<Record<Exclude<MailGap, `folder:${string}`>, (channelId: string) => string>> = {
  folders: (channelId) =>
    `Not every folder of ${channelId} could be searched, so mail with this person may lie in one that was not read.`,
  spelling: (channelId) =>
    `In ${channelId} mail with this person may stand under their address with other dots or a tag, which this mail server cannot be asked for.`,
};
const GAP_FOLDERS = (channelId: string, names: readonly string[]) =>
  `In ${channelId} ${names.length === 1 ? 'the folder' : 'the folders'} ${names.map((name) => `"${name}"`).join(', ')} could not be read, so mail with this person may lie there.`;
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

/** One mailbox's name (`mailboxOf`) with the ways it is written: they are searched together. */
interface Address {
  readonly name: string;
  /** The ids of those that are known, which the rows are kept under. */
  readonly ids: readonly string[];
  readonly spellings: readonly string[];
}

async function replace(
  reader: Served,
  key: string,
  salt: string,
  channelId: string,
  { ids }: Address,
  { mails, unclear, gaps = [] }: MailFound,
  now: number,
) {
  await sweep(reader.store, now);
  await reader.store.transaction(async (tx) => {
    // The connection may have been closed while this waited.
    if (served.get(key) !== reader) throw new Error('the mailbox was disconnected');
    for (const contactId of ids) {
      await tx.run('delete from mail_seen where channel_id = ? and contact_id = ?', [channelId, contactId]);
      for (const mail of mails)
        await tx.run(
          `insert or replace into mail_seen (channel_id, contact_id, ref, mail, thread_id, direction, at, words)
             values (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            channelId,
            contactId,
            threadKey(salt, channelId, mail.id),
            mailKey(salt, mail.id),
            threadKey(salt, channelId, mail.thread),
            mail.left ? 'left' : 'heard',
            mail.at,
            mail.words === '' ? null : mail.words,
          ],
        );
      await tx.run('insert or replace into mail_looks (channel_id, contact_id, at, unclear) values (?, ?, ?, ?)', [
        channelId,
        contactId,
        new Date(now).toISOString(),
        [...(unclear === undefined ? [] : [unclear]), ...gaps].join(' ') || null,
      ]);
    }
  });
}

/** How a mail of a mailbox is named here, whichever connection it was seen on. */
export const mailKey = (salt: string, id: string): string => threadKey(salt, 'mail', id);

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
  /** Nobody waits for it: a search that failed is not tried again before its pause is over, and one under way is shared. */
  readonly patient?: boolean;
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
  { maxAgeMs, now, waitMs = MAIL_WAIT_MS, patient = false, warn = () => {} }: MailLook,
): Promise<MailRead> {
  const maybe = new Set(persons.flatMap((person) => [...person.maybe]));
  const ids = JSON.stringify([...maybe]);
  const on = new Set<string>(channelId === undefined ? [] : [channelId]);
  const mailIds = new Set(persons.flatMap((person) => [...person.unnamed]));
  const known = new Set([...emails, ...persons.flatMap((person) => [...person.emails])]);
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
          if (addressIds(salt, { email }).some((id) => mailIds.has(id))) known.add(email);
  have = covered();

  const gaps: Gap[] = [];
  const gap = (text: string, more = '') => gaps.push({ text, name: `gap:${text}${more}` });
  const failed = new Set<string>();
  const why = new Map<string, string>();
  const away = new Set<string>();
  const written = new Map<string, Set<string>>();
  let unsearched = [...mailIds].some((id) => !have.has(id));
  for (const email of known) {
    const address = mailAddress(email);
    // One no mailbox can be asked for is said, and holds nobody up for good.
    if (address === undefined) unsearched = true;
    else written.set(mailboxOf(address), (written.get(mailboxOf(address)) ?? new Set()).add(address));
  }
  const addresses: Address[] = [...written].slice(0, MAIL_ADDRESSES).map(([name, as]) => {
    const spellings = [...new Set([...as, ...[...as].flatMap(spellingsOf)])];
    if (spellings.length > SPELLINGS) unsearched = true;
    return {
      name,
      ids: [...new Set([...as].flatMap((email) => addressIds(salt, { email }).slice(0, 1)))],
      spellings: spellings.slice(0, SPELLINGS),
    };
  });
  if (written.size > addresses.length) unsearched = true;
  if (known.size > 0 || mailIds.size > 0) {
    const searchable = await connections(files);
    if (searchable.length > 0) {
      if (unsearched) gap(GAP_ADDRESS);
    } else if (emails.length > 0 || [...on].some(isMail)) gap(GAP_MAIL);
    if (maxAgeMs !== undefined && searchable.length > 0 && addresses.length > 0) {
      const oldest = new Date(now - maxAgeMs).toISOString();
      const open = new Map<string, () => void>();
      const look = async ({ channelId: channel, file }: Connection, address: Address, signal: AbortSignal) => {
        const rows = await file.db.all<{ at: string }>(
          'select at from mail_looks where channel_id = ? and contact_id in (select value from json_each(?))',
          [channel, JSON.stringify(address.ids)],
        );
        if (rows.length === address.ids.length && rows.every(({ at }) => at >= oldest)) return;
        const key = keyOf(home, file.receptionistId, channel);
        const reader = served.get(key);
        if (reader === undefined) {
          away.add(channel);
          return;
        }
        const { pauses, running } = reader;
        const { name } = address;
        const failure = pauses.get(name);
        if (patient && failure !== undefined && failure.until > now) {
          failed.add(channel);
          if (failure.why !== undefined) why.set(channel, failure.why);
          return;
        }
        const lost = (said = SLOW(channel)) => {
          failed.add(channel);
          why.set(channel, said);
          const times = (failure?.times ?? 0) + 1;
          pauses.set(name, { times, until: now + Math.min(PAUSE_MS * 2 ** (times - 1), PAUSE_MAX_MS), why: said });
        };
        const one = `${file.receptionistId} ${channel} ${name}`;
        open.set(one, lost);
        try {
          const shared = patient ? running.get(name) : undefined;
          const work =
            shared ??
            (async () => {
              const found = await reader.search(address.spellings, signal);
              // Given up meanwhile: what comes late is not written down.
              if (signal.aborted) throw new Error('the search was given up');
              await replace(reader, key, salt, channel, address, found, now);
            })();
          if (shared === undefined) running.set(name, work);
          try {
            await work;
          } finally {
            if (running.get(name) === work) running.delete(name);
          }
          if (signal.aborted) return;
          open.delete(one);
          pauses.delete(name);
        } catch (error) {
          if (signal.aborted) return;
          open.delete(one);
          lost(troubleOf(channel, error) ?? LOOK);
          warn(error, 'a mailbox could not be searched before sending');
        }
      };
      try {
        await within(waitMs, (signal) =>
          Promise.all(searchable.flatMap((at) => addresses.map((address) => look(at, address, signal)))),
        );
      } catch (error) {
        warn(error, 'a mailbox did not answer in time before sending');
        for (const lost of open.values()) lost();
      }
    }
    for (const { channelId: channel, file } of searchable) {
      const ids = JSON.stringify(addresses.flatMap((address) => address.ids));
      const odd = await file.db.all<{ unclear: string }>(
        `select distinct unclear from mail_looks where unclear is not null and channel_id = ?
            and contact_id in (select value from json_each(?)) order by unclear`,
        [channel, ids],
      );
      const said = [...new Set(odd.flatMap((one) => one.unclear.split(' ')))];
      const apart = said.filter((one) => !(one in GAP_SAID) && gapFolder(one) === undefined);
      if (apart.length > 0) gap(GAP_UNCLEAR(channel), apart.map((one) => ` ${one}`).join(''));
      const named = said.flatMap((one) => gapFolder(one) ?? []).sort();
      if (named.length > 0) gap(GAP_FOLDERS(channel, named));
      for (const name of ['folders', 'spelling'] as const) if (said.includes(name)) gap(GAP_SAID[name](channel));
    }
  }
  if ([...on].some((one) => BY_HAND.test(one))) gap(GAP_HAND);
  return { failed: [...failed], why, away: [...away], gaps };
}

/** Throws when a mailbox that has to be read was not. */
export function mustBeRead({ failed, away, why }: MailRead): void {
  const missing = [...failed, ...away];
  if (missing.length > 0) throw new StoppedError(MAIL_FAILED(missing, why));
}

/** A mail a search found; one that the record already has as heard is left out. */
export interface SeenMail {
  readonly channelId: string;
  readonly ref: string;
  /** The mail itself, whichever connection found it. */
  readonly mail: string;
  readonly direction: 'heard' | 'left';
  readonly at: string;
  readonly words: string | null;
}

/** What was found in the mailboxes of one receptionist, newest first. */
export const seenMail = (db: Store, people: Iterable<string>): Promise<SeenMail[]> =>
  db.all<SeenMail>(
    `select m.channel_id as channelId, m.ref, m.mail, m.direction, m.at, m.words from mail_seen m
      where m.contact_id in (select value from json_each(?))
        and not exists (select 1 from message_record r where r.channel_id = m.channel_id
          and r.direction = 'heard' and m.direction = 'heard' and r.message_ref = m.ref)
      group by m.channel_id, m.ref order by m.at desc`,
    [JSON.stringify([...people])],
  );

/** A mail that left in Cardea's name; `known` when it is known which one of the mailbox it is. */
export interface OwnMail {
  readonly at: string;
  readonly known: boolean;
}
const SAME_SEND_MS = 5 * 60_000;

/**
 * Those the operator wrote by hand. Cardea's own are known by their id (`own`). Of a send whose id is not known, because
 * nobody can say how it ended or an earlier version sent it, the one mail nearest to it is taken for it, within five
 * minutes.
 */
export function byHand(found: readonly SeenMail[], own: ReadonlySet<string>, sent: readonly OwnMail[]): SeenMail[] {
  const left = found.filter((mail) => mail.direction === 'left' && !own.has(mail.mail));
  const taken = new Set<string>();
  const far = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b));
  for (const { at } of sent.filter((one) => !one.known)) {
    const [near] = left
      .filter((mail) => !taken.has(mail.mail) && far(mail.at, at) <= SAME_SEND_MS)
      .sort((a, b) => far(a.at, at) - far(b.at, at));
    if (near) taken.add(near.mail);
  }
  return left.filter((mail) => !taken.has(mail.mail));
}

/** Notes which mail of the mailbox a reply became. */
export async function noteMail(db: Store, salt: string, replyId: string, id: string): Promise<void> {
  await db.run('update held_replies set mail_ref = ? where id = ?', [mailKey(salt, id), replyId]);
}

/** How a mail found by a search is named in a mark. */
export const mailName = (receptionistId: string, { channelId, ref }: Pick<SeenMail, 'channelId' | 'ref'>): string =>
  `mail:${receptionistId}:${channelId}:${ref}`;
