import { type Scope, Secret } from '@cardea/conversation';
import { gmailApi } from '../../src/adapters/channel/gmail/api.js';
import type { Message } from '../../src/adapters/channel/gmail/mail.js';
import { GmailSettings } from '../../src/adapters/channel/gmail/settings.js';
import { CLIENT_ID } from './fake-google-calendar.js';

export const settings = GmailSettings.parse({
  client_id: CLIENT_ID,
  operator: 'Example Operator',
  organisation: 'Example Studio',
});
export const incoming = (text = 'Hello', id = 'm1', labels = ['INBOX']): Message => ({
  id,
  threadId: 'thread1',
  labelIds: labels,
  payload: {
    mimeType: 'text/plain',
    headers: [
      { name: 'From', value: 'Guest <guest@example.com>' },
      { name: 'Subject', value: 'Question' },
      { name: 'Message-ID', value: '<' + id + '@example.com>' },
    ],
    body: { data: Buffer.from(text).toString('base64url') },
  },
});

export function fakeGmail() {
  const kv = new Map<string, string>();
  const storage = {
    async set(k: string, v: string) {
      kv.set(k, v);
    },
    async get(k: string) {
      return kv.get(k);
    },
    async delete(k: string) {
      kv.delete(k);
    },
  };
  const scope: Scope = {
    id: 'studio',
    displayName: 'Example',
    dir: '',
    storage,
    secrets: {
      async get() {
        return Secret.of('example');
      },
      async set() {},
      async delete() {},
    },
  };
  const fake = {
    messages: [incoming()],
    /** Other threads of the mailbox, by id (PANT-2939): what a mail Cardea started has in it. */
    threads: {} as Record<string, Message[]>,
    drafts: [] as { threadId?: string; raw: string }[],
    /** The drafts sent with `drafts.send`, by id (PANT-2940). */
    sent: [] as string[],
    /** The bytes each went out as (s46-gate). */
    sentRaw: [] as string[],
    /** The mails sent without a draft in the mailbox (s46-approve). */
    posted: [] as { raw: string; threadId?: string | undefined }[],
    /** What the operator changed in the draft in Gmail before it was approved. */
    edited: undefined as Edits | undefined,
    exists: true,
    expired: false,
    failWrite: false,
    /** Deleting a draft fails, as when Gmail is not reached. */
    failDelete: false,
    /** A draft is made and its answer never arrives, as when Cardea stops just then. */
    loseAnswer: false,
    reads: 0,
    beforeRead: () => {},
    queries: [] as URL[],
    /** The searches by address, as Gmail was asked (s46-gmail). */
    searches: [] as URL[],
    /** Mail a search finds beside `messages` and `threads`. */
    mailbox: [] as Message[],
    /** Stands in for the answer to a search. */
    onSearch: undefined as ((signal?: AbortSignal | null) => Promise<Response | undefined>) | undefined,
    writes: [] as string[],
    async fetchImpl(input: string | URL, init?: RequestInit) {
      const url = new URL(input);
      if (url.hostname === 'oauth2.googleapis.com')
        return Response.json({ access_token: 'example-access', expires_in: 3600 });
      fake.queries.push(url);
      const path = url.pathname.split('/me/')[1];
      if (init?.method === 'DELETE') {
        if (fake.failDelete) return new Response('outside error', { status: 503 });
        fake.writes.push(`delete ${path}`);
        fake.exists = false;
        return new Response(null, { status: 204 });
      }
      if (init?.method === 'POST') {
        fake.writes.push(path ?? '');
        if (path === 'drafts/send') {
          const { id, message } = JSON.parse(String(init.body)) as { id: string; message?: { raw: string } };
          if (!fake.exists) return new Response(null, { status: 404 });
          fake.sentRaw.push(Buffer.from(message?.raw ?? '', 'base64url').toString());
          fake.sent.push(id);
          fake.exists = false;
          return Response.json({ id: 's' + fake.sent.length, threadId: 'thread1' });
        }
        if (path === 'messages/send') {
          const { raw, threadId } = JSON.parse(String(init.body)) as { raw: string; threadId?: string };
          fake.posted.push({ raw: Buffer.from(raw, 'base64url').toString(), threadId });
          return Response.json({ id: `p${fake.posted.length}`, threadId: threadId ?? 'tnew1' });
        }
        if (path !== 'drafts') throw new Error('Unexpected write');
        if (fake.failWrite) return new Response('outside error', { status: 503 });
        const { message } = JSON.parse(String(init.body));
        fake.drafts.push({ ...message, raw: Buffer.from(message.raw, 'base64url').toString() });
        fake.exists = true;
        if (fake.loseAnswer) return new Response('outside error', { status: 502 });
        return Response.json({
          id: 'd' + fake.drafts.length,
          message: { id: 'dm' + fake.drafts.length, threadId: message.threadId ?? 'tnew' + fake.drafts.length },
        });
      }
      const messages = fake.messages.map(({ id, threadId }) => ({ id, threadId }));
      switch (path) {
        case 'profile':
          return Response.json({ emailAddress: 'operator@example.com', historyId: '10' });
        case 'threads/thread1':
          fake.reads++;
          fake.beforeRead();
          return Response.json({ messages: fake.messages });
        case 'messages': {
          const q = url.searchParams.get('q') ?? '';
          if (!q.startsWith('{')) return Response.json({ messages });
          fake.searches.push(url);
          const answer = await fake.onSearch?.(init?.signal);
          if (answer) return answer;
          const who = [...q.matchAll(/from:"([^"]+)"/g)].map((one) => one[1]?.toLowerCase() ?? '');
          const found = everything()
            .filter((m) =>
              m.payload.headers?.some(
                (h) => /^(from|to|cc|bcc)$/i.test(h.name) && who.some((name) => h.value.toLowerCase().includes(name)),
              ),
            )
            .sort((a, b) => Number(b.internalDate ?? 0) - Number(a.internalDate ?? 0));
          return Response.json({ messages: found.map(({ id, threadId }) => ({ id, threadId })) });
        }
        case 'history':
          if (fake.expired) {
            fake.expired = false;
            return new Response(null, { status: 404 });
          }
          return Response.json({
            historyId: '11',
            history: [{ messagesAdded: messages.map((message) => ({ message })) }],
          });
        case 'drafts':
          return Response.json(fake.exists && fake.drafts.length > 0 ? { drafts: [{ id: 'd1' }] } : {});
        case 'drafts/d1':
          if (!fake.exists) return new Response(null, { status: 404 });
          if (url.searchParams.get('format') === 'raw')
            return Response.json({
              id: 'd1',
              message: {
                id: fake.edited ? 'dm9' : 'dm1',
                raw: Buffer.from(fake.edited?.text ?? fake.drafts[0]?.raw ?? '').toString('base64url'),
              },
            });
          return url.searchParams.get('format') === 'full'
            ? Response.json({
                id: 'd1',
                message: draftMessage(fake.drafts[0]?.raw ?? '', fake.edited, fake.drafts[0]?.threadId),
              })
            : Response.json({ id: 'd1', message: { id: fake.edited ? 'dm9' : 'dm1' } });
        default: {
          const one = everything().find((m) => path === `messages/${m.id}`);
          if (one)
            return Response.json({
              ...one,
              internalDate: one.internalDate ?? '1700000000000',
              snippet: Buffer.from(one.payload.body?.data ?? '', 'base64url').toString(),
              payload: { headers: one.payload.headers },
            });
          const other = path?.startsWith('threads/') ? fake.threads[path.slice('threads/'.length)] : undefined;
          if (other) return Response.json({ messages: other });
          throw new Error('Unexpected Gmail path');
        }
      }
    },
  };
  const everything = () => [...fake.messages, ...Object.values(fake.threads).flat(), ...fake.mailbox];
  return {
    fake,
    scope,
    storage,
    kv,
    api: gmailApi(scope, settings, new AbortController().signal, { fetchImpl: fake.fetchImpl }),
  };
}

/** What the operator changed in a draft in Gmail; `attachment` names a file they attached (PANT-4098). */
type Edits = { text?: string; to?: string; subject?: string; attachment?: string };

/** A draft as Gmail returns it in full: its headers, and its text with the operator's edits. */
function draftMessage(raw: string, edited?: Edits, threadId?: string): Message {
  const [head = '', body = ''] = raw.split('\r\n\r\n');
  const headers = head.split('\r\n').map((line) => {
    const at = line.indexOf(': ');
    return { name: line.slice(0, at), value: line.slice(at + 2) };
  });
  const to = headers.find((h) => h.name === 'To');
  if (to && edited?.to !== undefined) to.value = edited.to;
  const subject = headers.find((h) => h.name === 'Subject');
  if (subject && edited?.subject !== undefined) subject.value = edited.subject;
  const text = edited?.text ?? Buffer.from(body, 'base64').toString();
  const plain = { mimeType: 'text/plain', body: { data: Buffer.from(text).toString('base64url') } };
  return {
    // Gmail gives an edited draft another message id.
    id: edited ? 'dm9' : 'dm1',
    threadId: threadId ?? 'tnew1',
    labelIds: ['DRAFT'],
    payload: edited?.attachment
      ? {
          mimeType: 'multipart/mixed',
          headers,
          parts: [plain, { mimeType: 'application/pdf', filename: edited.attachment, body: { attachmentId: 'a1' } }],
        }
      : { ...plain, headers },
  };
}

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// Advance exactly one 30-second interval per fake mailbox change.
export function intervals() {
  let step = latch();
  let ready = latch();
  return {
    wait(signal: AbortSignal) {
      const next = step;
      signal.addEventListener('abort', () => next.resolve(), { once: true });
      ready.resolve();
      return next.promise;
    },
    first: ready.promise,
    advance() {
      const before = step;
      step = latch();
      ready = latch();
      before.resolve();
      return ready.promise;
    },
  };
}
