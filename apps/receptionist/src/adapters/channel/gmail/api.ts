import type { Scope } from '@cardea/conversation';
import { z } from 'zod';
import { CalendarReadError } from '../../../contracts/calendar.js';
import { mailAddress, mailboxOf } from '../../../contracts/mail-address.js';
import {
  capText,
  type MailQuery,
  type MailRows,
  MailTokenError,
  THREAD_MAILS_MAX,
  type ThreadMail,
} from '../../../contracts/mail-finder.js';
import type { Handing, SendPermit } from '../../../contracts/outgoing.js';
import { NotSentError } from '../../../contracts/send-approvals.js';
import type { FoundMail, MailFound } from '../../../outgoing/found-mail.js';
import { handOver } from '../../../outgoing/permit.js';
import { GOOGLE_CLIENT_SECRET } from '../../calendar/google/settings.js';
import { createAccessTokens, type GoogleLimits, parseAnswer } from '../../calendar/google/tokens.js';
import { fetchIcsFeed } from '../../calendar/ics-feed/index.js';
import { type MailPace, mailPace } from '../mail-pace.js';
import { dayAfter, dayStart, rowLine } from '../mail-rows.js';
import {
  addressee,
  between,
  compose,
  draft,
  header,
  id,
  isReceived,
  type Mail,
  MailRequestError,
  type Message,
  message,
  outline,
  type Part,
  passesBy,
  plain,
  preview,
  snippetText,
} from './mail.js';
import { GMAIL_GRANT, type MailSettings } from './settings.js';

const ref = z.object({ id, threadId: id });
const nextPageToken = z.string().optional();
const history = z.object({
  historyId: id,
  nextPageToken,
  history: z
    .array(
      z.object({
        messagesAdded: z.array(z.object({ message: ref })).default([]),
        labelsAdded: z.array(z.object({ message: ref, labelIds: z.array(z.string()) })).default([]),
      }),
    )
    .default([]),
});
const list = z.object({ nextPageToken, messages: z.array(ref).default([]) });
/** The most mails read of one search, and how often it asks for more when none of them says who wrote last. */
const SEARCH_MAILS = 8;
const SEARCH_PAGES = 3;
const SEARCH_HEADERS = ['From', 'To', 'Cc', 'Bcc', 'Auto-Submitted'];
/** A draft in the mailbox, with the version it is. */
export interface FoundDraft {
  readonly draft: string;
  readonly stamp: string;
  readonly message: Message;
}
/** Refusals that say "not now" rather than "not this": the sign-in, a limit on how often it may be asked. */
const NOT_NOW = [401, 403, 408, 429];
/** Gmail's "too many requests": 429, or 403 with a rate limit as its reason. A search backs off and asks again. */
const tooMany = (error: unknown): boolean =>
  error instanceof MailRequestError && (error.reason === 'status 429' || error.reason === 'status 403');
/** The headers a search row shows (PANT-5010). */
const FIND_HEADERS = ['From', 'Subject'];
/** A page token as Gmail gives them out. */
const PAGE = /^[A-Za-z0-9_-]{1,500}$/;
/** What may stand in a quoted search term: Gmail has no escape for a quote. */
const quoted = (value: string): string => `"${value.replace(/["\\]/g, ' ').trim()}"`;

/** The Gmail search for a query (PANT-5010): the days are UTC, as seconds, and chats and drafts are no mail. */
export function gmailQuery(q: Omit<MailQuery, 'limit' | 'page'>): string {
  const terms: string[] = [];
  if (q.words?.trim()) terms.push(q.words.trim());
  if (q.from?.trim()) terms.push(`from:${quoted(q.from)}`);
  if (q.after) terms.push(`after:${dayStart(q.after).getTime() / 1000}`);
  if (q.before) terms.push(`before:${dayAfter(q.before).getTime() / 1000}`);
  terms.push('-in:chats', '-in:drafts');
  return terms.join(' ');
}

/** When Gmail received a mail, or what its own Date header says when that is not given. */
function dateOf(internalDate: string | undefined, p: Part): string {
  const at = internalDate === undefined ? Date.parse(header(p, 'date')) : Number(internalDate);
  return Number.isFinite(at) ? new Date(at).toISOString() : '';
}

/** Why a request failed, as a code only. */
function failed(error: unknown, status: number | undefined): MailRequestError {
  if (status !== undefined) return new MailRequestError(`status ${status}`, status >= 500 || NOT_NOW.includes(status));
  const reason = error instanceof CalendarReadError ? error.reason : 'unknown';
  return new MailRequestError(reason, reason !== 'size_cap' && reason !== 'provider_error');
}

const base = 'https://gmail.googleapis.com/gmail/v1/users/me/';
export function gmailApi(
  scope: Scope,
  s: MailSettings & { client_id: string },
  signal: AbortSignal,
  limits: GoogleLimits = {},
  pace: MailPace = mailPace(),
) {
  const tokens = createAccessTokens({
    clientId: s.client_id,
    clientSecret: () => scope.secrets.get(GOOGLE_CLIENT_SECRET),
    refreshToken: () => scope.secrets.get(GMAIL_GRANT),
    limits,
  });
  // What writes: drafts.create, drafts.send for one draft the operator approved (PANT-2940), messages.send for one
  // Cardea kept itself, and drafts.delete for one of its own that nobody changed (s46-approve). Never follow a redirect with mailbox credentials.
  async function ask<T>(
    path: string,
    schema: z.ZodType<T>,
    params: Record<string, string> | [string, string][] = {},
    body?:
      | ReturnType<typeof draft>
      | ReturnType<typeof compose>
      | { id: string; message?: { raw: string; threadId: string } }
      | { raw: string; threadId?: string }
      | 'delete',
    stop: AbortSignal = signal,
  ): Promise<T | undefined> {
    const url = new URL(path, base);
    url.search = new URLSearchParams(params).toString();
    const token = await tokens.get(stop);
    let status: number | undefined;
    try {
      const answer = await fetchIcsFeed(url, {
        ...limits,
        signal: stop,
        maxRedirects: 0,
        statusReason(said) {
          status = said;
          if (said === 401) tokens.refused(token);
          return 'http_error';
        },
        request: {
          method: body === 'delete' ? 'DELETE' : body ? 'POST' : 'GET',
          headers: { authorization: 'Bearer ' + token.reveal(), 'content-type': 'application/json' },
          ...(body && body !== 'delete' ? { body: JSON.stringify(body) } : {}),
        },
      });
      return parseAnswer(schema, body === 'delete' ? { ...answer, text: '{}' } : answer);
    } catch (error) {
      if (status === 404 && !body) return;
      // An answer that says no is one: nothing was made or sent.
      const refused = status !== undefined && status >= 400 && status < 500 && status !== 408;
      throw refused && body ? new NotSentError('Gmail refused the request') : failed(error, status);
    }
  }
  /** What the live channel asks: at once, and searches wait while it is out. */
  const request: typeof ask = (...args) => pace.live(() => ask(...args));
  /** What a mailbox search asks (PANT-5010): one or two at a time, and only while the live channel is not asking. */
  const slowly = <T>(
    path: string,
    schema: z.ZodType<T>,
    params: Record<string, string> | [string, string][],
    stop: AbortSignal,
  ) => pace.slow(() => ask(path, schema, params, undefined, stop), stop, tooMany);
  /** One mail of a thread as `open` gives it. */
  const threadMail = (m: Message, text: string): ThreadMail => ({
    id: m.id,
    date: dateOf(m.internalDate, m.payload),
    from: rowLine(header(m.payload, 'from')),
    to: rowLine(header(m.payload, 'to')),
    subject: rowLine(header(m.payload, 'subject')),
    text: capText(text),
  });
  return {
    async profile() {
      const p = await request('profile', z.object({ emailAddress: z.email(), historyId: id }));
      if (!p) throw new Error('Gmail account unavailable');
      return p;
    },
    async changes(cursor: string | undefined) {
      const refs = new Map<string, string>();
      let pageToken: string | undefined;
      let checkpoint = cursor;
      do {
        const page: Record<string, string> = pageToken ? { pageToken } : {};
        if (cursor) {
          const result = await request('history', history, { ...page, startHistoryId: cursor });
          if (!result) return;
          checkpoint = result.historyId;
          for (const row of result.history) {
            for (const { message: m } of [
              ...row.messagesAdded,
              ...row.labelsAdded.filter((l) => l.labelIds.includes(s.label)),
            ])
              refs.set(m.id, m.threadId);
          }
          pageToken = result.nextPageToken;
        } else {
          const result = await request('messages', list, {
            ...page,
            labelIds: s.label,
            q: 'newer_than:' + s.rescan_days + 'd',
          });
          if (!result) throw new Error('Mailbox unavailable');
          for (const m of result.messages) refs.set(m.id, m.threadId);
          pageToken = result.nextPageToken;
        }
      } while (pageToken);
      return { refs, checkpoint };
    },
    /**
     * A thread too long for one answer is read without its texts, and its newest mail in full, as is the newest that
     * somebody may wait for: who wrote what is known from the headers.
     */
    async thread(threadId: string): Promise<Message[]> {
      const path = 'threads/' + id.parse(threadId);
      try {
        return (await request(path, z.object({ messages: z.array(message) }), { format: 'full' }))?.messages ?? [];
      } catch (error) {
        if (!(error instanceof MailRequestError) || error.reason !== 'size_cap') throw error;
      }
      const all = (await request(path, z.object({ messages: z.array(outline) }), { format: 'metadata' }))?.messages;
      const last = all?.at(-1);
      if (all === undefined || last === undefined) return [];
      const newest = await request('messages/' + last.id, message, { format: 'full' });
      // Deleted between the two requests: an empty answer would pass over what is still in the thread.
      if (newest === undefined) throw new MailRequestError('status 404', true);
      const asks = all.findLast((m) => !m.labelIds.includes('DRAFT') && !passesBy(m, '', s));
      const asked =
        asks === undefined || asks === last || !isReceived(asks)
          ? undefined
          : await request('messages/' + asks.id, message, { format: 'full' });
      return [...all.slice(0, -1).map((m) => (m.id === asked?.id ? asked : m)), newest];
    },
    /**
     * The newest mails between this mailbox and one address, in any thread and also those sent by hand: when, which
     * way, and Gmail's own short preview. It asks for the headers only, a few mails at a time. Spam is no answer, nor is
     * a mail a machine sent back.
     */
    async search(spellings: readonly string[], within: AbortSignal): Promise<MailFound> {
      const names = spellings.filter((name) => /^[^\s"\\(){}<>]+@[^\s"\\(){}<>]+$/.test(name));
      if (names.length === 0) return { mails: [], unclear: 'address' };
      const who = new Set(names.map((name) => mailboxOf(mailAddress(name) ?? name)));
      const stop = AbortSignal.any([signal, within]);
      const any = names.flatMap((name) => ['from', 'to', 'cc', 'bcc'].map((field) => `${field}:"${name}"`));
      const q = `{${any.join(' ')}} -in:drafts -in:chats`;
      let pageToken: string | undefined;
      /** The newest one that could not be read. */
      let odd: string | undefined;
      for (let page = 0; page < SEARCH_PAGES; page++) {
        const found = await request(
          'messages',
          list,
          { q, maxResults: String(SEARCH_MAILS), includeSpamTrash: 'true', ...(pageToken ? { pageToken } : {}) },
          undefined,
          stop,
        );
        if (!found) throw new Error('Mailbox unavailable');
        const read = await Promise.all(
          found.messages
            .slice(0, SEARCH_MAILS)
            .map((m) =>
              request(
                'messages/' + m.id,
                preview,
                [['format', 'metadata'], ...SEARCH_HEADERS.map((name): [string, string] => ['metadataHeaders', name])],
                undefined,
                stop,
              ),
            ),
        );
        const mails: FoundMail[] = [];
        for (const one of read) {
          const what = one && between(one, who);
          if (what === undefined) continue;
          if ('unclear' in what) odd = odd !== undefined && odd > what.unclear ? odd : what.unclear;
          else mails.push(what);
        }
        pageToken = found.nextPageToken;
        const newest = mails
          .map((mail) => mail.at)
          .sort()
          .at(-1);
        if (newest !== undefined || !pageToken)
          return { mails, ...(odd !== undefined && (newest === undefined || odd >= newest) ? { unclear: odd } : {}) };
      }
      return { mails: [], unclear: 'many' };
    },
    /**
     * Searches the whole mailbox, old mail included (PANT-5010): one page of rows, newest first, with Gmail's own
     * preview. It asks for the list and then each mail's headers, one request after another at the search's pace.
     */
    async find(q: MailQuery, within: AbortSignal): Promise<MailRows> {
      if (q.page !== undefined && !PAGE.test(q.page)) throw new MailTokenError();
      const stop = AbortSignal.any([signal, within]);
      const found = await slowly(
        'messages',
        list,
        { q: gmailQuery(q), maxResults: String(q.limit), ...(q.page ? { pageToken: q.page } : {}) },
        stop,
      );
      if (!found) throw new Error('Mailbox unavailable');
      const mails = [];
      for (const m of found.messages.slice(0, q.limit)) {
        const one = await slowly(
          'messages/' + m.id,
          preview,
          [['format', 'metadata'], ...FIND_HEADERS.map((name): [string, string] => ['metadataHeaders', name])],
          stop,
        );
        // Deleted since the list: it is no longer there to find.
        if (one === undefined) continue;
        const p: Part = { mimeType: '', headers: one.payload.headers };
        mails.push({
          id: one.id,
          thread: one.threadId,
          date: dateOf(one.internalDate, p),
          from: rowLine(header(p, 'from')),
          subject: rowLine(header(p, 'subject')),
          preview: snippetText(one.snippet),
        });
      }
      return { mails, next: found.nextPageToken ?? null };
    },
    /**
     * One thread a search found, oldest first, each mail with its plain text (PANT-5010). A thread too long for one
     * answer is read mail by mail; a mail too long for one is given without its text.
     */
    async open(threadId: string, within: AbortSignal): Promise<readonly ThreadMail[]> {
      const parsed = id.safeParse(threadId);
      if (!parsed.success) throw new MailTokenError();
      const path = 'threads/' + parsed.data;
      const stop = AbortSignal.any([signal, within]);
      try {
        const whole = await slowly(path, z.object({ messages: z.array(message) }), { format: 'full' }, stop);
        return (whole?.messages ?? []).slice(-THREAD_MAILS_MAX).map((m) => threadMail(m, plain(m.payload)));
      } catch (error) {
        if (!(error instanceof MailRequestError) || error.reason !== 'size_cap') throw error;
      }
      const all = await slowly(path, z.object({ messages: z.array(outline) }), { format: 'metadata' }, stop);
      const mails: ThreadMail[] = [];
      for (const m of (all?.messages ?? []).slice(-THREAD_MAILS_MAX)) {
        try {
          const full = await slowly('messages/' + m.id, message, { format: 'full' }, stop);
          if (full !== undefined) mails.push(threadMail(full, plain(full.payload)));
        } catch (error) {
          if (!(error instanceof MailRequestError) || error.reason !== 'size_cap') throw error;
          mails.push(threadMail(m, ''));
        }
      }
      return mails;
    },
    /** The drafts to one person that lie in the mailbox now: to find again one that was made just before a stop. */
    async drafts(to: string, _parent: string): Promise<FoundDraft[]> {
      const ids = z.object({ drafts: z.array(z.object({ id })).default([]) });
      const found = await request('drafts', ids, { q: `to:"${addressee(to)}"`, maxResults: '20' });
      if (!found) throw new Error('Mailbox unavailable');
      const all = await Promise.all(
        found.drafts.map(async (one) => {
          const message = await this.draft(one.id);
          return message && { draft: one.id, stamp: message.id, message };
        }),
      );
      return all.filter((one) => one !== undefined);
    },
    async exists(draftId: string) {
      return !!(await request('drafts/' + id.parse(draftId), z.object({ id }), { format: 'minimal' }));
    },
    /** One draft as Gmail holds it now, the operator's edits included; undefined when it is gone. */
    async draft(draftId: string) {
      return (await request('drafts/' + id.parse(draftId), z.object({ id, message }), { format: 'full' }))?.message;
    },
    /** The same draft as the bytes of its mail. Gmail gives a draft that was edited another message id. */
    async bytes(draftId: string) {
      const raw = z.object({ id, raw: z.string().min(1) });
      return (await request('drafts/' + id.parse(draftId), z.object({ id, message: raw }), { format: 'raw' }))?.message;
    },
    /** A draft of ours as it is now, while nobody changed it: `stamp` is the message id it was made with. */
    async unchanged(draftId: string, _parent: string, stamp: string) {
      const message = await this.draft(draftId);
      return message?.id === stamp ? message : undefined;
    },
    /** Deletes a draft of ours; false, with nothing deleted, when somebody changed it since. */
    async remove(draftId: string, parent: string, stamp: string) {
      if ((await this.unchanged(draftId, parent, stamp)) === undefined) return false;
      await request('drafts/' + id.parse(draftId), z.object({}), {}, 'delete');
      return true;
    },
    /** Sends a mail that is no draft in the mailbox (`messages.send`), with the permit for it. */
    async post(what: Handing & { raw: string }, permit: SendPermit) {
      await handOver(permit, what);
      const sent = await request(
        'messages/send',
        z.object({ id, threadId: id }),
        {},
        { raw: what.raw, ...(what.thread === '' ? {} : { threadId: id.parse(what.thread) }) },
      );
      if (!sent) throw new Error('Gmail send unavailable');
      return sent;
    },
    /**
     * Sends one draft (`drafts.send`), with the permit for it. With `raw` it goes out as these bytes and not as the
     * draft reads by then.
     */
    async send(draftId: string, what: Handing & { raw?: string }, permit: SendPermit) {
      await handOver(permit, what);
      const sent = await request(
        'drafts/send',
        z.object({ id, threadId: id }),
        {},
        {
          id: id.parse(draftId),
          ...(what.raw === undefined ? {} : { message: { raw: what.raw, threadId: id.parse(what.thread) } }),
        },
      );
      if (!sent) throw new Error('Gmail send unavailable');
      return sent;
    },
    /** A new mail as a draft, in a thread of its own or in `thread` (PANT-2939); nothing is sent. */
    async compose(to: string, address: string, subject: string, text: string, permit: SendPermit, thread?: string) {
      await handOver(permit, { thread: thread ?? '', text });
      const created = await request(
        'drafts',
        z.object({ id, message: z.object({ id, threadId: id }) }),
        {},
        compose(to, address, subject, text, thread),
      );
      if (!created) throw new Error('Gmail draft unavailable');
      return { draft: created.id, thread: created.message.threadId, stamp: created.message.id };
    },
    async create(
      mail: Pick<Mail, 'sender' | 'subject' | 'parent' | 'thread'>,
      address: string,
      text: string,
      permit: SendPermit,
    ) {
      await handOver(permit, { thread: mail.thread, text });
      const created = await request(
        'drafts',
        z.object({ id, message: z.object({ id }) }),
        {},
        draft(mail, address, text),
      );
      if (!created) throw new Error('Gmail draft unavailable');
      return { draft: created.id, stamp: created.message.id as string | undefined };
    },
  };
}
export type GmailApi = ReturnType<typeof gmailApi>;
