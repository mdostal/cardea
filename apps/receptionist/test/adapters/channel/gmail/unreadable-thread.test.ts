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
  {
    mode = 'observe_only',
    messages = [mail('thread1', 'm1'), mail('thread2', 'm2'), mail('thread3', 'm3')],
    settings = {},
  } = {} as {
    mode?: Autonomy;
    settings?: { exclude?: string };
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
    settings,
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

/** A mail whose only text is this HTML. */
const html = (thread: string, id: string, text: string): Message => {
  const one = mail(thread, id, text);
  return { ...one, payload: { ...one.payload, mimeType: 'text/html' } };
};
const heardTexts = (r: Awaited<ReturnType<typeof mailbox>>) =>
  r.ofType('turn.heard').map((one) => one.untrusted?.text?.text);
/** What the model was asked with for its last answer. */
const asked = (r: Awaited<ReturnType<typeof mailbox>>) =>
  JSON.stringify([r.model.requests.at(-1)?.history, r.model.requests.at(-1)?.input.context]);
const from = (one: Message, sender: string): Message => ({
  ...one,
  payload: {
    ...one.payload,
    headers: one.payload.headers?.map((h) => (h.name === 'From' ? { ...h, value: sender } : h)),
  },
});

describe('a mail that is only HTML', () => {
  it('is read as its words, and nothing in it is a rule', async () => {
    const body = '<style>p{}</style><p>I <b>withdraw</b> &amp; thank you.</p><script>private()</script>';
    const r = await mailbox(() => undefined, { mode: 'draft_only', messages: [html('thread1', 'm1', body)] });
    expect(heardTexts(r)).toEqual(['I withdraw & thank you.']);
    expect(r.model.requests[0]?.input.rules.text).not.toContain('withdraw');
    expect(r.fake.drafts).toHaveLength(1);
    expect(r.told).toEqual([]);
  });

  it.each([
    ['a picture behind a link', '<a href="https://example.com/a"><img src="https://example.com/b.png"></a>'],
    ['more than is read', `<p>I withdraw</p>${'<br>'.repeat(300_000)}`],
  ])('counts as not read when it is %s: told once, and nothing goes on top of it', async (_, body) => {
    const r = await mailbox(() => undefined, { mode: 'draft_only', messages: [html('thread1', 'm1', body)] });
    expect(r.read()).toEqual([]);
    expect(r.errors()).toEqual(['Error: A mail could not be read and was left out (no_text)']);
    expect(r.told).toEqual([expect.stringContaining('cannot read')]);
    await r.advance();
    expect(r.told).toHaveLength(1);
    r.fake.messages.push(mail('thread1', 'm9', 'And one more thing'));
    await r.looks(2);
    expect(r.fake.drafts).toEqual([]);
    expect(r.notes()).toEqual(['unread_mail']);
    expect(r.told).toHaveLength(2);
    expect(r.errors()).toHaveLength(1);
  });

  it('is told once when a mail that can be read came with it', async () => {
    const messages = [html('thread1', 'm1', '<img>'), mail('thread1', 'm2')];
    const r = await mailbox(() => undefined, { mode: 'draft_only', messages });
    expect(r.fake.drafts).toEqual([]);
    expect(r.notes()).toEqual(['unread_mail']);
    expect(r.told).toHaveLength(1);
    expect(r.key('/left-out/')).toHaveLength(1);
  });
});

it('says of a long thread that it is too long to read in full', async () => {
  const mails = [mail('thread1', 'm1', 'I withdraw'), mail('thread1', 'm9')];
  const r = await mailbox(long('thread1', mails), { mode: 'draft_only', messages: mails });
  expect(r.told).toEqual([expect.stringContaining('too long to read in full')]);
});

describe('several new mails of one thread at one look', () => {
  it('are all heard, oldest first, and answered once', async () => {
    const messages = [mail('thread1', 'm1', 'First'), mail('thread1', 'm2', 'Second'), mail('thread1', 'm3', 'Third')];
    const r = await mailbox(() => undefined, { mode: 'draft_only', messages });
    expect(heardTexts(r)).toEqual(['First', 'Second', 'Third']);
    expect(r.notes()).toEqual(['with_newest', 'with_newest']);
    expect(r.model.requests).toHaveLength(1);
    expect(asked(r)).toMatch(/First.*Second.*Third/);
    expect(r.fake.drafts).toHaveLength(1);
    expect(r.fake.drafts[0]?.raw).toContain('In-Reply-To: <m3@example.com>');
    expect(r.read()).toEqual(expect.arrayContaining(['m1', 'm2', 'm3']));
    await r.advance();
    expect(heardTexts(r)).toHaveLength(3);
    const heard = await r.store.all('select message_ref from message_record where direction = ?', ['heard']);
    expect(heard).toHaveLength(3);
  });

  it('are each heard and not answered when different people wrote them', async () => {
    const messages = [from(mail('thread1', 'm1', 'Private'), 'other@example.net'), mail('thread1', 'm2', 'Second')];
    const r = await mailbox(() => undefined, { mode: 'draft_only', messages });
    expect(heardTexts(r)).toEqual(['Private', 'Second']);
    expect(r.model.requests).toEqual([]);
    expect(r.fake.drafts).toEqual([]);
    expect(r.notes()).toEqual(['several_wrote', 'several_wrote']);
    expect(r.told).toEqual([expect.stringContaining('Several people')]);
  });
});

describe('a yes to a draft when a new mail came that nobody read yet', () => {
  /** A draft waits for a yes; the search does not list the new mail yet. */
  async function drafted(next: Message) {
    const r = await mailbox(() => undefined, { mode: 'approve_before_send', messages: [mail('thread1', 'm1')] });
    r.fake.onSearch = async () => Response.json({});
    const held = (await r.replies())[0]?.id ?? '';
    r.fake.messages.push(next);
    return { r, held };
  }

  it('sends nothing, says why, and is tried again later', async () => {
    const { r, held } = await drafted(mail('thread1', 'm2', 'I withdraw'));
    await expect(r.channel.sendHeld(held)).rejects.toThrow(/has not read yet/);
    expect(r.fake.sent).toEqual([]);
  });

  it('sends nothing on top of one that cannot be read', async () => {
    const { r, held } = await drafted(html('thread1', 'm2', '<img>'));
    await expect(r.channel.sendHeld(held)).rejects.toThrow(/could not read/);
    expect(r.fake.sent).toEqual([]);
  });

  it('looks past the draft itself, which stands last in the thread', async () => {
    const { r, held } = await drafted(mail('thread1', 'm2', 'I withdraw'));
    r.fake.messages.push({ ...mail('thread1', 'dm1'), labelIds: ['DRAFT'] });
    await expect(r.channel.sendHeld(held)).rejects.toThrow(/has not read/);
    expect(r.fake.sent).toEqual([]);
  });

  it('still sends when an automated answer came', async () => {
    const auto = mail('thread1', 'm2', 'Out of office');
    auto.payload.headers?.push({ name: 'Auto-Submitted', value: 'auto-replied' });
    const { r, held } = await drafted(auto);
    await r.channel.sendHeld(held);
    expect(r.fake.sent).toHaveLength(1);
  });

  it('writes no follow-up of ours either', async () => {
    const { r } = await drafted(mail('thread1', 'm2', 'I withdraw'));
    r.fake.messages.unshift({ ...mail('thread1', 's0'), labelIds: ['SENT'] });
    const before = r.fake.drafts.length;
    const follow = { to: 'guest@example.com', subject: 'Re: Question', text: 'Hello again.', thread: 'thread1' };
    await expect(r.channel.compose({ ...follow, sessionId: 'dsp-1', contactId: 'c-guest' })).rejects.toThrow(
      /has not read/,
    );
    expect(r.fake.drafts).toHaveLength(before);
  });
});

describe('when the first threads of a mailbox never answer', () => {
  const numbered = (n: number) => Array.from({ length: n }, (_, i) => mail(`thread${i + 1}`, `m${i + 1}`));
  const fails = (bad: (n: number) => boolean): Answer => {
    return (path) => (bad(Number(/^threads\/thread(\d+)$/.exec(path)?.[1] ?? 0)) ? status(500) : undefined);
  };

  it('reads the later ones at once, and leaves out the bad ones after an hour', async () => {
    const r = await mailbox(
      fails((n) => n >= 1 && n <= 10),
      { messages: numbered(12) },
    );
    expect(r.read()).toEqual(['m11', 'm12']);
    expect(r.key('/left-out/')).toEqual([]);
    at(Date.now() + HOUR + 1);
    await r.looks(10);
    expect(r.key('/left-out/')).toHaveLength(10);
    expect(r.key('/cursor')).toHaveLength(1);
  });

  it('asks other later threads at every look until one is given', async () => {
    const r = await mailbox(
      fails((n) => n >= 1 && n !== 19),
      { messages: numbered(20) },
    );
    expect(r.read()).toEqual([]);
    await r.looks(4);
    expect(r.read()).toEqual(['m19']);
  });

  it('leaves nothing out while it gives none at all, and asks for a few only', async () => {
    const r = await mailbox(
      fails((n) => n >= 1),
      { messages: numbered(40) },
    );
    const before = r.fake.queries.length;
    at(Date.now() + 2 * HOUR);
    let threads = 0;
    const answer = r.now.answer;
    r.now.answer = (path, format) => {
      if (path.startsWith('threads/')) threads++;
      return answer(path, format);
    };
    await r.advance();
    expect(threads).toBe(13);
    await r.looks(11);
    expect(r.key('/left-out/')).toEqual([]);
    expect(r.key('/cursor')).toEqual([]);
    expect(r.fake.queries.length).toBeGreaterThan(before);
  });
});

const automated = (one: Message, value = 'auto-replied'): Message => {
  one.payload.headers?.push({ name: 'Auto-Submitted', value });
  return one;
};
const NO_NAME = 'Alex <guest@example.com';

describe('a question that is not the last mail of its thread', () => {
  const question = () => mail('thread1', 'm1', 'A question');
  it.each<[string, Message]>([
    ['an automated answer', automated(mail('thread1', 'm2', 'Out of office'))],
    ['a mail of an excluded sender', from(mail('thread1', 'm2', 'Notice'), 'robot@example.net')],
    [
      'our own out-of-office',
      automated({ ...from(mail('thread1', 'm2', 'Away'), 'operator@example.com'), labelIds: ['SENT'] }),
    ],
  ])('is heard and answered when %s came after it', async (_, last) => {
    const r = await mailbox(() => undefined, {
      mode: 'draft_only',
      messages: [question(), last],
      settings: { exclude: 'robot@example.net' },
    });
    expect(heardTexts(r)).toEqual(['A question']);
    expect(r.fake.drafts).toHaveLength(1);
    expect(r.fake.drafts[0]?.raw).toContain('In-Reply-To: <m1@example.com>');
    await r.advance();
    expect(r.model.requests).toHaveLength(1);
    expect(r.told).toEqual([]);
  });

  it('is left alone when we answered it ourselves', async () => {
    const answer = { ...from(mail('thread1', 'm2', 'Yes'), 'operator@example.com'), labelIds: ['SENT'] };
    const messages = [question(), answer, automated(mail('thread1', 'm3', 'Out of office'))];
    const r = await mailbox(() => undefined, { mode: 'draft_only', messages });
    expect(heardTexts(r)).toEqual([]);
    expect(r.fake.drafts).toEqual([]);
  });

  it('is heard in a thread too long for one answer', async () => {
    const mails = [question(), automated(mail('thread1', 'm2', 'Out of office'))];
    const r = await mailbox(long('thread1', mails), { mode: 'draft_only', messages: mails });
    expect(heardTexts(r)).toEqual(['A question']);
    expect(r.fake.drafts).toHaveLength(1);
  });

  it('is heard, not answered, and told when a mail came after it that cannot be read', async () => {
    const messages = [question(), html('thread1', 'm2', '<img>')];
    const r = await mailbox(() => undefined, { mode: 'draft_only', messages });
    expect(heardTexts(r)).toEqual(['A question']);
    expect(r.notes()).toEqual(['unread_mail']);
    expect(r.fake.drafts).toEqual([]);
    expect(r.told).toEqual([expect.stringMatching(/could not read.*answer it there yourself/)]);
    await r.advance();
    expect(r.told).toHaveLength(1);
  });

  it('is told when only its headers are known', async () => {
    const mails = [question(), html('thread1', 'm2', '<img>')];
    const r = await mailbox(long('thread1', mails), { mode: 'draft_only', messages: mails });
    expect(r.fake.drafts).toEqual([]);
    expect(r.told).toContainEqual(expect.stringContaining('too long to read in full'));
    await r.advance();
    expect(r.told.filter((one) => one.includes('too long'))).toHaveLength(1);
  });
});

describe('a mail whose sender cannot be read', () => {
  const odd = () => from(mail('thread1', 'm1', 'I withdraw'), NO_NAME);
  it.each([[true], [false]])('keeps its thread without a draft (both at one look: %s)', async (together) => {
    const next = mail('thread1', 'm2', 'And one more thing');
    const r = await mailbox(() => undefined, { mode: 'draft_only', messages: together ? [odd(), next] : [odd()] });
    if (!together) {
      expect(r.told).toEqual([expect.stringContaining('whose sender Cardea cannot read')]);
      r.fake.messages.push(next);
    }
    await r.looks(2);
    expect(r.model.requests).toEqual([]);
    expect(r.fake.drafts).toEqual([]);
    expect(r.notes()).toEqual(['unread_mail']);
    expect(r.told.at(-1)).toMatch(/earlier mail that Cardea could not read/);
    expect(r.told).toHaveLength(together ? 1 : 2);
  });

  it('stops a yes to a draft that waits, also after the operator was told of it', async () => {
    const r = await mailbox(() => undefined, { mode: 'approve_before_send', messages: [mail('thread1', 'm0')] });
    r.fake.onSearch = async () => Response.json({});
    const held = (await r.replies())[0]?.id ?? '';
    r.fake.messages.push(odd());
    await expect(r.channel.sendHeld(held)).rejects.toThrow(/could not read/);
    await r.advance();
    await expect(r.channel.sendHeld(held)).rejects.toThrow(/could not read/);
    r.fake.messages.push(mail('thread1', 'm2', 'And one more thing'));
    await r.advance();
    await expect(r.channel.sendHeld(held)).rejects.toThrow(/could not read/);
    // An older version noted it as if it had been read.
    const [note = ''] = r.key('/left-out/m1');
    r.kv.delete(note);
    r.kv.set(note.replace('/left-out/', '/seen/'), '1');
    await expect(r.channel.sendHeld(held)).rejects.toThrow(/could not read/);
    expect(r.fake.sent).toEqual([]);
  });
});

it('tells again when several people write in a thread once more, and once each time', async () => {
  const pair = (n: number) => [
    from(mail('thread1', `a${n}`, 'One'), 'other@example.net'),
    mail('thread1', `b${n}`, 'Two'),
  ];
  const r = await mailbox(() => undefined, { mode: 'draft_only', messages: pair(1) });
  await r.advance();
  expect(r.told).toHaveLength(1);
  r.fake.messages.push(mail('thread1', 'm5', 'Alone'));
  await r.advance();
  expect(r.fake.drafts).toHaveLength(1);
  expect(r.told).toHaveLength(1);
  // That answer is out of the way.
  r.fake.exists = false;
  await r.advance();
  r.fake.messages.push(...pair(2));
  await r.looks(2);
  expect(r.fake.drafts).toHaveLength(1);
  expect(r.told).toEqual(Array(2).fill(expect.stringContaining('Several people')));
});

it('takes a yes given to the exact text when only an automated answer came after the question', async () => {
  const messages = [mail('thread1', 'm1'), automated(mail('thread1', 'm2', 'Out of office'))];
  const r = await mailbox(() => undefined, { mode: 'approve_before_send', messages });
  r.fake.onSearch = async () => Response.json({});
  const held = (await r.replies())[0]?.id ?? '';
  await r.channel.sendApproved(held, await r.channel.heldDraft(held));
  expect(r.fake.sent).toHaveLength(1);
});
