// PANT-5010: searching a Gmail mailbox, old mail included, and opening one thread; at a pace that leaves the live
// channel's requests first.
import { describe, expect, it } from 'vitest';
import { gmailApi, gmailQuery } from '../../../../src/adapters/channel/gmail/api.js';
import type { Message } from '../../../../src/adapters/channel/gmail/mail.js';
import { mailPace } from '../../../../src/adapters/channel/mail-pace.js';
import { MailTokenError } from '../../../../src/contracts/mail-finder.js';
import { fakeGmail, settings } from '../../../support/fake-gmail.js';

const never = new AbortController().signal;
const mail = (id: string, thread: string, day: number, text: string, from = 'Guest <guest@example.com>'): Message => ({
  id,
  threadId: thread,
  labelIds: ['INBOX'],
  internalDate: String(Date.UTC(2019, 4, day, 9)),
  payload: {
    mimeType: 'text/plain',
    headers: [
      { name: 'From', value: from },
      { name: 'To', value: 'operator@example.com' },
      { name: 'Subject', value: `About ${id}\u0007` },
    ],
    body: { data: Buffer.from(text).toString('base64url') },
  },
});

/** A Gmail that answers a search, a mail's headers and a thread; `hold` keeps one path's answer back. */
function mailbox(mails: Message[]) {
  const asked: { url: URL; method: string }[] = [];
  const held = new Map<string, () => void>();
  const hold = new Set<string>();
  let refuse = 0;
  const fetchImpl = async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'a', expires_in: 3600 });
    asked.push({ url, method: init?.method ?? 'GET' });
    const path = url.pathname.split('/me/')[1] ?? '';
    if (hold.has(path)) await new Promise<void>((resolve) => held.set(path, resolve));
    if (path === 'messages') {
      return Response.json({
        messages: mails.map(({ id, threadId }) => ({ id, threadId })),
        ...(url.searchParams.get('pageToken') ? {} : { nextPageToken: 'page2' }),
      });
    }
    if (path.startsWith('messages/')) {
      if (refuse > 0) {
        refuse--;
        return new Response('slow down', { status: 429 });
      }
      const one = mails.find((m) => path === `messages/${m.id}`);
      if (!one) return new Response(null, { status: 404 });
      const snippet = `${Buffer.from(one.payload.body?.data ?? '', 'base64url')} &amp; more`;
      return Response.json({ ...one, snippet, payload: { mimeType: '', headers: one.payload.headers } });
    }
    if (path.startsWith('threads/')) {
      const thread = mails.filter((m) => path === `threads/${m.threadId}`);
      return thread.length === 0 ? new Response(null, { status: 404 }) : Response.json({ messages: thread });
    }
    if (path === 'drafts/d1') return Response.json({ id: 'd1' });
    throw new Error(`Unexpected Gmail path ${path}`);
  };
  const pace = mailPace({ gapMs: 0, backoffMs: 5 });
  const { scope } = fakeGmail();
  return {
    api: gmailApi(scope, settings, never, { fetchImpl }, pace),
    pace,
    asked,
    hold,
    release: (path: string) => held.get(path)?.(),
    refuse: (n: number) => {
      refuse = n;
    },
  };
}

describe('Gmail mailbox search (PANT-5010)', () => {
  it('asks Gmail for words, sender and days, and lists date, sender, subject and a preview', async () => {
    const m = mailbox([mail('m2', 't2', 7, 'Newer words'), mail('m1', 't1', 3, 'Older words')]);
    const rows = await m.api.find(
      { words: 'invoice', from: 'guest@example.com', after: '2019-05-01', before: '2019-05-31', limit: 2 },
      never,
    );
    expect(rows).toEqual({
      mails: [
        {
          id: 'm2',
          thread: 't2',
          date: '2019-05-07T09:00:00.000Z',
          from: 'Guest <guest@example.com>',
          subject: 'About m2',
          preview: 'Newer words & more',
        },
        {
          id: 'm1',
          thread: 't1',
          date: '2019-05-03T09:00:00.000Z',
          from: 'Guest <guest@example.com>',
          subject: 'About m1',
          preview: 'Older words & more',
        },
      ],
      next: 'page2',
    });
    const [list, ...reads] = m.asked;
    expect(list?.url.searchParams.get('q')).toBe(
      `invoice from:"guest@example.com" after:${Date.UTC(2019, 4, 1) / 1000} before:${Date.UTC(2019, 5, 1) / 1000} -in:chats -in:drafts`,
    );
    expect(list?.url.searchParams.get('maxResults')).toBe('2');
    for (const read of reads) expect(read.url.searchParams.get('format')).toBe('metadata');
    // It only reads.
    expect(m.asked.every(({ method }) => method === 'GET')).toBe(true);

    await m.api.find({ limit: 2, page: 'page2' }, never);
    expect(m.asked.at(-3)?.url.searchParams.get('pageToken')).toBe('page2');
  });

  it('puts no quote of the sender into the query, and takes only page tokens it could have given', async () => {
    expect(gmailQuery({ from: 'a" OR label:x "b' })).toBe('from:"a  OR label:x  b" -in:chats -in:drafts');
    const m = mailbox([]);
    await expect(m.api.find({ limit: 5, page: 'not a token!' }, never)).rejects.toBeInstanceOf(MailTokenError);
    await expect(m.api.open('../drafts', never)).rejects.toBeInstanceOf(MailTokenError);
    expect(m.asked).toEqual([]);
  });

  it('opens one thread oldest first with the plain text of each mail', async () => {
    const m = mailbox([mail('a', 't9', 1, 'First'), mail('b', 't9', 2, 'Second', 'Operator <operator@example.com>')]);
    expect(await m.api.open('t9', never)).toEqual([
      {
        id: 'a',
        date: '2019-05-01T09:00:00.000Z',
        from: 'Guest <guest@example.com>',
        to: 'operator@example.com',
        subject: 'About a',
        text: 'First',
      },
      {
        id: 'b',
        date: '2019-05-02T09:00:00.000Z',
        from: 'Operator <operator@example.com>',
        to: 'operator@example.com',
        subject: 'About b',
        text: 'Second',
      },
    ]);
    expect(m.asked[0]?.url.searchParams.get('format')).toBe('full');
  });

  it('backs off and asks again when Gmail says too many', async () => {
    const m = mailbox([mail('m1', 't1', 3, 'Words')]);
    m.refuse(2);
    const rows = await m.api.find({ limit: 1 }, never);
    expect(rows.mails.map((row) => row.id)).toEqual(['m1']);
    expect(m.asked.filter(({ url }) => url.pathname.endsWith('/messages/m1'))).toHaveLength(3);
  });

  it('waits while a request of the live channel is out, and never holds the live one back', async () => {
    const m = mailbox([mail('m1', 't1', 3, 'Words')]);
    m.hold.add('drafts/d1');
    const live = m.api.exists('d1');
    await new Promise((resolve) => setTimeout(resolve, 5));
    const search = m.api.find({ limit: 1 }, never);
    await new Promise((resolve) => setTimeout(resolve, 120));
    // The live request went at once; the search has not asked anything yet.
    expect(m.asked.map(({ url }) => url.pathname.split('/me/')[1])).toEqual(['drafts/d1']);
    expect(m.pace.busy()).toBe(1);
    m.release('drafts/d1');
    expect(await live).toBe(true);
    expect((await search).mails).toHaveLength(1);
  });
});
