// PANT-3807: the `send_approvals.human_review` client speaks Human Review's HTTP API (POST /v1/requests,
// GET /v1/requests/<id>, POST .../use, POST .../result) with a bearer token, and turns a failure to connect
// into `unreachable` and a refusal into its code only, never the service's message.
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { humanReviewClient, whyOf } from '../../src/adapters/send-approvals-human-review.js';
import { ApprovalError } from '../../src/contracts/send-approvals.js';

interface Seen {
  url: string;
  method: string;
  auth: string | null;
  body: unknown;
}

function fakeFetch(answer: (seen: Seen) => { status: number; body: unknown }) {
  const seen: Seen[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    const entry: Seen = {
      url: String(url),
      method: init?.method ?? 'GET',
      auth: new Headers(init?.headers).get('authorization'),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    seen.push(entry);
    const { status, body } = answer(entry);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { impl, seen };
}

const status = { requestId: 'r1', requestHash: 'h1', state: 'pending' };

describe('send_approvals.human_review client', () => {
  it('files a reply with its exact text and conversation, with the token as a bearer', async () => {
    const { impl, seen } = fakeFetch(() => ({ status: 200, body: status }));
    const client = humanReviewClient('http://127.0.0.1:7806/', Secret.of('token-1'), { fetchImpl: impl });
    const out = await client.ask({
      key: 'hr_1:abcd',
      channel: 'channel.telegram',
      account: 'telegram',
      to: ['contact-1'],
      body: 'Tuesday at ten works.',
      why: 'Cardea drafted this reply to a message.',
      contactType: 'other',
      thread: {
        id: 't1',
        state: 's1',
        unanswered: false,
        messages: [{ from: 'them', at: '2026-12-29T10:00:00Z', text: 'Tuesday?', mine: false }],
      },
    });
    expect(out).toEqual(status);
    expect(seen[0]).toMatchObject({ url: 'http://127.0.0.1:7806/v1/requests', method: 'POST', auth: 'Bearer token-1' });
    expect(seen[0]?.body).toEqual({
      key: 'hr_1:abcd',
      kind: 'message.send',
      content: {
        type: 'message',
        channel: 'channel.telegram',
        account: 'telegram',
        to: ['contact-1'],
        body: 'Tuesday at ten works.',
      },
      why: 'Cardea drafted this reply to a message.',
      contactType: 'other',
      askedBy: 'cardea',
      thread: {
        id: 't1',
        state: 's1',
        unanswered: false,
        messages: [{ from: 'them', at: '2026-12-29T10:00:00Z', text: 'Tuesday?', mine: false }],
      },
    });
  });

  it('files a new message as a new conversation', async () => {
    const { impl, seen } = fakeFetch(() => ({ status: 200, body: status }));
    const client = humanReviewClient('http://hr', Secret.of('t'), { fetchImpl: impl });
    await client.ask({
      key: 'k',
      channel: 'channel.gmail:a',
      account: 'a',
      to: ['x@example.test'],
      subject: 'Hello',
      body: 'Hi.',
      why: 'Cardea drafted this new message.',
      contactType: 'other',
    });
    expect(seen[0]?.body).toMatchObject({ newConversation: true, content: { subject: 'Hello' } });
    expect(seen[0]?.body).not.toHaveProperty('thread');
  });

  it('uses an approval once with its hash and thread state, and reports the result', async () => {
    const { impl, seen } = fakeFetch((s) =>
      s.url.endsWith('/use')
        ? { status: 200, body: { content: { type: 'message', body: 'Exact.', to: ['c'] } } }
        : s.url.endsWith('/result')
          ? { status: 200, body: { ok: true } }
          : { status: 200, body: { ...status, state: 'approved' } },
    );
    const client = humanReviewClient('http://hr', Secret.of('t'), { fetchImpl: impl });
    expect((await client.status('r 1')).state).toBe('approved');
    expect(await client.use('r1', 'h1', 'none')).toEqual({ body: 'Exact.', to: ['c'] });
    await client.result('r1', 'sent');
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      'GET http://hr/v1/requests/r%201?wait=0',
      'POST http://hr/v1/requests/r1/use',
      'POST http://hr/v1/requests/r1/result',
    ]);
    expect(seen[1]?.body).toEqual({ requestHash: 'h1', threadState: 'none' });
    expect(seen[2]?.body).toEqual({ outcome: 'sent' });
  });

  it('keeps only the code of a refusal, and calls a failed connection unreachable', async () => {
    const refused = fakeFetch(() => ({
      status: 409,
      body: { error: { code: 'thread-changed', message: 'quoting: Tuesday at ten works.' } },
    }));
    const client = humanReviewClient('http://hr', Secret.of('t'), { fetchImpl: refused.impl });
    const error = await client.use('r1', 'h1', 's').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApprovalError);
    expect((error as ApprovalError).code).toBe('thread-changed');
    expect((error as ApprovalError).message).not.toContain('Tuesday');

    const down = humanReviewClient('http://hr', Secret.of('t'), {
      fetchImpl: (async () => {
        throw new TypeError('fetch failed');
      }) as typeof fetch,
    });
    await expect(down.status('r1')).rejects.toMatchObject({ code: 'unreachable' });
  });
});

describe('what is out on other channels (s46-approve)', () => {
  const why = 'Cardea drafted this reply.';
  const at = '2026-03-02T10:15:00.000Z';
  const one = { channel: 'channel.slack', at, byAnother: false, text: 'Did you\nget my mail?' };

  it('is in the reason, in words of ours, because the service has no field for it', () => {
    expect(
      whyOf({
        why,
        elsewhere: {
          unanswered: [one, { ...one, byAnother: true, channel: 'channel.gmail' }],
          newer: [{ channel: 'channel.telegram', at }],
          unread: ['Other mail was not read.'],
        },
      }).split('\n'),
    ).toEqual([
      why,
      'Already sent, no answer yet: channel.slack, 2026-03-02 10:15 UTC: "Did you get my mail?".',
      'Already sent, no answer yet: another of your assistants wrote on channel.gmail, 2026-03-02 10:15 UTC.',
      'They wrote since on channel.telegram, 2026-03-02 10:15 UTC.',
      'Other mail was not read.',
    ]);
  });

  it('never makes the reason longer than the service takes', () => {
    const many = Array.from({ length: 9 }, () => ({ ...one, text: 'x'.repeat(5000) }));
    const text = whyOf({ why, elsewhere: { unanswered: many, newer: [], unread: ['y'.repeat(3000)] } });
    expect(text.length).toBeLessThanOrEqual(2000);
    expect(text).toContain('And 6 more without an answer.');
  });
});
