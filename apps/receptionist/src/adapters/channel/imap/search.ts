// The mail with one person for the check before sending (s46-imap, D180), on a connection of its own: the first one
// waits for new mail for minutes, and one connection can only do one thing. Only the folders the operator named are
// opened, for reading only, so nothing on the server changes and no mail is marked as read.
import { createHash } from 'node:crypto';
import type { ImapFlow, SearchObject } from 'imapflow';
import PostalMime from 'postal-mime';
import { mailAddress, mailboxOf } from '../../../contracts/mail-address.js';
import type { FoundMail, MailFound, MailSearch } from '../../../outgoing/found-mail.js';
import { between, header, type Part, plain, shorten } from '../gmail/mail.js';
import type { ImapConfig } from './descriptor.js';

export const hash = (id: string) => createHash('sha256').update(id).digest('hex');
export const messageId = /<[^<>\s]+@[^<>\s]+>/;

/** The connection is kept this long for the next search. */
export const KEEP_MS = 60_000;
/** The newest matches of a folder whose headers are read, and how many of those are kept with their words. */
export const HEADERS_READ = 100;
const MAILS = 8;
/** As much of a mail as is asked for to have its first words. */
const WORDS_BYTES = 32 * 1024;
const HEADERS = ['From', 'Sender', 'To', 'Cc', 'Bcc', 'Auto-Submitted', 'Message-ID', 'In-Reply-To', 'References'];
const uid = { uid: true } as const;

/** The first mail of the thread, as this one names it. */
export const rootOf = (p: Part): string | undefined =>
  ['references', 'in-reply-to', 'message-id']
    .map((name) => header(p, name))
    .join(' ')
    .match(messageId)?.[0];

/** A mail in the sent folder has the same id on every connection that sees it, and after the folder was renumbered. */
export function sentId(s: ImapConfig, validity: string, n: number, headers: Part['headers']): string {
  const own = header({ mimeType: '', headers }, 'message-id').match(messageId)?.[0];
  return hash(own ?? JSON.stringify([s.host, s.address, s.sent, validity, n]));
}

/** The first words a person wrote, without what they quote. */
async function wordsOf(source: Buffer | undefined): Promise<string> {
  if (!source) return '';
  const { text } = await PostalMime.parse(source, { forceRfc822Attachments: true });
  return shorten(plain({ mimeType: 'text/plain', body: { data: Buffer.from(text ?? '').toString('base64url') } }));
}

async function look(client: ImapFlow, s: ImapConfig, names: readonly string[]): Promise<MailFound> {
  const who = new Set(names.map((name) => mailboxOf(mailAddress(name) ?? name)));
  const all: FoundMail[] = [];
  /** When the newest came that could not be read; a word sorts after every time. */
  let odd: string | undefined;
  const unclear = (what: string) => {
    odd = odd !== undefined && odd > what ? odd : what;
  };
  for (const folder of [s.label, s.sent]) {
    const left = folder === s.sent;
    const validity = String((await client.mailboxOpen(folder, { readOnly: true })).uidValidity);
    const query: SearchObject[] = names.flatMap((name): SearchObject[] =>
      left ? [{ to: name }, { cc: name }, { bcc: name }] : [{ from: name }],
    );
    const found = await client.search({ or: query }, { ...uid, strict: true });
    if (!found) throw new Error('Mailbox search failed');
    if (found.length === 0) continue;
    const newest = found.sort((a, b) => b - a).slice(0, HEADERS_READ);
    const rows = await client.fetchAll(newest, { flags: true, internalDate: true, headers: HEADERS }, uid);
    const mails: { n: number; mail: FoundMail }[] = [];
    for (const row of rows) {
      const headers = (await PostalMime.parse(row.headers ?? '')).headers.map(({ key, value }) => ({
        name: key,
        value,
      }));
      const at = row.internalDate ? new Date(row.internalDate).getTime() : Number.NaN;
      if (!Number.isFinite(at)) {
        unclear('date');
        continue;
      }
      const id = left ? sentId(s, validity, row.uid, headers) : `${validity}_${row.uid}`;
      const mail = between(
        {
          id,
          threadId: hash(rootOf({ mimeType: '', headers }) ?? id),
          labelIds: left ? ['SENT'] : row.flags?.has('$Junk') ? ['SPAM'] : [],
          internalDate: String(at),
          snippet: '',
          payload: { headers },
        },
        who,
      );
      if (mail === undefined) continue;
      if ('unclear' in mail) unclear(mail.unclear);
      else mails.push({ n: row.uid, mail });
    }
    if (mails.length === 0 && found.length > newest.length) unclear('many');
    const kept = mails.sort((a, b) => (a.mail.at < b.mail.at ? 1 : -1)).slice(0, MAILS);
    if (kept.length === 0) continue;
    const sources = await client.fetchAll(
      kept.map(({ n }) => n),
      { source: { start: 0, maxLength: WORDS_BYTES } },
      uid,
    );
    const source = new Map(sources.map((row) => [row.uid, row.source]));
    for (const { n, mail } of kept) all.push({ ...mail, words: await wordsOf(source.get(n)) });
  }
  const mails = all.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const newest = mails[0]?.at;
  return { mails, ...(odd !== undefined && (newest === undefined || odd >= newest) ? { unclear: odd } : {}) };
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
      const next = turn.then(async () => {
        if (over || within.aborted) throw new Error('the search was given up');
        clearTimeout(idle);
        // Nobody waits for the answer any more: a slow server must not keep the next search waiting.
        within.addEventListener('abort', drop, { once: true });
        try {
          return await look(await open(), s, names);
        } catch (error) {
          drop();
          throw error;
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
