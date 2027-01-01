// s46-gmail (PANT-4341, D180): the mail with one address as Gmail finds it, in any thread and also what the operator
// wrote there by hand; and a real mail reply that is approved, stopped by it, or changed in the mailbox meanwhile.
import { expect, it, onTestFinished, vi } from 'vitest';
import type { Message } from '../../../../src/adapters/channel/gmail/mail.js';
import { readMail } from '../../../../src/outgoing/mailboxes.js';
import { saidBetween } from '../../../../src/outgoing/out.js';
import { personOf } from '../../../../src/outgoing/person.js';
import { addressIds } from '../../../../src/outgoing/record.js';
import { createRepliesService } from '../../../../src/replies/service.js';
import { createTriage, mailTriage } from '../../../../src/triage/index.js';
import { fakeGmail, incoming } from '../../../support/fake-gmail.js';
import { fakeDomains } from '../../../triage/fixtures.js';
import { mailRig } from './rig.js';

const GUEST = 'guest@example.com';
const OWN = 'operator@example.com';
/** A mail in a thread of its own, `from` one to the other, on a day of March. */
const mail = (id: string, from: string, to: string, day: number, more: object = {}, labels?: string[]): Message => ({
  ...incoming(`Words of ${id} &amp; more`, id, labels ?? [from === OWN ? 'SENT' : 'INBOX']),
  threadId: `thread-${id}`,
  internalDate: String(Date.UTC(2026, 2, day, 9)),
  payload: {
    mimeType: 'text/plain',
    headers: Object.entries({ From: from, To: to, ...more }).map(([name, value]) => ({ name, value })),
    body: { data: Buffer.from(`Words of ${id} &amp; more`).toString('base64url') },
  },
});
const never = new AbortController().signal;

it('finds what was written either way in any thread, by address, and reads the headers only', async () => {
  const { fake, api } = fakeGmail();
  fake.messages = [];
  fake.mailbox = [
    mail('hand', OWN, `Guest <${GUEST}>`, 3),
    mail('copy', OWN, 'else@example.com', 4, { Cc: `Someone <else@example.com>, "Guest, A" <${GUEST}>` }),
    mail('theirs', `Guest <${GUEST}>`, OWN, 2),
    // They only stand in it beside others: nobody of the two wrote to the other.
    mail('others', 'else@example.com', `${OWN}, ${GUEST}`, 5),
  ];
  expect(await api.search([GUEST], never)).toEqual({
    mails: [
      { id: 'copy', thread: 'thread-copy', at: '2026-03-04T09:00:00.000Z', left: true, words: 'Words of copy & more' },
      { id: 'hand', thread: 'thread-hand', at: '2026-03-03T09:00:00.000Z', left: true, words: 'Words of hand & more' },
      {
        id: 'theirs',
        thread: 'thread-theirs',
        at: '2026-03-02T09:00:00.000Z',
        left: false,
        words: 'Words of theirs & more',
      },
    ],
  });
  const [search, ...rest] = fake.queries.filter((url) => url.pathname.includes('/messages'));
  expect(search?.searchParams.get('q')).toBe(
    `{from:"${GUEST}" to:"${GUEST}" cc:"${GUEST}" bcc:"${GUEST}"} -in:drafts -in:chats`,
  );
  expect(rest).toHaveLength(4);
  for (const url of rest) expect(url.searchParams.get('format')).toBe('metadata');
  // It only reads.
  expect(fake.writes).toEqual([]);
});

it('spam, a machine’s own reply and a mail that never left are no answer and no message of ours', async () => {
  const { fake, api } = fakeGmail();
  fake.messages = [];
  fake.mailbox = [
    mail('hand', OWN, GUEST, 1),
    mail('spam', GUEST, OWN, 2, {}, ['SPAM']),
    mail('away', GUEST, OWN, 3, { 'Auto-Submitted': 'auto-replied' }),
    mail('draft', OWN, GUEST, 4, {}, ['DRAFT']),
  ];
  expect((await api.search([GUEST], never)).mails.map((one) => one.id)).toEqual(['hand']);
});

it('looks further a few times when the newest mail says nothing, and then gives up; an odd address is no query', async () => {
  const { fake, api } = fakeGmail();
  fake.messages = [];
  fake.mailbox = [mail('others', 'else@example.com', GUEST, 5), mail('hand', OWN, GUEST, 1)];
  const page = (id: string, nextPageToken: string) => async () =>
    Response.json({ messages: [{ id, threadId: `thread-${id}` }], nextPageToken });
  fake.onSearch = () => (fake.searches.length === 1 ? page('others', 'two') : page('hand', 'three'))();
  expect((await api.search([GUEST], never)).mails.map((one) => one.id)).toEqual(['hand']);
  expect(fake.searches.map((url) => url.searchParams.get('pageToken'))).toEqual([null, 'two']);
  fake.searches = [];
  fake.onSearch = page('others', 'more');
  expect(await api.search([GUEST], never)).toEqual({ mails: [], unclear: 'many' });
  expect(fake.searches).toHaveLength(3);
  fake.searches = [];
  for (const odd of ['a"b@example.com', 'x} in:anywhere', ''])
    expect(await api.search([odd], never)).toEqual({ mails: [], unclear: 'address' });
  expect(fake.searches).toEqual([]);
});

it.each([
  ['a comma in the quoted name', '"Guest, Alex" <guest@example.com>'],
  ['a comma nobody quoted', 'Guest, Alex <guest@example.com>'],
  ['an encoded name', '=?UTF-8?Q?Guest=2C_J=C3=B6rg?= <Guest@Example.com>'],
  ['a comment', 'guest@example.com (Alex, at work)'],
  ['another address as the name', '"else@example.com" <guest@example.com>'],
])('knows a mail of theirs with %s', async (_, from) => {
  const { fake, api } = fakeGmail();
  fake.messages = [];
  fake.mailbox = [mail('theirs', from, OWN, 2)];
  expect((await api.search([GUEST], never)).mails).toMatchObject([{ id: 'theirs', left: false }]);
});

it('a mail whose sender cannot be read is not called read, unless a newer one says who wrote last', async () => {
  const { fake, api } = fakeGmail();
  fake.messages = [];
  fake.mailbox = [mail('odd', `Alex <guest@example.com`, OWN, 3), mail('hand', OWN, GUEST, 2)];
  expect(await api.search([GUEST], never)).toMatchObject({
    mails: [{ id: 'hand' }],
    unclear: '2026-03-03T09:00:00.000Z',
  });
  fake.mailbox.push(mail('later', OWN, GUEST, 4));
  expect((await api.search([GUEST], never)).unclear).toBeUndefined();
});

it('looks for an address with a plus tag with and without it', async () => {
  const { fake, api } = fakeGmail();
  fake.messages = [];
  fake.mailbox = [mail('tag', 'guest+work@example.com', OWN, 3), mail('none', GUEST, OWN, 2)];
  const found = await api.search(['guest+work@example.com', GUEST], never);
  expect(found.mails.map((one) => one.id)).toEqual(['tag', 'none']);
});

it('another tag at the same relay is another person', async () => {
  const { fake, api } = fakeGmail();
  fake.messages = [];
  fake.mailbox = [
    mail('other', 'reply+two@relay.example', OWN, 4),
    mail('own', 'reply+one@relay.example', OWN, 3),
    mail('bare', OWN, 'reply@relay.example', 2),
  ];
  // Gmail finds more than was asked for: words, not addresses.
  fake.onSearch = async () => Response.json({ messages: fake.mailbox.map(({ id, threadId }) => ({ id, threadId })) });
  const ids = async (...names: string[]) => (await api.search(names, never)).mails.map((one) => one.id);
  expect(await ids('reply+one@relay.example', 'reply@relay.example')).toEqual(['own', 'bare']);
  expect(await ids('reply@relay.example')).toEqual(['bare']);
});

it('a mail to several names is theirs too, and a name that looks like an address is none', async () => {
  const { fake, api } = fakeGmail();
  fake.messages = [];
  fake.mailbox = [
    mail('group', OWN, `Team: "Else, Kim" <else@example.com>, "Guest, Alex" <${GUEST}>;`, 2),
    mail('name', OWN, `"${GUEST}" <else@example.com>`, 3),
  ];
  expect((await api.search([GUEST], never)).mails.map((one) => one.id)).toEqual(['group']);
});

/** A mail reply that waits in the mailbox of a connection that sends on a yes. */
async function rig(configure?: Parameters<typeof mailRig>[0]) {
  const told: string[] = [];
  const r = await mailRig(configure, {}, undefined, {
    ownSalt: true,
    connected: true,
    autonomy: () => 'approve_before_send',
    tell: (text) => void told.push(text),
    outbound: async () => true,
    // As the running service has it: triage keeps who a thread is with.
    triage: (store, connection) =>
      mailTriage({
        store,
        connection,
        triage: createTriage({ domains: fakeDomains({ 'example.com': 1200 }), freeMailDomains: [] }),
      }),
  });
  onTestFinished(() => r.close());
  expect(r.errors).toEqual([]);
  const [held] = await r.replies();
  const id = held?.id ?? '';
  const replies = createRepliesService({
    clock: r.time.clock,
    async deliver() {
      throw new Error('Unexpected delivery');
    },
    mailConnections: async () => ({
      channels: [{ id: 'channel.gmail', audience: 'guests', autonomy: 'approve_before_send' }],
      responding: true,
    }),
    sendHeld: (_slug, reply, how) => r.channel.sendHeld(reply.id, how),
    writeHeld: (_slug, reply, how) => r.channel.writeHeld(reply.id, how),
  });
  const now = () => r.time.clock.now();
  return {
    ...r,
    told,
    now,
    held: async () => (await r.replies()).find((one) => one.id === id),
    show: () => replies.show(r.home, r.slug, id),
    approve: (seen?: string) => replies.approve(r.home, r.slug, id, undefined, seen === undefined ? {} : { seen }),
    /** The operator writes to the guest by hand, in another thread. */
    byHand: () => {
      r.time.elapse(1_000);
      r.fake.mailbox.push({ ...mail('hand', OWN, GUEST, 1), internalDate: String(now()) });
      r.time.elapse(61_000);
    },
  };
}

it('mail written by hand in another thread stops the yes, is shown, and a yes given with it shown sends', async () => {
  const r = await rig();
  r.byHand();
  expect(await r.approve()).toMatchObject({ ok: false, reason: expect.stringContaining('from your own mailbox') });
  expect(r.fake.sent).toEqual([]);
  const shown = await r.show();
  expect(shown).toMatchObject({ out: [{ byHand: true, words: 'Words of hand & more' }], unread: [] });
  expect(await r.approve(shown?.seen)).toMatchObject({ ok: true });
  expect(r.fake.sent).toEqual(['d1']);
});

it('a draft waiting in the mailbox is taken back once mail written by hand is out', async () => {
  const r = await rig();
  const later = Date.now() + 16 * 60_000;
  r.byHand();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
  onTestFinished(() => clock.mockRestore());
  await r.advance();
  expect(r.errors).toEqual([]);
  expect(r.fake.writes).toEqual(['drafts', 'delete drafts/d1']);
  expect(r.told).toEqual([expect.stringMatching(/taken out of your mailbox: a mail from your own mailbox/)]);
  expect(await r.held()).toMatchObject({ state: 'held', keptMail: { to: GUEST } });
});

it('what was checked is what leaves, also when the draft is changed in the mailbox during the check', async () => {
  const r = await rig();
  r.time.elapse(61_000);
  r.fake.onSearch = async () => {
    r.fake.edited = { text: 'Words nobody checked.' };
    return undefined;
  };
  expect(await r.approve()).toMatchObject({ ok: true });
  expect(r.fake.searches.length).toBeGreaterThan(0);
  expect(r.fake.sentRaw).toHaveLength(1);
  const words = Buffer.from(r.fake.sentRaw[0]?.split('\r\n\r\n')[1] ?? '', 'base64').toString();
  expect(words).toContain('Thank you, noted.');
});

it('a draft is kept in Cardea while the mailbox cannot be searched, and nothing leaves', async () => {
  const r = await rig((fake) => {
    fake.onSearch = async () => new Response('outside error', { status: 503 });
  });
  expect(r.fake.writes).toEqual([]);
  expect(await r.held()).toMatchObject({ state: 'held', keptMail: { to: GUEST } });
  expect(r.told).toEqual([expect.stringContaining('channel.gmail could not be read just now')]);
  const shown = await r.show();
  expect(shown?.seen).toBeUndefined();
  expect(await r.approve()).toMatchObject({ ok: false, reason: expect.stringContaining('channel.gmail') });
  expect(r.fake.posted).toEqual([]);
  r.fake.onSearch = undefined;
  expect(await r.approve((await r.show())?.seen)).toMatchObject({ ok: true });
  expect(r.fake.posted).toHaveLength(1);
});

it('its own mail is known by its id, so one written by hand a minute later stands beside it', async () => {
  const r = await rig();
  r.time.elapse(61_000);
  expect(await r.approve()).toMatchObject({ ok: true });
  const at = r.now();
  // The mail that left, and one the operator wrote themselves in another thread.
  r.fake.mailbox.push({ ...mail('s1', OWN, GUEST, 1), internalDate: String(at) });
  const people = addressIds(r.salt, { email: GUEST });
  const open = async () => {
    const files = [{ receptionistId: r.store.receptionistId, db: r.store }];
    await readMail(
      files,
      r.salt,
      { home: r.home, persons: [await personOf(files, r.salt, people)] },
      { maxAgeMs: 0, now: r.now() },
    );
    const none = { leftTo: async () => [] } as unknown as Parameters<typeof saidBetween>[1];
    return (await saidBetween(files, none, r.store.receptionistId, people)).open;
  };
  r.time.elapse(60_000);
  expect((await open()).map((one) => one.byHand ?? false)).toEqual([false]);
  r.fake.mailbox.push({ ...mail('hand', OWN, GUEST, 1), internalDate: String(at + 60_000) });
  r.time.elapse(60_000);
  expect((await open()).map((one) => one.byHand ?? false).sort()).toEqual([false, true]);
});

it.each(['Guest @ Work, Inc. <guest@example.com>', 'Guest <guest@example.com'])(
  'a yes does not cover a mail from %s in another thread before it was shown, nor a later one',
  async (from) => {
    const r = await rig();
    const comes = (id: string) => {
      r.time.elapse(1_000);
      r.fake.mailbox.push({ ...mail(id, from, OWN, 1), internalDate: String(r.now()) });
      r.time.elapse(61_000);
    };
    const early = (await r.show())?.seen;
    comes('odd1');
    expect(await r.approve(early)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/cannot tell apart.*then approve this again/),
    });
    const { seen, unread } = (await r.show()) ?? {};
    expect(unread).toEqual([expect.stringMatching(/cannot tell apart/)]);
    comes('odd2');
    expect(await r.approve(seen)).toMatchObject({ ok: false, reason: expect.stringMatching(/cannot tell apart/) });
    expect(r.fake.sent).toEqual([]);
    expect(await r.approve((await r.show())?.seen)).toMatchObject({ ok: true });
  },
);

it('nothing goes on top of a mail of the thread whose sender cannot be read, whatever the yes names (PANT-4633)', async () => {
  const r = await rig();
  const before = (await r.show())?.seen;
  r.time.elapse(1_000);
  const odd = mail('odd', 'Guest @ Work, Inc. <guest@example.com>', OWN, 1);
  r.fake.messages.push({ ...odd, threadId: 'thread1', internalDate: String(r.now()) });
  r.time.elapse(61_000);
  expect(await r.approve(before)).toMatchObject({ ok: false, reason: expect.stringMatching(/could not read/) });
  await r.advance();
  expect(r.told.filter((text) => /whose sender Cardea cannot read/.test(text))).toHaveLength(1);
  expect(await r.approve(before)).toMatchObject({ ok: false });
  expect(await r.approve((await r.show())?.seen)).toMatchObject({
    ok: false,
    reason: expect.stringMatching(/could not read/),
  });
  expect(r.fake.sent).toEqual([]);
});
