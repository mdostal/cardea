// Searching an IMAP mailbox, old mail included (PANT-5010), on a connection of its own: the live one waits for new mail,
// and the one for the check before sending has ten seconds to answer, so neither waits behind a search. It looks in the
// folder that holds all mail where there is one, otherwise in the folder Cardea works from, the sent folder and any
// archive. Every folder is opened for reading only: nothing on the server changes and no mail is marked as read.
import type { ImapFlow, SearchObject } from 'imapflow';
import PostalMime from 'postal-mime';
import {
  capText,
  type MailFinder,
  type MailQuery,
  type MailRow,
  type MailRows,
  MailTokenError,
  THREAD_MAILS_MAX,
  type ThreadMail,
} from '../../../contracts/mail-finder.js';
import { MailUnreadError } from '../../../outgoing/found-mail.js';
import { header, type Part, wordsOfHtml } from '../gmail/mail.js';
import { dayAfter, dayStart, rowLine } from '../mail-rows.js';
import type { ImapConfig } from './descriptor.js';
import { KEEP_MS, reasonOf, rootOf, wordsOf } from './search.js';

/** Of more matches in one folder than this, the newest by arrival are sorted by date; the rest are not listed. */
export const FIND_DATES = 2000;
/** The most rows one search lists over all its pages. */
const FIND_ROWS = FIND_DATES;
/** As much of a mail as is asked for to have its first words, and to read it in an opened thread. */
const WORDS_BYTES = 32 * 1024;
const MAIL_BYTES = 2 * 1024 * 1024;
const HEADERS = ['From', 'To', 'Subject', 'Date', 'Message-ID', 'In-Reply-To', 'References'];
const PAGE = /^\d{1,6}$/;
const uid = { uid: true } as const;

type Folder = Awaited<ReturnType<ImapFlow['list']>>[number];
const isFor = (one: Folder, what: RegExp) => [one.specialUse ?? '', ...one.flags].some((flag) => what.test(flag));

/** Where a mail lies: what `open` is given. Nothing in it is a secret, and a changed one opens nothing. */
interface Place {
  readonly folder: string;
  readonly validity: string;
  readonly n: number;
}
const threadToken = (p: Place): string =>
  Buffer.from(JSON.stringify([p.folder, p.validity, p.n])).toString('base64url');
function placeOf(token: string): Place {
  try {
    if (token.length > 2000 || !/^[A-Za-z0-9_-]+$/.test(token)) throw new Error('not a token');
    const [folder, validity, n] = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as unknown[];
    if (typeof folder !== 'string' || typeof validity !== 'string' || !Number.isSafeInteger(n) || (n as number) < 1)
      throw new Error('not a token');
    return { folder, validity, n: n as number };
  } catch {
    throw new MailTokenError();
  }
}

/** The search of one query in a folder. */
function searchOf(q: MailQuery): SearchObject {
  return {
    deleted: false,
    ...(q.words?.trim() ? { text: q.words.trim() } : {}),
    ...(q.from?.trim() ? { from: q.from.trim() } : {}),
    ...(q.after ? { since: dayStart(q.after) } : {}),
    ...(q.before ? { before: dayAfter(q.before) } : {}),
  };
}

const headersOf = async (raw: Buffer | undefined): Promise<Part> => ({
  mimeType: '',
  headers: (await PostalMime.parse(raw ?? '')).headers.map(({ key, value }) => ({ name: key, value })),
});
const iso = (date: Date | string | undefined): string => {
  const at = date === undefined ? Number.NaN : new Date(date).getTime();
  return Number.isFinite(at) ? new Date(at).toISOString() : '';
};

export function mailFinder(s: ImapConfig, connect: () => ImapFlow): MailFinder & { close(): void } {
  let client: ImapFlow | undefined;
  let over = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  /** The folders to search, found once per connection. */
  let folders: string[] | undefined;
  /** One search after the other: a connection has one folder open at a time. */
  let turn: Promise<unknown> = Promise.resolve();
  const drop = () => {
    clearTimeout(idle);
    const one = client;
    client = undefined;
    folders = undefined;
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
  async function foldersOf(c: ImapFlow): Promise<string[]> {
    if (folders !== undefined) return folders;
    const listed = await c.list();
    const usable = listed.filter((one) => ![...one.flags].some((flag) => /^\\(?:noselect|nonexistent)$/i.test(flag)));
    const all = usable.filter((one) => isFor(one, /^\\all$/i)).map(({ path }) => path);
    const archive = usable.filter((one) => isFor(one, /^\\archive$/i)).map(({ path }) => path);
    const found = all.length > 0 ? all : [...new Set([s.label, s.sent, ...archive])];
    folders = found;
    return found;
  }
  async function opened(c: ImapFlow, folder: string): Promise<string> {
    try {
      return String((await c.mailboxOpen(folder, { readOnly: true })).uidValidity);
    } catch (error) {
      throw (error as { mailboxMissing?: boolean }).mailboxMissing ? new MailUnreadError('folder', folder) : error;
    }
  }

  /** Runs one search or read on the connection, after the one before; a cancelled one drops the connection. */
  function inTurn<T>(within: AbortSignal, work: (c: ImapFlow) => Promise<T>): Promise<T> {
    const next = turn.then(async () => {
      if (over || within.aborted) throw new Error('the search was given up');
      clearTimeout(idle);
      within.addEventListener('abort', drop, { once: true });
      try {
        return await work(await open());
      } catch (error) {
        if (error instanceof MailTokenError) throw error;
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
  }

  async function find(c: ImapFlow, q: MailQuery): Promise<MailRows> {
    const from = q.page === undefined ? 0 : Number(q.page);
    const hits: (Place & { at: number })[] = [];
    for (const folder of await foldersOf(c)) {
      const validity = await opened(c, folder);
      const found = await c.search(searchOf(q), { ...uid, strict: true });
      if (!found) throw new Error('Mailbox search failed');
      if (found.length === 0) continue;
      // A folder counts in the order mails were put in: the newest by arrival are the ones dated.
      const dated = found.sort((a, b) => b - a).slice(0, FIND_DATES);
      for (const row of await c.fetchAll(dated, { internalDate: true }, uid)) {
        const at = row.internalDate ? new Date(row.internalDate).getTime() : Number.NaN;
        hits.push({ folder, validity, n: row.uid, at: Number.isFinite(at) ? at : 0 });
      }
    }
    hits.sort((a, b) => b.at - a.at);
    const all = hits.slice(0, FIND_ROWS);
    const page = all.slice(from, from + q.limit);
    const rows = new Map<string, MailRow>();
    for (const folder of new Set(page.map((hit) => hit.folder))) {
      const here = page.filter((hit) => hit.folder === folder);
      const validity = await opened(c, folder);
      const mine = here.filter((hit) => hit.validity === validity);
      if (mine.length === 0) continue;
      const fetched = await c.fetchAll(
        mine.map(({ n }) => n),
        { internalDate: true, headers: HEADERS, source: { start: 0, maxLength: WORDS_BYTES } },
        uid,
      );
      for (const row of fetched) {
        const p = await headersOf(row.headers);
        const place = { folder, validity, n: row.uid };
        rows.set(threadToken(place), {
          id: threadToken(place),
          thread: threadToken(place),
          date: iso(row.internalDate),
          from: rowLine(header(p, 'from')),
          subject: rowLine(header(p, 'subject')),
          preview: await wordsOf(row.source).catch(() => ''),
        });
      }
    }
    const mails = page.map((hit) => rows.get(threadToken(hit))).filter((row) => row !== undefined);
    return { mails, next: from + q.limit < all.length ? String(from + q.limit) : null };
  }

  /** One mail read in full, or with its headers alone when it is too long. */
  async function readOne(c: ImapFlow, place: Place): Promise<(ThreadMail & { key: string }) | undefined> {
    const row = await c.fetchOne(
      place.n,
      { internalDate: true, headers: HEADERS, source: { start: 0, maxLength: MAIL_BYTES + 1 } },
      uid,
    );
    if (!row) return undefined;
    const p = await headersOf(row.headers);
    let text = '';
    if (row.source && row.source.length <= MAIL_BYTES) {
      const mail = await PostalMime.parse(row.source, { forceRfc822Attachments: true }).catch(() => undefined);
      text = mail?.text?.trim() ? mail.text : wordsOfHtml(mail?.html ?? '');
    }
    return {
      key: header(p, 'message-id') || threadToken(place),
      id: threadToken(place),
      date: iso(row.internalDate),
      from: rowLine(header(p, 'from')),
      to: rowLine(header(p, 'to')),
      subject: rowLine(header(p, 'subject')),
      text: capText(text.replaceAll('\r', '')),
    };
  }

  async function read(c: ImapFlow, token: string): Promise<ThreadMail[]> {
    const place = placeOf(token);
    const known = await foldersOf(c);
    if (!known.includes(place.folder)) throw new MailTokenError();
    if ((await opened(c, place.folder)) !== place.validity) return [];
    const first = await c.fetchOne(place.n, { headers: HEADERS }, uid);
    if (!first) return [];
    const root = rootOf(await headersOf(first.headers));
    const mails = new Map<string, ThreadMail & { key: string }>();
    for (const folder of known) {
      const validity = await opened(c, folder);
      const uids =
        root === undefined
          ? folder === place.folder && validity === place.validity
            ? [place.n]
            : []
          : (await c.search(
              {
                deleted: false,
                or: [
                  { header: { 'message-id': root } },
                  { header: { references: root } },
                  { header: { 'in-reply-to': root } },
                ],
              },
              { ...uid, strict: true },
            )) || [];
      if (folder === place.folder && !uids.includes(place.n)) uids.push(place.n);
      for (const n of uids.sort((a, b) => b - a).slice(0, THREAD_MAILS_MAX)) {
        const one = await readOne(c, { folder, validity, n });
        if (one !== undefined && !mails.has(one.key)) mails.set(one.key, one);
      }
    }
    return [...mails.values()]
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
      .slice(-THREAD_MAILS_MAX)
      .map(({ key: _key, ...mail }) => mail);
  }

  return {
    find(q, within) {
      if (q.page !== undefined && !PAGE.test(q.page)) return Promise.reject(new MailTokenError());
      return inTurn(within, (c) => find(c, q));
    },
    open(thread, within) {
      return inTurn(within, (c) => read(c, thread));
    },
    close() {
      over = true;
      drop();
    },
  };
}
