// The mail with one person for the check before sending (s46-imap, D180), on a connection of its own: the first one
// waits for new mail for minutes, and one connection can only do one thing. The whole mailbox is searched, as at Gmail:
// the sent folder and the one Cardea works from, then the folder that holds all mail where there is one, otherwise every
// other folder of this mailbox's own but junk, trash and drafts. Only the first two have to be read: one of the others
// that is slow or refused is named, and holds up nothing else. All are opened for reading only, so nothing on the server changes and no mail
// is marked as read. What the search did not reach or could not tell is said, never taken for nothing.
import { createHash } from 'node:crypto';
import type { ImapFlow, SearchObject } from 'imapflow';
import { specialUse } from 'imapflow/lib/special-use.js';
import PostalMime from 'postal-mime';
import { mailAddress, mailboxOf, oneMailbox } from '../../../contracts/mail-address.js';
import {
  type FoundMail,
  folderGap,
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
const FOLDERS_MS = 5_000;
/** One folder may take this long, the two that have to be read apart. */
export const FOLDER_MS = 2_000;
/** When the others took longer than this, the first two are read once more: what was just sent must not be missed. */
const AGAIN_MS = 2_000;
/** So many folders are named one by one. */
const NAMED = 5;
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

type Folder = Awaited<ReturnType<ImapFlow['list']>>[number];
const same = (a: string, b: string) => a === b || (/^inbox$/i.test(a) && /^inbox$/i.test(b));
/** As the server marks it, or as the library knows it by its name. */
const isFor = (one: Folder, what: RegExp) => [one.specialUse ?? '', ...one.flags].some((flag) => what.test(flag));

/**
 * Whether a folder belongs to this mailbox, by the longest prefix the server gave out: a colleague's folders and shared
 * ones hold mail that is neither ours nor sent to us.
 */
function isOwn({ path }: Folder, { personal, other, shared }: NonNullable<ImapFlow['namespaces']>): boolean {
  if (/^inbox$/i.test(path)) return true;
  const longest = (spaces: readonly { prefix: string; delimiter?: string | null | undefined }[] | false) =>
    Math.max(
      -1,
      ...(spaces || []).map(({ prefix, delimiter }) => {
        const bare = delimiter && prefix.endsWith(delimiter) ? prefix.slice(0, -delimiter.length) : prefix;
        // "~" stands in front of the name of a colleague: "~jo/Mail".
        const inside = path.startsWith(/[\p{L}\p{N}]$/u.test(bare) ? prefix : bare);
        return inside || path === bare ? prefix.length : -1;
      }),
    );
  return longest(personal) > Math.max(longest(other), longest(shared));
}

/** Junk, trash or drafts, by its role or its usual name in any language the library knows, or a folder inside one. */
function isLeftOut(one: Folder, folders: ReadonlyMap<string, Folder>, drafts: string): boolean {
  const parts = one.delimiter ? one.path.split(one.delimiter) : [one.path];
  return parts.some((name, n) => {
    const path = parts.slice(0, n + 1).join(one.delimiter);
    const above = folders.get(path);
    return (
      path === drafts ||
      (above !== undefined && isFor(above, NOT_SEARCHED)) ||
      NOT_SEARCHED.test(specialUse(false, { flags: new Set(), name }).flag ?? '')
    );
  });
}

/** The answer, or an error after so long: a command that is under way cannot be taken back. */
async function inTime<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('the folder did not answer in time')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The first mail of the thread, as this one names it. */
export const rootOf = (p: Part): string | undefined =>
  firstMessageId(['references', 'in-reply-to', 'message-id'].map((name) => header(p, name)).join(' '));

const ownId = (headers: Part['headers']) => firstMessageId(header({ mimeType: '', headers }, 'message-id'));

/** A mail that was sent has the same id on every connection and in every folder that has it. */
export function sentId(s: ImapConfig, validity: string, n: number, headers: Part['headers'], folder = s.sent): string {
  return hash(ownId(headers) ?? JSON.stringify([s.host, s.address, folder, validity, n]));
}

/** The first words a person wrote, without what they quote. */
export async function wordsOf(source: Buffer | undefined): Promise<string> {
  if (!source) return '';
  const { text } = await PostalMime.parse(source, { forceRfc822Attachments: true });
  return shorten(plain({ mimeType: 'text/plain', body: { data: Buffer.from(text ?? '').toString('base64url') } }));
}

/** Newest first. */
const newestFirst = (a: { at: string }, b: { at: string }) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0);

interface Hit {
  readonly n: number;
  readonly mail: FoundMail;
  /** The mail itself, wherever it lies: a later one under the same Message-ID has a date of its own. */
  readonly it: string;
}

/** What `list` itself calls; the library has no other way to list below a prefix. */
interface Lister {
  run(command: 'LIST', reference: string, pattern: string): Promise<Folder[]>;
}

interface Line {
  open(): Promise<ImapFlow>;
  drop(): void;
}

async function look(
  line: Line,
  s: ImapConfig,
  names: readonly string[],
  until: number,
  within: AbortSignal,
): Promise<MailFound> {
  const who = new Set(names.map((name) => mailboxOf(mailAddress(name) ?? name)));
  const own = mailboxOf(mailAddress(s.address) ?? s.address.toLowerCase());
  const atGoogle = names.some((name) => oneMailbox(mailAddress(name) ?? name));
  /** By the mail itself, so that one that lies in two folders is one. */
  const sent = new Map<string, FoundMail>();
  const heard = new Map<string, FoundMail>();
  const gaps = new Set<MailGap>();
  /** When the newest came that could not be read; a word sorts after every time. */
  let odd: string | undefined;
  const unclear = (what: string) => {
    odd = odd !== undefined && odd > what ? odd : what;
  };

  let named = 0;
  const missed = (folder: string) => gaps.add(named++ < NAMED ? folderGap(folder) : 'folders');

  async function search(client: ImapFlow, query: SearchObject): Promise<number[]> {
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
  async function matches(client: ImapFlow, folder: string): Promise<{ uids: number[]; cut: boolean }> {
    const exact = await search(client, { or: names.flatMap((name) => fields(folder, name)) });
    if (atGoogle) {
      const near = await search(client, {
        or: ['@gmail.com', '@googlemail.com'].flatMap((name) => fields(folder, name)),
      });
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

  async function read(client: ImapFlow, folder: string): Promise<void> {
    const validity = String((await client.mailboxOpen(folder, { readOnly: true })).uidValidity);
    const { uids, cut } = await matches(client, folder);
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
        if (!far || mail.left)
          hits.push({ n: row.uid, mail, it: messageId === undefined ? mail.id : `${messageId} ${wrote || got}` });
      }
    }
    if (cut && hits.length === 0) unclear('many');
    // The same mail as in a folder before this one: the row Cardea knows it by stays. Of one of ours that was sent
    // again under the same id, the newer one is what waits for an answer.
    const kept = hits
      .filter(({ mail, it }) => (mail.left ? (sent.get(mail.id)?.at ?? '') < mail.at : !heard.has(it)))
      .sort((a, b) => newestFirst(a.mail, b.mail))
      .slice(0, MAILS);
    if (kept.length === 0) return;
    const sources = await client.fetchAll(
      kept.map(({ n }) => n),
      { source: { start: 0, maxLength: WORDS_BYTES } },
      uid,
    );
    const source = new Map(sources.map((row) => [row.uid, row.source]));
    for (const { n, mail, it } of kept) {
      const one = { ...mail, words: await wordsOf(source.get(n)) };
      if (!mail.left) {
        if (!heard.has(it)) heard.set(it, one);
      } else if ((sent.get(mail.id)?.at ?? '') < mail.at) sent.set(mail.id, one);
    }
  }

  const first = [s.sent, s.label];
  async function readFirst(): Promise<void> {
    const client = await line.open();
    for (const folder of first)
      await read(client, folder).catch((error) => {
        throw (error as { mailboxMissing?: boolean }).mailboxMissing ? new MailUnreadError('folder', folder) : error;
      });
  }

  /** The other folders to look into. */
  async function others(client: ImapFlow): Promise<string[]> {
    const spaces = client.namespaces;
    // Whose folders they are is not known: only the inbox is this mailbox's for sure.
    if (spaces === undefined) {
      gaps.add('folders');
      return first.some((one) => same(one, 'INBOX')) ? [] : ['INBOX'];
    }
    // A folder set as "Sent" is opened as "INBOX/Sent" where everything lies below the inbox.
    const below = spaces.personal[0]?.prefix ?? '';
    const listed = await client.list();
    for (const { prefix } of spaces.personal.slice(1)) {
      if (listed.some(({ path }) => path.startsWith(prefix))) continue;
      try {
        // The library puts the first prefix in front of every other one, so nothing beside it can be reached.
        if (below !== '') throw new Error('this part of the mailbox cannot be listed');
        listed.push(...(await (client as unknown as Lister).run('LIST', prefix, '*')));
      } catch (error) {
        if (!client.usable) throw error;
        missed(prefix);
      }
    }
    const full = (path: string) => (/^inbox$/i.test(path) || path.startsWith(below) ? path : below + path);
    const folders = new Map(listed.map((one) => [one.path, one]));
    const own = [...folders.values()].filter(
      (one) => ![...one.flags].some((flag) => /^\\(?:noselect|nonexistent)$/i.test(flag)) && isOwn(one, spaces),
    );
    const all = own.filter((one) => isFor(one, /^\\all$/i));
    const rest = own
      .filter((one) => !isLeftOut(one, folders, full(s.drafts)))
      .sort((a, b) => Number(isFor(b, /^\\archive$/i)) - Number(isFor(a, /^\\archive$/i)));
    const paths = all.length > 0 ? all.map(({ path }) => path) : ['INBOX', ...rest.map(({ path }) => path)];
    return paths.filter(
      (path, n) => !first.some((one) => same(full(one), path)) && paths.findIndex((one) => same(one, path)) === n,
    );
  }

  async function readOthers(): Promise<void> {
    const client = await line.open();
    /** False when the connection is lost with it, and so every folder after this one. */
    const goesOn = (error: unknown): boolean => {
      if (within.aborted) throw error;
      if (client.usable && !late) return true;
      line.drop();
      return false;
    };
    let late = false;
    const each = async <T>(work: Promise<T>): Promise<T> => {
      late = true;
      const done = await inTime(
        work.finally(() => {
          late = false;
        }),
        FOLDER_MS,
      );
      return done;
    };
    let folders: string[] = [];
    try {
      folders = await each(others(client));
    } catch (error) {
      gaps.add('folders');
      if (!goesOn(error)) return;
    }
    for (const [n, folder] of folders.entries()) {
      if (n + first.length >= FOLDERS || Date.now() >= until) {
        gaps.add('folders');
        return;
      }
      try {
        await each(read(client, folder));
      } catch (error) {
        missed(folder);
        if (goesOn(error)) continue;
        if (n + 1 < folders.length) gaps.add('folders');
        return;
      }
    }
  }

  await readFirst();
  const from = Date.now();
  await readOthers();
  if (Date.now() - from > AGAIN_MS) await readFirst();
  const mails = [...sent.values(), ...heard.values()].sort(newestFirst);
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
export function reasonOf(error: unknown): unknown {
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
          return await look({ open, drop }, s, names, until, within);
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
