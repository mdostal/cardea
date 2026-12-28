import type { Scope } from '@cardea/conversation';
import { z } from 'zod';
import { GOOGLE_CLIENT_SECRET } from '../../calendar/google/settings.js';
import { createAccessTokens, type GoogleLimits, parseAnswer } from '../../calendar/google/tokens.js';
import { fetchIcsFeed } from '../../calendar/ics-feed/index.js';
import { compose, draft, id, type Mail, message } from './mail.js';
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
const base = 'https://gmail.googleapis.com/gmail/v1/users/me/';
export function gmailApi(
  scope: Scope,
  s: MailSettings & { client_id: string },
  signal: AbortSignal,
  limits: GoogleLimits = {},
) {
  const tokens = createAccessTokens({
    clientId: s.client_id,
    clientSecret: () => scope.secrets.get(GOOGLE_CLIENT_SECRET),
    refreshToken: () => scope.secrets.get(GMAIL_GRANT),
    limits,
  });
  // Only drafts.create and drafts.send write; drafts.send only for one draft the operator approved
  // (PANT-2940). Never follow a redirect with mailbox credentials.
  async function request<T>(
    path: string,
    schema: z.ZodType<T>,
    params: Record<string, string> = {},
    body?: ReturnType<typeof draft> | ReturnType<typeof compose> | { id: string },
  ): Promise<T | undefined> {
    const url = new URL(path, base);
    url.search = new URLSearchParams(params).toString();
    const token = await tokens.get(signal);
    let missing = false;
    try {
      const answer = await fetchIcsFeed(url, {
        ...limits,
        signal,
        maxRedirects: 0,
        statusReason(status) {
          missing = status === 404;
          if (status === 401) tokens.refused(token);
          return 'http_error';
        },
        request: {
          method: body ? 'POST' : 'GET',
          headers: { authorization: 'Bearer ' + token.reveal(), 'content-type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
      });
      return parseAnswer(schema, answer);
    } catch {
      if (missing && !body) return;
      throw new Error('Gmail request failed');
    }
  }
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
    async thread(threadId: string) {
      return (
        (await request('threads/' + id.parse(threadId), z.object({ messages: z.array(message) }), { format: 'full' }))
          ?.messages ?? []
      );
    },
    async exists(draftId: string) {
      return !!(await request('drafts/' + id.parse(draftId), z.object({ id }), { format: 'minimal' }));
    },
    /** One draft as Gmail holds it now, the operator's edits included; undefined when it is gone. */
    async draft(draftId: string) {
      return (await request('drafts/' + id.parse(draftId), z.object({ id, message }), { format: 'full' }))?.message;
    },
    /** Sends one draft as Gmail holds it (`drafts.send`): the operator approved this one item. */
    async send(draftId: string) {
      const sent = await request('drafts/send', z.object({ id, threadId: id }), {}, { id: id.parse(draftId) });
      if (!sent) throw new Error('Gmail send unavailable');
      return sent;
    },
    /** A new mail as a draft, in a thread of its own or in `thread` (PANT-2939); nothing is sent. */
    async compose(to: string, address: string, subject: string, text: string, thread?: string) {
      const created = await request(
        'drafts',
        z.object({ id, message: z.object({ id, threadId: id }) }),
        {},
        compose(to, address, subject, text, thread),
      );
      if (!created) throw new Error('Gmail draft unavailable');
      return { draft: created.id, thread: created.message.threadId };
    },
    async create(mail: Mail, address: string, text: string) {
      const created = await request('drafts', z.object({ id }), {}, draft(mail, address, text));
      if (!created) throw new Error('Gmail draft unavailable');
      return created.id;
    },
  };
}
export type GmailApi = ReturnType<typeof gmailApi>;
