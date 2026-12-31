// One mail the server does not give, or gives too large or not as expected, is left out and noted: everything after
// it is read, and the log names the reason and nothing of the mail (PANT-4633).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../../src/adapters/channel/gmail/mail.js';
import type { Autonomy } from '../../../../src/channels/autonomy.js';
import { incoming } from '../../../support/fake-gmail.js';
import { mailRig } from './rig.js';

const HUGE = 'x'.repeat(2 * 1024 * 1024 + 1);
const HOUR = 60 * 60 * 1000;
const mail = (thread: string, id: string, text = 'Hello'): Message => ({ ...incoming(text, id), threadId: thread });
/** What the server answers for one path; undefined leaves it to the mailbox. */
type Answer = (path: string, format: string | null) => Response | undefined;

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const one of open.splice(0)) await one.close();
});

/** A mailbox of three threads, of which `answer` may spoil some; by default Cardea only reads in it. */
async function mailbox(
  answer: Answer,
  { mode = 'observe_only', messages = [mail('thread1', 'm1'), mail('thread2', 'm2'), mail('thread3', 'm3')] } = {} as {
    mode?: Autonomy;
    messages?: Message[];
  },
) {
  const told: string[] = [];
  const now = { answer, tellFails: false };
  const r = await mailRig(
    (fake) => {
      fake.messages = messages;
      const real = fake.fetchImpl;
      fake.fetchImpl = async (input, init) => {
        const url = new URL(input);
        const path = url.pathname.split('/me/')[1] ?? '';
        const own = init?.method === 'POST' ? undefined : now.answer(path, url.searchParams.get('format'));
        if (own) return own;
        const thread = fake.messages.filter((one) => path === `threads/${one.threadId}`);
        return thread.length > 0 ? Response.json({ messages: thread }) : real(input, init);
      };
    },
    {},
    undefined,
    {
      audience: mode === 'observe_only' ? 'operator_only' : 'guests',
      autonomy: () => mode,
      outbound: async () => true,
      connected: mode === 'approve_before_send',
      ownSalt: mode === 'approve_before_send',
      tell: async (text: string) => {
        if (now.tellFails) throw new Error('nobody to tell');
        told.push(text);
      },
    },
  );
  open.push(r);
  const key = (end: string) => [...r.kv.keys()].filter((one) => one.includes(end));
  return {
    ...r,
    told,
    now,
    key,
    errors: () => r.errors.map(String),
    read: () => key('/seen/').map((k) => k.split('/').at(-1)),
    notes: () => r.ofType('channel.note').map((one) => one.data.why),
    /** So many more looks at the mailbox. */
    async looks(n: number) {
      for (let i = 0; i < n; i++) await r.advance();
    },
  };
}

const status = (code: number) => new Response('private words', { status: code });
/** A thread too long for one answer: its headers, and each mail alone. */
const long =
  (thread: string, mails: Message[]): Answer =>
  (path, format) => {
    const one = mails.find(({ id }) => path === `messages/${id}`);
    if (one) return Response.json(one);
    if (path !== `threads/${thread}`) return undefined;
    if (format === 'full') return Response.json({ messages: HUGE });
    return Response.json({
      messages: mails.map(({ payload, ...rest }) => ({ ...rest, payload: { headers: payload.headers } })),
    });
  };
const at = (ms: number) => vi.spyOn(Date, 'now').mockReturnValue(ms);

const only2 =
  (bad: () => Response): Answer =>
  (path) =>
    path === 'threads/thread2' ? bad() : undefined;
it.each<[string, string, Answer]>([
  ['too large, even its newest mail alone', 'size_cap', long('thread2', [mail('thread2', 'm2', HUGE)])],
  ['not in the expected shape', 'provider_error', only2(() => Response.json({ messages: [{ id: 'private words' }] }))],
  ['refused for good', 'status 400', only2(() => status(400))],
])('leaves out a thread that is %s, reads the rest and keeps its place', async (_, reason, bad) => {
  const r = await mailbox(bad);
  expect(r.read()).toEqual(['m1', 'm3']);
  expect(r.key('/cursor')).toHaveLength(1);
  expect(r.errors()).toEqual([`Error: A mail thread could not be read and was left out (${reason})`]);
  expect(r.told).toHaveLength(1);
  expect(`${r.errors()} ${r.told}`).not.toContain('private');
  // The mail left out does not count as read, and is noted once.
  await r.advance();
  expect(r.read()).toEqual(['m1', 'm3']);
  expect(r.errors()).toHaveLength(1);
  expect(r.told).toHaveLength(1);
});

it('reads the newest mail of a thread that is too long for one answer', async () => {
  const older = mail('thread2', 'm0', 'An older mail');
  const newest = mail('thread2', 'm2', 'The newest mail');
  const r = await mailbox(long('thread2', [older, newest]));
  expect(r.errors()).toEqual([]);
  expect(r.read()).toEqual(['m1', 'm2', 'm3']);
  expect(JSON.stringify(r.ofType('turn.heard'))).toContain('The newest mail');
});

it('asks again for a thread the server does not give just now, and leaves it out after an hour of asking', async () => {
  const busy: Answer = (path) => (path === 'threads/thread2' ? new Response('', { status: 503 }) : undefined);
  const r = await mailbox(busy);
  expect(r.read()).toEqual(['m1', 'm3']);
  expect(r.key('/cursor')).toHaveLength(0);
  expect(r.errors()).toEqual([]);
  at(Date.now() + HOUR + 1);
  await r.looks(10);
  expect(r.key('/cursor')).toHaveLength(1);
  expect(r.errors()).toEqual(['Error: A mail thread could not be read and was left out (status 503)']);
});

it('reads it after all when the server gives it again', async () => {
  const r = await mailbox((path) => (path === 'threads/thread2' ? new Response('', { status: 429 }) : undefined));
  r.now.answer = () => undefined;
  await r.advance();
  expect(r.read().sort()).toEqual(['m1', 'm2', 'm3']);
  expect(r.key('/cursor')).toHaveLength(1);
  expect(r.errors()).toEqual([]);
});

it('leaves nothing out while the server is away, however long, and says why', async () => {
  const r = await mailbox((path) => (path.startsWith('threads/') ? new Response('', { status: 503 }) : undefined));
  at(Date.now() + 2 * HOUR);
  await r.advance();
  expect(r.errors()).toEqual(Array(2).fill('Error: Gmail synchronization failed (status 503)'));
  r.now.answer = () => undefined;
  await r.advance();
  expect(r.read()).toEqual(['m1', 'm2', 'm3']);
});

it('does not leave a thread out because the computer slept between two tries', async () => {
  const busy = only2(() => status(503));
  const r = await mailbox(busy);
  at(Date.now() + 8 * HOUR);
  await r.looks(2);
  expect(r.key('/left-out/')).toEqual([]);
  expect(r.key('/cursor')).toHaveLength(0);
});

it('starts the hour again when the whole mailbox did not answer in between', async () => {
  const busy = only2(() => status(503));
  const r = await mailbox(busy);
  await r.looks(12);
  at(Date.now() + 8 * HOUR);
  r.now.answer = (path) => (path === 'profile' ? status(503) : undefined);
  await r.advance();
  r.now.answer = busy;
  await r.advance();
  expect(r.key('/left-out/')).toEqual([]);
});

it('leaves nothing out when a server that gave threads before goes away', async () => {
  const r = await mailbox(() => undefined);
  r.now.answer = (path) => (path.startsWith('threads/') ? status(503) : undefined);
  await r.advance();
  at(Date.now() + 2 * HOUR);
  await r.looks(11);
  expect(r.key('/left-out/')).toEqual([]);
  expect(r.errors()).toEqual(Array(12).fill('Error: Gmail synchronization failed (status 503)'));
});

it('reads past three neighbours that never answer, and leaves them out in the end', async () => {
  const messages = ['1', '2', '3', '4', '5'].map((n) => mail(`thread${n}`, `m${n}`));
  const r = await mailbox((path) => (/^threads\/thread[123]$/.test(path) ? status(500) : undefined), { messages });
  expect(r.read()).toEqual(['m4', 'm5']);
  expect(r.key('/left-out/')).toEqual([]);
  at(Date.now() + HOUR + 1);
  await r.looks(10);
  expect(r.key('/left-out/')).toHaveLength(3);
  expect(r.key('/cursor')).toHaveLength(1);
  expect(r.errors().join()).not.toContain('synchronization');
});

it('takes a refusal for good as an answer of the server', async () => {
  const messages = ['1', '2', '3', '4', '5'].map((n) => mail(`thread${n}`, `m${n}`));
  const answers: Record<string, number> = { thread1: 503, thread2: 503, thread3: 400, thread4: 503 };
  const r = await mailbox(
    (path) => {
      const code = answers[path.slice('threads/'.length)];
      return code === undefined ? undefined : status(code);
    },
    { messages },
  );
  expect(r.read()).toEqual(['m5']);
  expect(r.key('/left-out/')).toHaveLength(1);
});

it('reads a long thread again when its newest mail is gone between the two requests', async () => {
  const written = mail('thread2', 'm2', 'A question');
  const both = long('thread2', [written, { ...mail('thread2', 'gone'), labelIds: ['DRAFT'] }]);
  const r = await mailbox((path, format) => (path === 'messages/gone' ? status(404) : both(path, format)));
  expect(r.read()).toEqual(['m1', 'm3']);
  expect(r.key('/cursor')).toHaveLength(0);
  r.now.answer = () => undefined;
  await r.advance();
  expect(r.read().sort()).toEqual(['m1', 'm2', 'm3']);
});

it('tells the operator before it notes that it did', async () => {
  const r = await mailbox(() => undefined);
  r.fake.messages.push(mail('thread4', 'm4'));
  r.now.answer = (path) => (path === 'threads/thread4' ? status(400) : undefined);
  r.now.tellFails = true;
  await r.advance();
  expect(r.key('/left-out/')).toEqual([]);
  r.now.tellFails = false;
  await r.advance();
  expect(r.told).toHaveLength(1);
  expect(r.key('/left-out/')).toHaveLength(1);
});

describe('nothing goes on top of a mail nobody read', () => {
  it('only reads on in a thread with a mail that was left out', async () => {
    const r = await mailbox((path) => (path === 'threads/thread1' ? status(400) : undefined), {
      mode: 'draft_only',
      messages: [mail('thread1', 'm1', 'I withdraw')],
    });
    r.now.answer = () => undefined;
    r.fake.messages.push(mail('thread1', 'm9', 'And one more thing'));
    await r.looks(2);
    expect(r.fake.drafts).toEqual([]);
    expect(r.read()).toEqual(['m9']);
    expect(r.notes()).toEqual(['unread_mail']);
    expect(r.told).toHaveLength(2);
    expect(r.told[1]).toMatch(/could not read.*answer.*yourself/i);
  });

  it('only reads on in a long thread with a mail it knows by its headers alone', async () => {
    const mails = [mail('thread1', 'm1', 'I withdraw'), mail('thread1', 'm9', 'And one more thing')];
    const r = await mailbox(long('thread1', mails), { mode: 'draft_only', messages: mails });
    expect(r.fake.drafts).toEqual([]);
    expect(r.notes()).toEqual(['unread_mail']);
    expect(r.told).toHaveLength(1);
  });

  it('drafts in a long thread whose older mails it has read', async () => {
    const mails = [mail('thread1', 'm1', 'A question')];
    const r = await mailbox(() => undefined, { mode: 'observe_only', messages: mails });
    expect(r.read()).toEqual(['m1']);
    await r.close();
    open.pop();
    const again = await mailbox(() => undefined, { mode: 'draft_only', messages: [mail('thread9', 'm0')] });
    for (const [key, value] of r.kv) if (key.includes('/seen/')) again.kv.set(key, value);
    const both = [...mails, mail('thread1', 'm9', 'And one more thing')];
    again.fake.messages = both;
    again.now.answer = long('thread1', both);
    await again.advance();
    expect(again.fake.drafts.map((one) => one.threadId)).toContain('thread1');
  });

  /** A draft waits in thread1, and a later mail there is left out; by now the thread can be read. */
  async function waiting(first: Message, prepare: (r: Awaited<ReturnType<typeof mailbox>>) => Promise<string>) {
    const r = await mailbox(() => undefined, { mode: 'approve_before_send', messages: [first] });
    const held = await prepare(r);
    // The search before a send may not list a new mail yet.
    r.fake.onSearch = async () => Response.json({});
    r.fake.messages.push(mail('thread1', 'm2', 'I withdraw'));
    r.now.answer = (path) => (path === 'threads/thread1' ? status(400) : undefined);
    await r.advance();
    expect(r.key('/left-out/m2')).toHaveLength(1);
    r.now.answer = () => undefined;
    return { r, held };
  }

  it('refuses a yes to an answer', async () => {
    const { r, held } = await waiting(mail('thread1', 'm1'), async (box) => (await box.replies())[0]?.id ?? '');
    await expect(r.channel.sendHeld(held)).rejects.toThrow(/could not read/);
    expect(r.fake.sent).toEqual([]);
  });

  it('refuses a follow-up of ours: its draft, and a yes to one that is there', async () => {
    const follow = { to: 'guest@example.com', subject: 'Re: Question', text: 'A follow-up.', thread: 'thread1' };
    const begin = { ...follow, sessionId: 'dsp-1', contactId: 'c-guest' };
    const ours = { ...mail('thread1', 's1'), labelIds: ['SENT'] };
    const { r, held } = await waiting(ours, async (box) => (await box.channel.compose(begin)).held);
    await expect(r.channel.sendHeld(held)).rejects.toThrow(/could not read/);
    expect(r.fake.sent).toEqual([]);
    const before = r.fake.drafts.length;
    await expect(r.channel.compose(begin)).rejects.toThrow(/could not read/);
    expect(r.fake.drafts).toHaveLength(before);
  });
});

describe('a thread that cannot be read holds up no other', () => {
  it('while a draft of ours waits in it', async () => {
    const r = await mailbox(() => undefined, { mode: 'draft_only', messages: [mail('thread1', 'm1')] });
    expect(r.fake.drafts).toHaveLength(1);
    r.fake.exists = false;
    r.now.answer = (path) => (path === 'threads/thread1' ? status(400) : undefined);
    r.fake.messages.push(mail('thread5', 'm5'));
    await r.looks(2);
    expect(r.read()).toContain('m5');
    // Nobody knows whether it was sent: it keeps waiting.
    expect((await r.replies()).find((one) => one.threadId === 'thread1')?.state).toBe('held');
    expect(r.errors().filter((one) => one.includes('waiting draft') && one.includes('400'))).toHaveLength(1);
    expect(r.errors().join()).not.toContain('synchronization');
  });

  /** An answer to m4 is written, and the mailbox did not take its draft. */
  async function unwritten() {
    const r = await mailbox(() => undefined, { mode: 'draft_only', messages: [mail('thread1', 'm1')] });
    r.fake.messages.push(mail('thread4', 'm4'));
    r.fake.failWrite = true;
    await r.advance();
    r.fake.failWrite = false;
    r.fake.messages.push(mail('thread5', 'm5'));
    return r;
  }

  it('while an answer in it is not written yet, which is given up when the thread is refused', async () => {
    const r = await unwritten();
    r.now.answer = (path) => (path === 'threads/thread4' ? status(400) : undefined);
    await r.looks(2);
    expect(r.read()).toContain('m5');
    expect(r.fake.drafts.map((one) => one.threadId)).toEqual(['thread1', 'thread5']);
    expect(r.told.filter((one) => one.includes('answer'))).toHaveLength(1);
    expect(r.errors().join()).not.toContain('synchronization');
  });

  it('and that answer is written later, once, when it was only not given just then', async () => {
    const r = await unwritten();
    r.now.answer = (path) => (path === 'threads/thread4' ? status(503) : undefined);
    await r.advance();
    expect(r.read()).toContain('m5');
    r.now.answer = () => undefined;
    await r.looks(2);
    expect(r.fake.drafts.map((one) => one.threadId)).toEqual(['thread1', 'thread5', 'thread4']);
    expect(r.model.requests).toHaveLength(3);
    expect(r.told).toEqual([]);
  });

  it('and one written by an older version is not lost', async () => {
    const r = await unwritten();
    const [key = ''] = r.key('/pending');
    r.kv.set(key, JSON.stringify([JSON.parse(r.kv.get(key) ?? '')].flat()[0]));
    await r.advance();
    expect(r.fake.drafts.map((one) => one.threadId)).toContain('thread4');
  });
});
