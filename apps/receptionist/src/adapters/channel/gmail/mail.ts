import { z } from 'zod';
import {
  DMARC_RESULTS,
  type DmarcResult,
  type InboundMail,
  type MailAuthResult,
  type RecipientIdentity,
} from '../../../contracts/index.js';
import { mailAddress, mailboxOf, readAddresses, writableAddress } from '../../../contracts/mail-address.js';
import { htmlToText } from '../../../meetings/invite/parse.js';
import type { FoundMail } from '../../../outgoing/found-mail.js';
import type { MailSettings } from './settings.js';

/**
 * A request to the mail server that brought nothing usable. `reason` is a closed code or a status number, never the
 * address asked or anything the server wrote. `passing`: the same request may well work later.
 */
export class MailRequestError extends Error {
  constructor(
    readonly reason: string,
    readonly passing: boolean,
  ) {
    super(`Gmail request failed (${reason})`);
    this.name = 'MailRequestError';
  }
}

const headers = z.array(z.object({ name: z.string(), value: z.string() }));
export interface Part {
  mimeType: string;
  headers?: { name: string; value: string }[] | undefined;
  filename?: string | undefined;
  body?: { data?: string | undefined; attachmentId?: string | undefined } | undefined;
  parts?: Part[] | undefined;
}
const part: z.ZodType<Part> = z.lazy(() =>
  z.object({
    mimeType: z.string(),
    headers: headers.optional(),
    filename: z.string().optional(),
    body: z.object({ data: z.string().optional(), attachmentId: z.string().optional() }).optional(),
    parts: z.array(part).optional(),
  }),
);
export const id = z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/);
export const message = z.object({
  id,
  threadId: id,
  labelIds: z.array(z.string()).default([]),
  /** When Gmail received it, in milliseconds since the epoch. */
  internalDate: z
    .string()
    .regex(/^\d{1,16}$/)
    .optional(),
  payload: part,
});
export type Message = z.infer<typeof message>;
/** A message asked for without its text: the headers and labels, which say whose thread it is. */
export const outline = message.extend({ payload: z.object({ mimeType: z.string().default(''), headers }) });

/** Only the headers of this mail are known: the thread was too long for one answer. */
export const headersOnly = (m: Message): boolean => m.payload.body === undefined && m.payload.parts === undefined;

/**
 * The first message id (`<something@somewhere>`) in a header. Whoever writes a mail writes this too, so it is read in one
 * pass, whatever stands there, and an id longer than a header line may be is none.
 */
const ID = /<([^<>\s]{3,998})>/g;
const HEADER_READ = 64 * 1024;
export function firstMessageId(text: string): string | undefined {
  for (const [whole, inner = ''] of text.slice(0, HEADER_READ).matchAll(ID)) {
    const at = inner.indexOf('@', 1);
    if (at > 0 && at < inner.length - 1) return whole;
  }
  return undefined;
}

export function header(p: Part, name: string) {
  return p.headers?.find((h) => h.name.toLowerCase() === name)?.value.trim() ?? '';
}

/** What a person wrote, without what they quote or sign with. */
const QUOTED = /^(?:\s*>|On .+ wrote:\s*$|-{2,}\s*(?:Original Message|Forwarded message)|--\s*$|Sent from my )/i;
/** Looked for line by line: over all lines at once the time grows with the square of the blank ones. */
export function written(text: string): string {
  const lines = text.replaceAll('\r', '').split('\n');
  const end = lines.findIndex((line) => QUOTED.test(line));
  return (end < 0 ? lines : lines.slice(0, end)).join('\n').trim();
}

/** An HTML text longer than this is not read: a mail is read as a whole or not at all. */
const HTML_READ = 1024 * 1024;
/**
 * The words of an HTML text; empty for one that says nothing, such as a single picture behind a link. Nothing in it is
 * loaded or run: it is data like any other text.
 */
export function wordsOfHtml(html: string): string {
  if (html.length > HTML_READ) return '';
  const text = written(
    htmlToText(html)
      .replace(/[^\S\n]+/g, ' ')
      .replace(/ ?\n ?/g, '\n')
      .replace(/\n{3,}/g, '\n\n'),
  );
  const said = text.replace(/\b(?:https?|mailto|tel|cid):\S+/gi, '');
  return /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(said) ? text : '';
}

/** The same for a part of a mail; undefined when it holds what Cardea cannot read: too much, or a picture and no word. */
export function partOfHtml(html: string): string | undefined {
  if (html.length > HTML_READ) return undefined;
  return wordsOfHtml(html) || (/<img\b/i.test(html) ? undefined : '');
}

interface Words {
  text: string;
  html: boolean;
}
/**
 * The texts a reader sees in a mail, in order; undefined when one of them cannot be read. Only descends into MIME
 * containers, never into attached messages or attachments. Of alternatives the plain one, otherwise the last.
 */
function textsOf(p: Part): Words[] | undefined {
  if (p.filename || /^attachment/i.test(header(p, 'content-disposition'))) return [];
  if (p.mimeType.startsWith('multipart/')) {
    const all = (p.parts ?? []).map(textsOf);
    if (p.mimeType === 'multipart/alternative') {
      const some = all.filter((texts) => texts === undefined || texts.length > 0);
      return (
        some.find((texts) => texts?.every((one) => !one.html)) ?? some.at(-1) ?? (some.length > 0 ? undefined : [])
      );
    }
    return all.includes(undefined) ? undefined : all.flatMap((texts) => texts ?? []);
  }
  const html = p.mimeType === 'text/html';
  if (!html && p.mimeType !== 'text/plain') return [];
  // Gmail keeps a very long text elsewhere, like a file: it is there, and Cardea does not have it.
  if (p.body?.attachmentId) return undefined;
  const said = Buffer.from(p.body?.data ?? '', 'base64url').toString('utf8');
  const text = html ? partOfHtml(said) : written(said);
  if (text === undefined) return undefined;
  return text ? [{ text, html }] : [];
}

/** What a mail says: all of its texts, or nothing when one of them cannot be read. */
export const plain = (p: Part): string => (textsOf(p) ?? []).map(({ text }) => text).join('\n');

/**
 * The address a message is from, lower case; empty when the From header cannot be read. With several authors it is the
 * one that sent it.
 */
export function senderOf(p: Part): string {
  const { addresses, clear } = readAddresses(header(p, 'from'));
  if (!clear) return '';
  const [sent] = addresses.length > 1 ? readAddresses(header(p, 'sender')).addresses : [];
  return (sent !== undefined && addresses.includes(sent) ? sent : addresses[0]) ?? '';
}

/** A machine sent it, such as an out-of-office: it asks nothing and answers nothing. */
const automated = (p: Part): boolean => !/^(no)?$/i.test(header(p, 'auto-submitted'));

/** A mail somebody wrote whose sender Cardea cannot read, or cannot write to: it is never handed over. */
export const nameless = (m: Message): boolean =>
  isReceived(m) && !automated(m.payload) && writableAddress(senderOf(m.payload)) === undefined;

/** A mail that was written and sent from here, not one the mailbox sent by itself. */
export const isOurs = (m: Message): boolean => m.labelIds.includes('SENT') && !automated(m.payload);

const excluded = (sender: string, s: MailSettings): boolean =>
  sender !== '' && s.exclude.split(',').some((v) => (mailAddress(v) ?? v.trim().toLowerCase()) === sender);

/** A mail that changes nothing for the ones before it: automated, or from an excluded sender. */
export function passesBy(m: Message, address: string, s: MailSettings): boolean {
  const sender = senderOf(m.payload);
  return automated(m.payload) || (isReceived(m) && sender !== address.toLowerCase() && excluded(sender, s));
}

/** Why a message is read and kept in its session but never drafted for (PANT-2937). */
export type ObserveReason = 'operator' | 'other_tool' | 'spam' | 'drafting';

/** The headers a mail message carries on its `mail` metadata, lower-case; nothing else is kept. */
export const MAIL_HEADERS = [
  'from',
  'to',
  'cc',
  'reply-to',
  'date',
  'message-id',
  'in-reply-to',
  'return-path',
  'list-id',
  'list-unsubscribe',
  'precedence',
  'auto-submitted',
] as const;
const HEADER_MAX = 998;
const RESULTS: readonly MailAuthResult[] = [
  'pass',
  'fail',
  'softfail',
  'neutral',
  'none',
  'temperror',
  'permerror',
  'policy',
];
const oneLine = (value: string) => value.replace(/[\p{C}]+/gu, ' ').slice(0, HEADER_MAX);

/**
 * The receiving server's results: only the topmost Authentication-Results header, and only when its
 * authserv-id is `server`. A sender can write that header too, lower down; those are never read.
 */
export function authResults(p: Part, server: string): InboundMail['auth'] {
  const top = p.headers?.find((h) => h.name.toLowerCase() === 'authentication-results');
  if (!top) return undefined;
  const [authserv, ...clauses] = top.value.replace(/\([^()]*\)/g, ' ').split(';');
  if (authserv?.trim().split(/\s+/)[0]?.toLowerCase() !== server) return undefined;
  const found: Partial<Record<'spf' | 'dkim' | 'dmarc', MailAuthResult>> = {};
  let domain: string | undefined;
  for (const clause of clauses) {
    const m = /^\s*(spf|dkim|dmarc)\s*=\s*([a-z]+)/i.exec(clause);
    if (!m) continue;
    const method = m[1]?.toLowerCase() as 'spf' | 'dkim' | 'dmarc';
    const result = (m[2]?.toLowerCase() ?? '') as MailAuthResult;
    // Several DKIM signatures: one that passes is enough, as receivers read them.
    if (found[method] === undefined || (method === 'dkim' && result === 'pass'))
      found[method] = RESULTS.includes(result) ? result : 'unknown';
    if (method === 'dmarc') domain = /header\.from=([a-z0-9.-]{1,253})/i.exec(clause)?.[1]?.toLowerCase();
  }
  return {
    spf: found.spf ?? 'none',
    dkim: found.dkim ?? 'none',
    dmarc: found.dmarc ?? 'none',
    ...(domain === undefined ? {} : { domain }),
  };
}

/** The `mail` metadata of one message: subject, the selected headers, the authentication results. */
export function metadata(p: Part, s: Pick<MailSettings, 'auth_server'>): InboundMail {
  const headers: Record<string, string> = {};
  for (const name of MAIL_HEADERS) {
    const value = header(p, name);
    if (value) headers[name] = oneLine(value);
  }
  const auth = s.auth_server ? authResults(p, s.auth_server) : undefined;
  return { subject: oneLine(header(p, 'subject')), headers, ...(auth === undefined ? {} : { auth }) };
}

/** A mail of somebody else's: neither sent from here nor a draft. */
export const isReceived = (m: Message): boolean => !m.labelIds.includes('SENT') && !m.labelIds.includes('DRAFT');

/**
 * One received mail as it is read. `passed`: automated, from this mailbox or an excluded sender, so nobody waits for it.
 * `unread`: somebody wrote it and Cardea cannot read it, or cannot name it in an answer.
 */
export function readMail(m: Message, address: string, s: MailSettings) {
  const p = m.payload;
  const sender = senderOf(p);
  if (automated(p) || sender === address.toLowerCase() || excluded(sender, s)) return 'passed';
  const parent = header(p, 'message-id');
  const subject = header(p, 'subject');
  const text = plain(p);
  if (
    writableAddress(sender) === undefined ||
    firstMessageId(parent) !== parent ||
    /[\r\n]/.test(subject) ||
    Buffer.byteLength(subject) > 900 ||
    !text
  )
    return 'unread';
  const at = Number(m.internalDate);
  const receivedAt = Number.isFinite(at) && at > 0 ? new Date(at).toISOString() : undefined;
  return {
    sender,
    parent,
    subject,
    text,
    thread: m.threadId,
    ref: m.id,
    meta: metadata(p, s),
    ...(receivedAt === undefined ? {} : { receivedAt }),
  };
}
export type Mail = Exclude<ReturnType<typeof readMail>, string>;

/**
 * How one thread reads now (PANT-2937): the last message a person wrote and Cardea can read, unless we wrote after it,
 * and whether it may only be observed. A later one that cannot be read is for the caller to look for. `ours(parent)`
 * says whether Cardea drafted the reply to that message, so a sent draft of Cardea's is not taken for the operator's. Undefined: nothing to read at all.
 */
export function inspect(messages: Message[], address: string, s: MailSettings, ours: (parent: string) => boolean) {
  if (messages.some((m) => m.labelIds.includes('TRASH'))) return;
  const last = messages.findLast(
    (m) =>
      !m.labelIds.includes('DRAFT') && !passesBy(m, address, s) && (isOurs(m) || readMail(m, address, s) !== 'unread'),
  );
  if (!last || isOurs(last)) return;
  const spam = last.labelIds.includes('SPAM');
  if (!spam && !last.labelIds.includes(s.label)) return;
  const mail = readMail(last, address, s);
  if (typeof mail === 'string') return;
  const sent = messages.filter((m) => m !== last && isOurs(m));
  const operatorSent = sent.some((m) => !ours(header(m.payload, 'in-reply-to')));
  const observe: ObserveReason | undefined = spam
    ? 'spam'
    : messages.some((m) => m.labelIds.includes('DRAFT'))
      ? 'drafting'
      : undefined;
  return { mail, observe, operatorSent, cardeaSent: sent.length > 0 && !operatorSent };
}

export function draft(mail: Pick<Mail, 'sender' | 'subject' | 'parent' | 'thread'>, address: string, text: string) {
  const raw = [
    'From: ' + z.email().parse(address),
    'To: ' + addressee(mail.sender),
    'Subject: ' + mail.subject,
    'In-Reply-To: ' + mail.parent,
    'References: ' + mail.parent,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(text.replace(/\r?\n/g, '\r\n'))
      .toString('base64')
      .match(/.{1,76}/g)
      ?.join('\r\n') ?? '',
  ].join('\r\n');
  return { message: { threadId: mail.thread, raw: Buffer.from(raw).toString('base64url') } };
}

/** Who a mail goes to: an address as it may stand in a header, and nothing beside it. */
export function addressee(to: string): string {
  const address = writableAddress(to);
  if (address === undefined) throw new Error('This is no address a mail can be written to');
  return address;
}

/** A header value that is one line, and ASCII or encoded as the mail standard says (RFC 2047). */
function headerValue(value: string): string {
  const line = value.replace(/[\p{C}\s]+/gu, ' ').trim();
  return /^[\x20-\x7e]*$/.test(line) ? line : `=?UTF-8?B?${Buffer.from(line).toString('base64')}?=`;
}

/**
 * A new mail as a draft (PANT-2939): to one person, with a subject, in a thread of its own or, for a
 * follow-up, in `thread`. It carries no In-Reply-To: nothing is being answered.
 */
export function compose(to: string, address: string, subject: string, text: string, thread?: string) {
  const raw = [
    'From: ' + z.email().parse(address),
    'To: ' + addressee(to),
    'Subject: ' + headerValue(subject),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(text.replace(/\r?\n/g, '\r\n'))
      .toString('base64')
      .match(/.{1,76}/g)
      ?.join('\r\n') ?? '',
  ].join('\r\n');
  return {
    message: { ...(thread === undefined ? {} : { threadId: thread }), raw: Buffer.from(raw).toString('base64url') },
  };
}

/** Every text part of a message, plain and HTML, as one text: what a check of outgoing mail reads. */
function everyText(p: Part): string[] {
  if (p.filename || p.body?.attachmentId || /^attachment/i.test(header(p, 'content-disposition'))) return [];
  if (p.mimeType.startsWith('multipart/')) return (p.parts ?? []).flatMap(everyText);
  if (!p.mimeType.startsWith('text/') || !p.body?.data) return [];
  return [Buffer.from(p.body.data, 'base64url').toString('utf8').replaceAll('\r', '')];
}

/** How many attachments a mail carries: an approval holds text only, so a draft with any is never sent on it. */
export function attachmentsOf(p: Part): number {
  if (p.filename || p.body?.attachmentId || /^attachment/i.test(header(p, 'content-disposition'))) return 1;
  return (p.parts ?? []).reduce((n, child) => n + attachmentsOf(child), 0);
}

/**
 * A draft as it will leave (PANT-2940): all of its text, quoted parts and signature included, and
 * every address it goes to; `clear` is false when a part of those cannot be read. Gmail holds the draft, and the
 * operator may have changed both.
 */
export function outgoing(p: Part): { text: string; recipients: string[]; clear: boolean } {
  const lists = ['to', 'cc', 'bcc'].map((name) => readAddresses(header(p, name)));
  const recipients = lists.flatMap((list) => list.addresses);
  return {
    text: everyText(p).join('\n'),
    recipients: [...new Set(recipients)],
    clear: lists.every((list) => list.clear),
  };
}

/**
 * Who a reply to this message goes to, for the calendar policy's booking tier (PANT-2938, PANT-2985):
 * the From address with the receiving server's DMARC result and the domain it was evaluated for. A
 * message without a result of the receiving server's is never verified.
 */
export function mailIdentity(sender: string, meta: InboundMail): RecipientIdentity {
  const auth = meta.auth;
  if (auth === undefined) return { kind: 'mail', address: sender };
  const dmarc: DmarcResult = (DMARC_RESULTS as readonly string[]).includes(auth.dmarc)
    ? (auth.dmarc as DmarcResult)
    : 'unknown';
  return {
    kind: 'mail',
    address: sender,
    authentication: { dmarc, ...(auth.domain === undefined ? {} : { dmarcDomain: auth.domain }) },
  };
}

/** A mail as a search asks for it: its headers, and a short preview of it. */
export const preview = z.object({
  id,
  threadId: id,
  labelIds: z.array(z.string()).default([]),
  internalDate: z.string().regex(/^\d{1,16}$/),
  snippet: z.string().default(''),
  payload: z.object({ headers }),
});
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
const PREVIEW_MAX = 300;
export const shorten = (text: string) =>
  text
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim()
    .slice(0, PREVIEW_MAX);

/** Gmail's own short preview of a mail as plain text: it comes with a few HTML entities in it. */
export const snippetText = (snippet: string): string =>
  shorten(snippet.replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => ENTITIES[name] ?? ''));

/**
 * What a found mail is between the mailbox and `who`, names of mailboxes (`mailboxOf`); undefined for one that neither of
 * the two wrote to the other, and `unclear` for one that does not let itself be read.
 */
export function between(
  mail: z.infer<typeof preview>,
  who: ReadonlySet<string>,
): FoundMail | { unclear: string } | undefined {
  const { labelIds } = mail;
  const p: Part = { mimeType: '', headers: mail.payload.headers };
  const left = labelIds.includes('SENT');
  if (labelIds.includes('DRAFT')) return undefined;
  if (!left && (labelIds.includes('SPAM') || !/^(no)?$/i.test(header(p, 'auto-submitted')))) return undefined;
  const { addresses, clear } = left
    ? { addresses: outgoing(p).recipients, clear: outgoing(p).clear }
    : readAddresses(header(p, 'from') || '?');
  const at = new Date(Number(mail.internalDate)).toISOString();
  // Whose a mail to this mailbox is has to be sure; one that left is held against the send as soon as they are named.
  if (!clear && !left) return { unclear: at };
  if (!addresses.some((address) => who.has(mailboxOf(address)))) return clear ? undefined : { unclear: at };
  return {
    id: mail.id,
    thread: mail.threadId,
    at,
    left,
    words: snippetText(mail.snippet),
  };
}
