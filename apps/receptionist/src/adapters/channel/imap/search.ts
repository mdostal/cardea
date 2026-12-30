// The mail with one person for the check before sending (s46-imap, D180), on a connection of its own: the first one
// waits for new mail for minutes, and one connection can only do one thing. The whole mailbox is searched, as at Gmail:
// the sent folder and the one Cardea works from, then the folder that holds all mail where there is one, otherwise every
// other folder but junk, trash and drafts. All are opened for reading only, so nothing on the server changes and no mail
// is marked as read. What the search did not reach or could not tell is said, never taken for nothing.
import { createHash } from 'node:crypto';
import type { ImapFlow, SearchObject } from 'imapflow';
import PostalMime from 'postal-mime';
import { mailAddress, mailboxOf, oneMailbox } from '../../../contracts/mail-address.js';
import {
  type FoundMail,
  type MailFound,
  type MailGap,
  type MailSearch,
  MailUnreadError,
} from '../../../outgoing/found-mail.js';
import { between, firstMessageId, header, type Part, plain, shorten } from '../gmail/mail.js';
import type { ImapConfig } from './descriptor.js';

export const hash = (id: string) => createHash('sha256').update(id).digest('hex');

/** The connection is kept this long for the next search. */
export const KEEP_MS = 60_000;
/** The newest matches of a folder whose headers are read, and how many of those are kept with their words. */
export const HEADERS_READ = 100;
const MAILS = 8;
/** Of more matches than this not even the day is asked for. */
export const DATES_READ = 2000;
/** The most folders looked into. After `FOLDERS_MS`, counted from when the search was asked for, no further one is begun. */
export const FOLDERS = 40;
const FOLDERS_MS = 6_000;
/** Mail at Google can be written with other dots, which no search finds: so many mails at Google are looked through. */
export const GOOGLE_READ = 300;
/** A mail whose own date is further than this from when the server got it does not say when it was written. */
const APART_MS = 24 * 60 * 60_000;
/** As much of a mail as is asked for to have its first words. */
const WORDS_BYTES = 32 * 1024;
const HEADERS = [
  'From',
  'Sender',
  'To',
  'Cc',
  'Bcc',
  'Date',
  'Auto-Submitted',
  'Message-ID',
  'In-Reply-To',
  'References',
  'Received',
  'Delivered-To',
];
const uid = { uid: true } as const;
const NOT_SEARCHED = /^\\(?:junk|trash|drafts|flagged|important)$/i;

/** The first mail of the thread, as this one names it. */
export const rootOf = (p: Part): string | undefined =>
  firstMessageId(['references', 'in-reply-to', 'message-id'].map((name) => header(p, name)).join(' '));

const ownId = (headers: Part['headers']) => firstMessageId(header({ mimeType: '', headers }, 'message-id'));

/** A mail that was sent has the same id on every connection and in every folder that has it. */
export function sentId(s: ImapConfig, validity: string, n: number, headers: Part['headers'], folder = s.sent): string {
  return hash(ownId(headers) ?? JSON.stringify([s.host, s.address, folder, validity, n]));
}

/** The first words a person wrote, without what they quote. */
async function wordsOf(source: Buffer | undefined): Promise<string> {
  if (!source) return '';
  const { text } = await PostalMime.parse(source, { forceRfc822Attachments: true });
  return shorten(plain({ mimeType: 'text/plain', body: { data: Buffer.from(text ?? '').toString('base64url') } }));
}

/** Newest first. */
const newestFirst = (a: { at: string }, b: { at: string }) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0);

interface Hit {
  readonly n: number;
  readonly mail: FoundMail;
  readonly messageId?: string | undefined;
}

async function look(client: ImapFlow, s: ImapConfig, names: readonly string[], until: number): Promise<MailFound> {
  const who = new Set(names.map((name) => mailboxOf(mailAddress(name) ?? name)));
  const own = mailboxOf(mailAddress(s.address) ?? s.address.toLowerCase());
  const atGoogle = names.some((name) => oneMailbox(mailAddress(name) ?? name));
  /** By the mail itself, so that one that lies in two folders is one. */
  const sent = new Map<string, FoundMail>();
  const heard: FoundMail[] = [];
  const known = new Set<string>();
  const gaps = new Set<MailGap>();
  /** When the newest came that could not be read; a word sorts after every time. */
  let odd: string | undefined;
  const unclear = (what: string) => {
    odd = odd !== undefined && odd > what ? odd : what;
  };

  async function search(query: SearchObject): Promise<number[]> {
    const found = await client.search(query, { ...uid, strict: true });
    if (!found) throw new Error('Mailbox search failed');
    return found;
  }
  const fields = (folder: string, name: string): SearchObject[] => [
    ...(folder === s.sent ? [] : [{ from: name }]),
    { to: name },
    { cc: name },
    { bcc: name },
  ];

  /** The mails of the folder now open that may be with them, no more than `HEADERS_READ` or `GOOGLE_READ`. */
  async function matches(folder: string): Promise<{ uids: number[]; cut: boolean }> {
    const exact = await search({ or: names.flatMap((name) => fields(folder, name)) });
    if (atGoogle) {
      const near = await search({ or: ['@gmail.com', '@googlemail.com'].flatMap((name) => fields(folder, name)) });
      const all = new Set([...exact, ...near]);
      if (all.size <= GOOGLE_READ) return { uids: [...all], cut: false };
      gaps.add('spelling');
    }
    if (exact.length <= HEADERS_READ) return { uids: exact, cut: false };
    // A folder counts in the order mails were put in, which is not when they came: mail filed later stands last.
    const dated = exact.sort((a, b) => b - a).slice(0, DATES_READ);
    const rows = await client.fetchAll(dated, { internalDate: true }, uid);
    const at = (date: Date | string | undefined) => (date ? new Date(date).getTime() : Number.NaN);
    const byDay = rows.map((row) => ({ n: row.uid, at: at(row.internalDate) }));
    if (rows.length < dated.length || byDay.some((row) => !Number.isFinite(row.at))) unclear('part');
    if (exact.length > dated.length) unclear('many');
    byDay.sort((a, b) => (Number.isFinite(b.at) ? b.at : Infinity) - (Number.isFinite(a.at) ? a.at : Infinity));
    return { uids: byDay.slice(0, HEADERS_READ).map((row) => row.n), cut: true };
  }

  async function read(folder: string): Promise<void> {
    const validity = String((await client.mailboxOpen(folder, { readOnly: true })).uidValidity);
    const { uids, cut } = await matches(folder);
    if (uids.length === 0) return;
    const rows = await client.fetchAll(uids, { flags: true, internalDate: true, headers: HEADERS }, uid);
    // A server that gives less than it was asked for has not said everything.
    if (new Set(rows.map((row) => row.uid)).size < uids.length) unclear('part');
    const hits: Hit[] = [];
    for (const row of rows) {
      const headers = (await PostalMime.parse(row.headers ?? '')).headers.map(({ key, value }) => ({
        name: key,
        value,
      }));
      const got = row.internalDate ? new Date(row.internalDate).getTime() : Number.NaN;
      if (headers.length === 0 || !Number.isFinite(got)) {
        unclear('part');
        continue;
      }
      if (row.flags?.has('\\Draft') && folder !== s.sent) continue;
      const p: Part = { mimeType: '', headers };
      const wrote = header(p, 'date');
      const written = wrote === '' ? got : Date.parse(wrote.replace(/\([^()]*\)/g, ' '));
      const far = !(Math.abs(written - got) <= APART_MS);
      // The later of the two, but never one that is still to come.
      const at = String(far && written > got && written <= Date.now() ? written : got);
      const messageId = ownId(headers);
      // What was sent from here and filed elsewhere never came in through a mail server, or is from this address.
      const from = between(
        { id: 'x', threadId: 'x', labelIds: [], internalDate: at, snippet: '', payload: { headers: byFrom(headers) } },
        new Set([own]),
      );
      const ours = from !== undefined && !('unclear' in from);
      const left =
        folder === s.sent ||
        ours ||
        (header(p, 'received') === '' && header(p, 'delivered-to') === '' && !fromThem(p, who));
      const id = left
        ? sentId(s, validity, row.uid, headers, folder)
        : folder === s.label
          ? `${validity}_${row.uid}`
          : hash(JSON.stringify([folder, validity, row.uid]));
      const mail = between(
        {
          id,
          threadId: hash(rootOf(p) ?? id),
          labelIds: left ? ['SENT'] : row.flags?.has('$Junk') ? ['SPAM'] : [],
          internalDate: at,
          snippet: '',
          payload: { headers },
        },
        who,
      );
      if (mail === undefined) continue;
      if ('unclear' in mail) unclear(mail.unclear);
      else {
        if (far) unclear(mail.at);
        // An answer has to have come when it says; one of ours is held against the send either way.
        if (!far || mail.left) hits.push({ n: row.uid, mail, messageId });
      }
    }
    if (cut && hits.length === 0) unclear('many');
    // The same mail as in a folder before this one: the row Cardea knows it by stays.
    const fresh = hits.filter(({ mail, messageId }) => mail.left || messageId === undefined || !known.has(messageId));
    for (const { mail, messageId } of fresh) if (!mail.left && messageId !== undefined) known.add(messageId);
    const kept = fresh.sort((a, b) => newestFirst(a.mail, b.mail)).slice(0, MAILS);
    if (kept.length === 0) return;
    const sources = await client.fetchAll(
      kept.map(({ n }) => n),
      { source: { start: 0, maxLength: WORDS_BYTES } },
      uid,
    );
    const source = new Map(sources.map((row) => [row.uid, row.source]));
    for (const { n, mail } of kept) {
      const one = { ...mail, words: await wordsOf(source.get(n)) };
      if (!mail.left) heard.push(one);
      // Sent again under the same id: the newer one is what waits for an answer.
      else if ((sent.get(mail.id)?.at ?? '') < mail.at) sent.set(mail.id, one);
    }
  }

  const folders = await client.list();
  const open = (folder: (typeof folders)[number]) =>
    ![...folder.flags].some((flag) => /^\\(?:noselect|nonexistent)$/i.test(flag));
  const paths = (one: (typeof folders)[number]) => one.path;
  /** What a folder is for: as the server marks it, or as the library knows it by its name. */
  const isFor = (one: (typeof folders)[number], what: RegExp) =>
    [one.specialUse ?? '', ...one.flags].some((flag) => what.test(flag));
  const same = (a: string, b: string) => a === b || (/^inbox$/i.test(a) && /^inbox$/i.test(b));
  const all = folders.filter((one) => isFor(one, /^\\all$/i) && open(one)).map(paths);
  const others = folders
    .filter((one) => open(one) && !isFor(one, NOT_SEARCHED) && !same(one.path, s.drafts))
    .sort((a, b) => Number(isFor(b, /^\\archive$/i)) - Number(isFor(a, /^\\archive$/i)))
    .map(paths);
  const first = [s.sent, s.label];
  const rest = (all.length > 0 ? all : ['INBOX', ...others]).filter(
    (path, n, every) => !first.some((one) => same(one, path)) && every.findIndex((one) => same(one, path)) === n,
  );
  for (const folder of first)
    await read(folder).catch((error) => {
      throw (error as { mailboxMissing?: boolean }).mailboxMissing ? new MailUnreadError('folder', folder) : error;
    });
  for (const [n, folder] of rest.entries()) {
    if (n + first.length >= FOLDERS || Date.now() >= until) {
      gaps.add('folders');
      break;
    }
    try {
      await read(folder);
    } catch (error) {
      if (!client.usable) throw error;
      gaps.add('folders');
    }
  }
  const mails = [...sent.values(), ...heard].sort(newestFirst);
  const newest = mails[0]?.at;
  return {
    mails,
    ...(odd !== undefined && (newest === undefined || odd >= newest) ? { unclear: odd } : {}),
    ...(gaps.size > 0 ? { gaps: [...gaps] } : {}),
  };
}

const byFrom = (headers: NonNullable<Part['headers']>) => headers.filter(({ name }) => /^(?:from|sender)$/i.test(name));
/** Whether the mail says that one of these wrote it. */
function fromThem(p: Part, who: ReadonlySet<string>): boolean {
  const it = between(
    {
      id: 'x',
      threadId: 'x',
      labelIds: [],
      internalDate: '0',
      snippet: '',
      payload: { headers: byFrom(p.headers ?? []) },
    },
    who,
  );
  return it !== undefined;
}

/** Why the server could not be read, for the operator. */
function reasonOf(error: unknown): unknown {
  if (error instanceof MailUnreadError) return error;
  const {
    authenticationFailed,
    serverResponseCode = '',
    responseText = '',
    reason = '',
    message = '',
  } = (error ?? {}) as Record<string, string | boolean>;
  const says = [serverResponseCode, responseText, reason, message].join(' ');
  if (/\bLIMIT\b|too many|maximum number|connections? (?:limit|exceeded)|\bINUSE\b/i.test(says))
    return new MailUnreadError('connections', undefined, error);
  if (authenticationFailed && !/UNAVAILABLE|SERVERBUG/i.test(String(serverResponseCode)))
    return new MailUnreadError('sign_in', undefined, error);
  return error;
}

export function mailSearch(s: ImapConfig, connect: () => ImapFlow): { search: MailSearch; close(): void } {
  let client: ImapFlow | undefined;
  let over = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  /** One search after the other: a connection has one folder open at a time. */
  let turn: Promise<unknown> = Promise.resolve();
  const drop = () => {
    clearTimeout(idle);
    const one = client;
    client = undefined;
    one?.close();
  };
  async function open(): Promise<ImapFlow> {
    if (client?.usable) return client;
    drop();
    const opened = connect();
    client = opened;
    opened.on('error', () => opened.close());
    await opened.connect();
    return opened;
  }
  return {
    search(spellings, within) {
      // Not every server can be asked for other letters; an address that has them is also spelled without.
      const names = spellings.filter(
        (name) => /^[\x21-\x7e]+$/.test(name) && /^[^"\\(){}<>]+@[^"\\(){}<>]+$/.test(name),
      );
      if (names.length === 0) return Promise.resolve({ mails: [], unclear: 'address' });
      // Waiting for the search before this one is part of the time.
      const until = Date.now() + FOLDERS_MS;
      const next = turn.then(async () => {
        if (over || within.aborted) throw new Error('the search was given up');
        clearTimeout(idle);
        // Nobody waits for the answer any more: a slow server must not keep the next search waiting.
        within.addEventListener('abort', drop, { once: true });
        try {
          return await look(await open(), s, names, until);
        } catch (error) {
          drop();
          throw reasonOf(error);
        } finally {
          within.removeEventListener('abort', drop);
          if (client !== undefined) {
            idle = setTimeout(drop, KEEP_MS);
            idle.unref?.();
          }
        }
      });
      turn = next.catch(() => {});
      return next;
    },
    close() {
      over = true;
      drop();
    },
  };
}
