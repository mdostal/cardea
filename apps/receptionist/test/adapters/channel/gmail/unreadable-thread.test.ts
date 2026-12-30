// One mail the server does not give, or gives too large or not as expected, is left out and noted: everything after
// it is read, and the log names the reason and nothing of the mail (PANT-4633).
import { afterEach, expect, it, vi } from 'vitest';
import type { Message } from '../../../../src/adapters/channel/gmail/mail.js';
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

/** A mailbox of three threads, of which `answer` may spoil some. */
async function mailbox(answer: Answer) {
  const told: string[] = [];
  const now = { answer };
  const r = await mailRig(
    (fake) => {
      fake.messages = [mail('thread1', 'm1'), mail('thread2', 'm2'), mail('thread3', 'm3')];
      fake.threads = Object.fromEntries(fake.messages.map((one) => [one.threadId, [one]]));
      const real = fake.fetchImpl;
      fake.fetchImpl = async (input, init) => {
        const url = new URL(input);
        const path = url.pathname.split('/me/')[1] ?? '';
        const own = now.answer(path, url.searchParams.get('format'));
        if (own) return own;
        const thread = fake.threads[path.slice('threads/'.length)];
        return path.startsWith('threads/') && thread ? Response.json({ messages: thread }) : real(input, init);
      };
    },
    {},
    undefined,
    {
      audience: 'operator_only',
      autonomy: () => 'observe_only' as never,
      tell: async (text: string) => {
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
  };
}

it.each<[string, string, () => Response]>([
  ['too large, even its newest mail alone', 'size_cap', () => Response.json({ messages: HUGE })],
  ['not in the expected shape', 'provider_error', () => Response.json({ messages: [{ id: 'private words' }] })],
  ['refused for good', 'status 400', () => new Response('private words', { status: 400 })],
])('leaves out a thread that is %s, reads the rest and keeps its place', async (_, reason, bad) => {
  const r = await mailbox((path) => (path === 'threads/thread2' ? bad() : undefined));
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
  const r = await mailbox((path, format) => {
    if (path === 'messages/m2') return Response.json(newest);
    if (path !== 'threads/thread2') return undefined;
    if (format === 'full') return Response.json({ messages: HUGE });
    return Response.json({
      messages: [older, newest].map(({ payload, ...one }) => ({ ...one, payload: { headers: payload.headers } })),
    });
  });
  expect(r.errors()).toEqual([]);
  expect(r.read()).toEqual(['m1', 'm2', 'm3']);
  expect(JSON.stringify(r.ofType('turn.heard'))).toContain('The newest mail');
});

it('asks again for a thread the server does not give just now, and leaves it out after an hour', async () => {
  const busy: Answer = (path) => (path === 'threads/thread2' ? new Response('', { status: 503 }) : undefined);
  const r = await mailbox(busy);
  expect(r.read()).toEqual(['m1', 'm3']);
  expect(r.key('/cursor')).toHaveLength(0);
  expect(r.errors()).toEqual([]);
  const later = Date.now() + HOUR + 1;
  vi.spyOn(Date, 'now').mockReturnValue(later);
  await r.advance();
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
  const later = Date.now() + 2 * HOUR;
  vi.spyOn(Date, 'now').mockReturnValue(later);
  await r.advance();
  expect(r.errors()).toEqual(Array(2).fill('Error: Gmail synchronization failed (status 503)'));
  r.now.answer = () => undefined;
  await r.advance();
  expect(r.read()).toEqual(['m1', 'm2', 'm3']);
});
