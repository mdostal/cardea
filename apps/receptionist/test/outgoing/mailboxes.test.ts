// s46-gmail (PANT-4341, D180): before anything goes out to somebody, the operator's own mailboxes are searched for the
// mail with them. What was written by hand counts, a mailbox that cannot be read stops it, and what no search covers is
// said. The mailbox is a function here; the real search is in test/adapters/channel/gmail/search.test.ts.

import { expect, it, onTestFinished, vi } from 'vitest';
import { imapApi } from '../../src/adapters/channel/imap/api.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import type { FoundMail, MailFound, MailSearch } from '../../src/outgoing/found-mail.js';
import { folderGap } from '../../src/outgoing/found-mail.js';
import { createGate, type GateDeps } from '../../src/outgoing/gate.js';
import { MAIL_ADDRESSES, readMail, serveMailbox, sweep } from '../../src/outgoing/mailboxes.js';
import type { Outgoing } from '../../src/outgoing/message.js';
import { saidBetween } from '../../src/outgoing/out.js';
import { handOver } from '../../src/outgoing/permit.js';
import { personOf } from '../../src/outgoing/person.js';
import { addressIds, recordHeard, recordLeft, recordTie } from '../../src/outgoing/record.js';
import { recoverSends } from '../../src/outgoing/settle.js';
import { createRepliesService } from '../../src/replies/service.js';
import { readShown } from '../../src/replies/shown.js';
import { holdReply } from '../../src/replies/store.js';
import { readSettings } from '../../src/settings/service.js';
import { ensureContactSalt } from '../../src/store/contact-salt.js';
import type { ReceptionistStore } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { homeWith } from '../calls-store/fixtures.js';
import { config } from '../support/fake-imap.js';
import { imapServer } from '../support/imap-server.js';

const MAIL = 'riley@example.com';
const START = Date.parse('2026-03-02T10:00:00.000Z'); // a Monday
const HAND: FoundMail = {
  id: 'g1',
  thread: 'other-thread',
  at: '2026-03-01T09:00:00.000Z',
  left: true,
  words: 'Here is the offer we talked about.',
};
const answered: FoundMail = { ...HAND, id: 'g2', at: '2026-03-01T12:00:00.000Z', left: false, words: 'Thank you!' };

type More = {
  [K in 'purpose' | 'channelId' | 'text' | 'to']?: Outgoing[K];
} & { automatic?: boolean; seenAt?: string; answers?: { ref: string } };

async function rig(channels: string[] = ['channel.gmail']) {
  const f = await homeWith(['studio', 'sales']);
  const store = await f.stores.get(f.slugs.studio as Slug);
  const other = await f.stores.get(f.slugs.sales as Slug);
  const salt = await ensureContactSalt(store);
  const time = { now: START };
  const left: string[] = [];
  const connect = async (on: ReceptionistStore, ids: string[]) => {
    const { document } = await readSettings(on);
    const channelsOf = ids.map((id) => ({ id, settings: {}, audience: 'guests' }));
    await on.run(
      `insert into settings (singleton, document, updated_at) values (1, ?, ?)
         on conflict (singleton) do update set document = excluded.document`,
      [JSON.stringify({ ...document, channels: channelsOf }), new Date(START).toISOString()],
    );
  };
  await connect(store, channels);
  /** The mailbox: the mail with each address, and who was asked for. */
  const mailbox: Record<string, FoundMail[]> = {};
  const asked: string[] = [];
  const box = {
    search: (async (spellings) => ({ mails: spellings.flatMap((one) => mailbox[one] ?? []) })) as MailSearch,
  };
  const serve = (on = store) => {
    const close = serveMailbox(on, 'channel.gmail', (spellings, signal) => {
      asked.push(spellings[0] as string);
      return box.search(spellings, signal);
    });
    onTestFinished(() => close().catch(() => {}));
    return close;
  };
  const close = channels.includes('channel.gmail') ? serve() : async () => {};
  const gate = (more: Partial<GateDeps> = {}, on = store) =>
    createGate(on, { salt, now: () => time.now, wait: async () => {}, ...more });
  const send = async (more: More = {}, deps: Partial<GateDeps> = {}) => {
    time.now += 1_000;
    const of = {
      purpose: 'reply',
      channelId: 'channel.slack',
      thread: 'D1',
      text: 'Tuesday works.',
      to: { emails: [MAIL] },
      seenAt: new Date(time.now).toISOString(),
      ...more,
    } as Outgoing;
    try {
      await gate(deps).send(of, async (permit) => {
        await handOver(permit, {
          thread: of.thread,
          text: of.text,
          recipients: [...(of.to.emails ?? []), ...(of.to.phones ?? [])],
        });
        left.push(of.channelId);
      });
      return 'it left';
    } catch (error) {
      return (error as Error).message;
    }
  };
  const [id = ''] = addressIds(salt, { email: MAIL });
  const heard = (ref: string, more: object = {}) =>
    recordHeard(store, salt, {
      contactId: id,
      channelId: 'channel.slack',
      threadId: 'D1',
      ref,
      at: new Date(time.now).toISOString(),
      ...more,
    });
  const count = async (table: string) => (await store.all(`select 1 from ${table}`)).length;
  return {
    ...f,
    store,
    other,
    salt,
    time,
    left,
    connect,
    mailbox,
    asked,
    box,
    serve,
    close,
    gate,
    send,
    id,
    heard,
    count,
  };
}

it.each(['channel.slack', 'channel.gmail'])(
  'mail written by hand in another thread, without an answer, stops a message on %s',
  async (channelId) => {
    const r = await rig();
    r.mailbox[MAIL] = [HAND];
    expect(await r.send({ channelId })).toMatch(
      /^Not sent: a mail from your own mailbox \(channel\.gmail\) of Sunday 1 March has no answer yet\./,
    );
    r.mailbox[MAIL] = [answered, HAND];
    expect(await r.send({ channelId })).toBe('it left');
    expect(r.left).toEqual([channelId]);
  },
);

it('mail of theirs that came in after the message was written stops it', async () => {
  const r = await rig();
  r.mailbox[MAIL] = [answered];
  expect(await r.send({ seenAt: '2026-03-01T10:00:00.000Z' })).toMatch(
    /a new message came in from this person on channel\.gmail on Sunday 1 March, after this was written/,
  );
  expect(await r.send()).toBe('it left');
});

it.each(['cli', 'api', 'mcp'] as const)(
  'over %s the mail is shown before the yes, and a yes that names it sends',
  async (via) => {
    const r = await rig();
    r.mailbox[MAIL] = [HAND];
    await r.heard('m1');
    r.time.now += 1_000;
    const made = await holdReply(r.store, {
      sessionId: 's1',
      channelId: 'channel.slack',
      threadId: 'D1',
      inReplyTo: 'm1',
      contactId: r.id,
      draftText: 'Tuesday works.',
      expireDays: 7,
      now: new Date(r.time.now),
    });
    if (!made.ok) throw new Error(made.reason);
    const { id: replyId } = made.reply;
    // Written after the guest’s own message, so it stands without an answer.
    r.mailbox[MAIL] = [{ ...HAND, at: new Date(r.time.now + 1_000).toISOString() }];
    r.time.now += 60_000;
    const slug = r.slugs.studio as Slug;
    // The address in plain is known from the mail that once came in from it.
    await r.store.run(
      `insert into inbound_threads (channel_id, thread_id, session_id, message_id, sender_address, preview, route, held,
          verified, seller, signals_json, notes_json, received_at, triaged_at)
         values ('channel.gmail', 't0', 's0', 'm0', ?, '', 'request_context_first', 0, 1, 0, '[]', '[]', ?, ?)`,
      [MAIL, new Date(START).toISOString(), new Date(START).toISOString()],
    );
    const replies = createRepliesService({
      clock: { now: () => r.time.now },
      async deliver(_slug, reply, text, how) {
        const message = {
          purpose: 'reply',
          channelId: reply.channelId,
          thread: reply.threadId,
          text,
          to: { contactIds: [reply.contactId] },
          replyId: reply.id,
          seen: how?.seen,
        } as Outgoing;
        await r.gate().send(message, async (permit) => {
          await handOver(permit, { thread: message.thread, text });
          r.left.push(message.channelId);
        });
      },
    });
    expect(await replies.approve(r.home, slug, replyId)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('from your own mailbox (channel.gmail)'),
    });
    const got = await operations.invoke(
      createOperationContext({ home: r.home, via, services: { replies } as unknown as OperationServices }),
      'replies.show',
      { slug, id: replyId },
    );
    // biome-ignore lint/suspicious/noExplicitAny: read as the surface gives it.
    const data = (got as any).data ?? got;
    expect(data.out).toMatchObject([
      { channel: 'channel.gmail', by_hand: true, text: 'Here is the offer we talked about.' },
    ]);
    expect(await replies.approve(r.home, slug, replyId, undefined, { seen: data.seen })).toMatchObject({ ok: true });
    expect(r.left).toEqual(['channel.slack']);
    // A process without the connection shows what the last search found, and says that it did not look.
    await r.store.run("update mail_looks set at = '2026-03-01T00:00:00.000Z'");
    await r.close();
    const shown = (serving: boolean) => readShown(r.store, made.reply, { serving, now: r.time.now });
    expect(await shown(false)).toMatchObject({
      unread: [expect.stringContaining('was not searched just now')],
      seen: expect.any(String),
    });
    expect((await shown(true)).unread).toEqual([expect.stringContaining('could not be read just now')]);
    expect((await shown(true)).seen).toBeUndefined();
  },
);

it('each of several recipients is searched, and one that is stopped stops it for all', async () => {
  const r = await rig();
  const to = { emails: [MAIL, 'sam@example.com', 'kim@example.com'] };
  r.mailbox['kim@example.com'] = [HAND];
  expect(await r.send({ to, channelId: 'channel.gmail' })).toMatch(/has no answer yet/);
  expect([...new Set(r.asked)].sort()).toEqual([...to.emails].sort());
  r.mailbox['kim@example.com'] = [];
  expect(await r.send({ to, channelId: 'channel.gmail' })).toBe('it left');
});

it('a mailbox that does not answer in time stops it on every channel and is named; who has no mail is not held up', async () => {
  const r = await rig();
  const stopped = vi.fn();
  r.box.search = (_address, signal) =>
    new Promise((_, reject) => {
      signal.addEventListener('abort', () => {
        stopped();
        reject(new Error('stopped'));
      });
    });
  for (const channelId of ['channel.slack', 'channel.gmail'])
    expect(await r.send({ channelId }, { mailWaitMs: 20 })).toMatch(
      /^Not sent: channel\.gmail could not be read just now, .*Nothing goes out to them until it can be/,
    );
  expect(stopped).toHaveBeenCalledTimes(2);
  expect(r.left).toEqual([]);
  expect(await r.send({ to: { phones: ['+15125550100'] } }, { mailWaitMs: 20 })).toBe('it left');
});

it('a search that answers after the time is not written down, and one that fails counts as not read', async () => {
  const r = await rig();
  let late: (found: MailFound) => void = () => {};
  r.box.search = () =>
    new Promise((resolve) => {
      late = resolve;
    });
  expect(await r.send({}, { mailWaitMs: 20 })).toMatch(/could not be read/);
  late({ mails: [HAND] });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(await r.count('mail_seen')).toBe(0);
  expect(await r.count('mail_looks')).toBe(0);
  r.box.search = async () => {
    throw new Error('503');
  };
  expect(await r.send()).toMatch(/^Not sent: channel\.gmail could not be read just now/);
  // A connection of the settings that is not running is the same.
  await r.close();
  expect(await r.send()).toMatch(/^Not sent: channel\.gmail could not be read just now/);
});

it('an answer in a running conversation and what the operator types never wait for a mailbox', async () => {
  const r = await rig();
  r.box.search = () => new Promise(() => {});
  await r.heard('m1');
  expect(await r.send({ purpose: 'answer', answers: { ref: 'm1' } })).toBe('it left');
  expect(await r.send({ purpose: 'operator' })).toBe('it left');
  expect(r.asked).toEqual([]);
});

it('an answer goes out while another message to the same person still waits for the mailbox', async () => {
  const r = await rig();
  await r.heard('m1');
  let answer: (found: MailFound) => void = () => {};
  const searching = new Promise<void>((begun) => {
    r.box.search = () =>
      new Promise((resolve) => {
        answer = resolve;
        begun();
      });
  });
  const other = r.send({ channelId: 'channel.gmail' });
  await searching;
  expect(await r.send({ purpose: 'answer', answers: { ref: 'm1' } })).toBe('it left');
  answer({ mails: [] });
  // It left meanwhile, so the other one is on top of it.
  expect(await other).toMatch(/has no answer yet/);
  expect(r.left).toEqual(['channel.slack']);
});

it('a setting sends by itself only when all mail was read', async () => {
  const r = await rig();
  r.mailbox[MAIL] = [answered, HAND];
  expect(await r.send({ automatic: true })).toBe('it left');
  r.time.now += 86_400_000;
  r.mailbox[MAIL] = [];
  // They answered on LinkedIn: that cannot be read.
  await r.heard('p1', { channelId: 'channel.linkedin-paste', threadId: 'P1' });
  r.time.now += 60_000;
  expect(await r.send({ automatic: true })).toMatch(
    /^Not sent by itself\. LinkedIn and pasted messages cannot be read: .* Read it and approve it yourself\.$/,
  );
  expect(await r.send()).toBe('it left');
});

it('after a call the page they asked for goes out by itself to the address they gave, once mail with it was read', async () => {
  const r = await rig();
  const [caller = ''] = addressIds(r.salt, { phone: '+15125550100' });
  await r.heard('c1', { contactId: caller, channelId: 'channel.phone', threadId: 'c1' });
  await recordTie(r.store, r.salt, caller, { email: MAIL }, new Date(START).toISOString());
  const page = { automatic: true, channelId: 'channel.gmail', to: { contactIds: [caller], emails: [MAIL] } };
  r.mailbox[MAIL] = [{ ...HAND, at: new Date(START + 60_000).toISOString() }];
  r.time.now += 120_000;
  expect(await r.send(page)).toMatch(/from your own mailbox/);
  r.mailbox[MAIL] = [];
  r.time.now += 120_000;
  expect(await r.send(page)).toBe('it left');
});

it('with no mailbox a setting waits for the operator, whose yes sends', async () => {
  const r = await rig([]);
  expect(await r.send({ automatic: true, channelId: 'channel.gmail' })).toMatch(
    /^Not sent by itself\. Other mail with this person was not read/,
  );
  expect(await r.send({ channelId: 'channel.gmail' })).toBe('it left');
});

it('an IMAP mailbox is read like Gmail: its hand-written mail stops, and refused, nothing leaves (s46-imap)', async () => {
  const r = await rig(['channel.gmail', 'channel.imap']);
  const server = await imapServer();
  const api = imapApi(config, server.connect);
  const close = serveMailbox(r.store, 'channel.imap', api.search as MailSearch);
  onTestFinished(async () => {
    await close().catch(() => {});
    api.close?.();
    await server.close();
  });
  const automatic = { automatic: true, channelId: 'channel.gmail' };
  server.folders.Sent = [
    {
      uid: 5,
      at: '01-Mar-2026 09:00:00 +0000',
      raw: `From: desk@example.org\r\nTo: ${MAIL}\r\nMessage-ID: <s5@example.org>\r\n\r\nHere is the offer.`,
    },
  ];
  expect(await r.send()).toMatch(
    /^Not sent: a mail from your own mailbox \(channel\.imap\) of Sunday 1 March has no answer yet\./,
  );
  expect((await r.store.all<{ words: string }>('select words from mail_seen')).map(({ words }) => words)).toEqual([
    'Here is the offer.',
  ]);
  server.folders.INBOX = [
    {
      uid: 2,
      at: '02-Mar-2026 09:00:00 +0000',
      raw: `From: ${MAIL}\r\nTo: desk@example.org\r\nMessage-ID: <h2@example.com>\r\n\r\nThank you!`,
    },
  ];
  r.time.now += 120_000;
  expect(await r.send({ ...automatic, to: { emails: [MAIL] } })).toBe('it left');
  // The second connection is refused from here on.
  api.close?.();
  server.most = 0;
  r.time.now += 120_000;
  const refused = imapApi(config, server.connect);
  onTestFinished(() => refused.close?.());
  await close();
  const again = serveMailbox(r.store, 'channel.imap', refused.search as MailSearch);
  onTestFinished(() => again().catch(() => {}));
  for (const channelId of ['channel.slack', 'channel.gmail'])
    expect(await r.send({ channelId, to: { emails: ['jo@example.com'] } })).toMatch(
      /^Not sent: channel\.imap could not be read just now.*allows no further connection just now.*Close another mail program/,
    );
  server.refusal = 'NO [AUTHENTICATIONFAILED] Invalid credentials';
  expect(await r.send({ to: { emails: ['jo@example.com'] } })).toMatch(
    /refused the sign-in\. Enter the app password again/,
  );
  server.most = 9;
  delete server.folders.Sent;
  expect(await r.send({ to: { emails: ['jo@example.com'] } })).toMatch(
    /channel\.imap has no folder "Sent"\. Set the exact name/,
  );
  expect(r.left).toEqual(['channel.gmail']);
});

it.each([
  ['folders', /Not every folder of channel\.gmail could be searched/],
  ['spelling', /with other dots or a tag/],
  [folderGap('Old mail, 2025'), /the folder "Old mail, 2025" could not be read/],
] as const)(
  'a search that says it left out %s is a gap: a setting waits, a yes that saw it sends',
  async (left, why) => {
    const r = await rig();
    r.box.search = async () => ({ mails: [], unclear: '2026-02-01T09:00:00.000Z', gaps: [left] });
    expect(await r.send({ automatic: true })).toMatch(/^Not sent by itself\./);
    const read = await readMail(
      [{ receptionistId: r.store.receptionistId, db: r.store }],
      r.salt,
      { home: r.store.install?.home ?? '', persons: [], emails: [MAIL] },
      { now: r.time.now },
    );
    expect(read.gaps.map(({ text }) => text)).toEqual([
      expect.stringMatching(/cannot tell apart/),
      expect.stringMatching(why),
    ]);
  },
);

it('an address nobody can name, or one too many, is said and never counts as read', async () => {
  const r = await rig();
  const many = Array.from({ length: MAIL_ADDRESSES + 1 }, (_, n) => `p${n}@example.com`);
  expect(await r.send({ automatic: true, to: { emails: many } })).toMatch(
    /^Not sent by itself\. This person has a mail address that was not searched/,
  );
  expect(new Set(r.asked).size).toBe(MAIL_ADDRESSES);
  // Known from a chat as an id alone.
  await recordTie(r.store, r.salt, r.id, { email: 'private@example.com' }, new Date(START).toISOString());
  expect(await r.send({ automatic: true })).toMatch(/has a mail address that was not searched/);
});

it('a mail of Cardea’s own is not listed again as one written by hand', async () => {
  const r = await rig();
  expect(await r.send({ channelId: 'channel.gmail' })).toBe('it left');
  r.mailbox[MAIL] = [{ ...HAND, at: new Date(r.time.now + 1_000).toISOString() }];
  r.time.now += 600_000;
  expect(await r.send()).toMatch(/our message \S+ on channel\.gmail of Monday 2 March has no answer yet/);
  const { receptionistId } = r.store;
  const people = new Set(addressIds(r.salt, { email: MAIL }));
  const none = { leftTo: async () => [] } as unknown as Parameters<typeof saidBetween>[1];
  const { open } = await saidBetween([{ receptionistId, db: r.store }], none, receptionistId, people, new Set());
  expect(open).toHaveLength(1);
});

it('the mailbox of another receptionist counts, and its words are not told', async () => {
  const r = await rig([]);
  await r.connect(r.other, ['channel.gmail']);
  r.serve(r.other);
  r.mailbox[MAIL] = [HAND];
  const why = await r.send();
  expect(why).toMatch(/a mail from the mailbox of another assistant \(channel\.gmail\) of Sunday 1 March/);
  expect(why).not.toMatch(/offer|sales/);
});

it('what was read goes after a day, and with the connection', async () => {
  const r = await rig();
  const read = async () => {
    r.mailbox[MAIL] = [HAND];
    await r.send();
    expect([await r.count('mail_seen'), await r.count('mail_looks')]).toEqual([1, 1]);
  };
  await read();
  await sweep(r.store, r.time.now + 23 * 3_600_000);
  expect(await r.count('mail_seen')).toBe(1);
  await sweep(r.store, r.time.now + 25 * 3_600_000);
  expect([await r.count('mail_seen'), await r.count('mail_looks')]).toEqual([0, 0]);
  await read();
  await r.close();
  expect([await r.count('mail_seen'), await r.count('mail_looks')]).toEqual([0, 0]);
});

it('an address with marks around it is searched without them, and one no search can take is a gap a yes accepts', async () => {
  const r = await rig();
  await r.heard('m1');
  r.time.now += 60_000;
  for (const typed of ['a&b@example.com', 'a/b@example.com', 'a=b@example.com', 'jörg@example.com'])
    expect(await r.send({ to: { emails: [typed] } })).toBe('it left');
  expect(r.asked.slice(0, 1)).toEqual(['a&b@example.com']);
  expect(await r.send({ automatic: true, to: { emails: ['"a b"@example.com'] } })).toMatch(/was not searched/);
  expect(await r.send({ to: { emails: ['"a b"@example.com'] } })).toBe('it left');
});

it('what the mailbox cannot tell apart is a gap as well', async () => {
  const r = await rig();
  r.box.search = async () => ({ mails: [answered], unclear: '2026-03-01T13:00:00.000Z' });
  expect(await r.send({ automatic: true })).toMatch(
    /^Not sent by itself\. In channel\.gmail there is mail with this person/,
  );
  expect(await r.send()).toBe('it left');
});

it.each([
  [['Riley.Placeholder+news', 'gmail.com'].join('@'), ['rileyplaceholder', 'googlemail.com'].join('@')],
  ['riley+news@example.com', 'riley@example.com'],
])('%s and %s are one person', async (to, known) => {
  const r = await rig();
  r.mailbox[known] = [HAND];
  expect(await r.send({ to: { emails: [to] } })).toMatch(/from your own mailbox/);
  r.mailbox[known] = [];
  const [contactId] = addressIds(r.salt, { email: known });
  r.time.now += 60_000;
  await recordLeft(r.store, r.salt, {
    contactId: contactId as string,
    channelId: 'channel.slack',
    ref: 'out-1',
    purpose: 'reply',
    at: new Date(r.time.now).toISOString(),
  });
  expect(await r.send({ to: { emails: [to] } })).toMatch(/our message out-1/);
});

it('what a setting sends is searched for right before each send, a yes for the moment it is given', async () => {
  const r = await rig();
  r.mailbox[MAIL] = [answered];
  expect(await r.send({ automatic: true })).toBe('it left');
  await r.heard('m2', { at: new Date(r.time.now + 500).toISOString() });
  // Seconds later, with mail of theirs or of the operator in between.
  r.mailbox[MAIL] = [{ ...HAND, id: 'g9', at: new Date(r.time.now + 800).toISOString() }];
  expect(await r.send({ automatic: true })).toMatch(/from your own mailbox/);
  expect(r.asked).toHaveLength(2);
});

it.each([
  { automatic: true, after: 5_000, asks: 2 },
  { automatic: false, after: 5_000, asks: 1 },
  { automatic: false, after: 40_000, asks: 2 },
])(
  'when the way to the service took $after ms, automatic $automatic, the mailbox is asked $asks times',
  async (one) => {
    const r = await rig();
    r.mailbox[MAIL] = [answered];
    const of = {
      purpose: 'reply',
      channelId: 'channel.slack',
      thread: 'D1',
      text: 'Tuesday works.',
      to: { emails: [MAIL] },
      seenAt: new Date(START).toISOString(),
      automatic: one.automatic,
    } as Outgoing;
    const sent = r.gate().send(of, async (permit) => {
      r.time.now += one.after;
      r.mailbox[MAIL] = [{ ...HAND, at: new Date(START + 1_000).toISOString() }];
      await handOver(permit, { thread: of.thread, text: of.text, recipients: [MAIL] });
      return 'gone';
    });
    if (one.asks === 1) expect(await sent).toBe('gone');
    else await expect(sent).rejects.toThrow(/from your own mailbox/);
    expect(r.asked).toHaveLength(one.asks);
  },
);

it('a search still running when the connection closes writes nothing', async () => {
  const r = await rig();
  let late: (found: MailFound) => void = () => {};
  const searching = new Promise<void>((begun) => {
    r.box.search = () =>
      new Promise((resolve) => {
        late = resolve;
        begun();
      });
  });
  const send = r.send();
  await searching;
  await r.close();
  late({ mails: [HAND] });
  expect(await send).toMatch(/could not be read/);
  expect([await r.count('mail_seen'), await r.count('mail_looks')]).toEqual([0, 0]);
});

it('a start clears what the run before found, also of a mailbox that is no longer connected', async () => {
  const r = await rig();
  r.mailbox[MAIL] = [HAND];
  await r.send();
  expect(await r.count('mail_seen')).toBe(1);
  await r.connect(r.store, []);
  const { outgoing } = r.registry;
  await recoverSends(
    r.home,
    outgoing,
    [r.slugs.studio as Slug],
    () => r.time.now,
    () => {},
  );
  expect([await r.count('mail_seen'), await r.count('mail_looks')]).toEqual([0, 0]);
});

it('a failed search is shared by all who only wait, and its pause grows to five minutes; a yes asks at once', async () => {
  const r = await rig();
  r.box.search = async () => {
    throw new Error('503');
  };
  const persons = await personsOf(r);
  const look = (patient: boolean) =>
    readMail(
      [{ receptionistId: r.store.receptionistId, db: r.store }],
      r.salt,
      { home: r.home, persons },
      { maxAgeMs: 60_000, now: r.time.now, patient },
    );
  const failed = { failed: ['channel.gmail'] };
  // An hour of looks every 15 seconds, by three waiting replies.
  for (let n = 0; n < 240; n++, r.time.now += 15_000)
    for (let reply = 0; reply < 3; reply++) expect(await look(true)).toMatchObject(failed);
  expect(r.asked.length).toBeGreaterThan(10);
  expect(r.asked.length).toBeLessThan(18);
  const before = r.asked.length;
  expect(await look(false)).toMatchObject(failed);
  expect(r.asked).toHaveLength(before + 1);
  r.box.search = async () => ({ mails: [] });
  await look(false);
  expect(await look(true)).toMatchObject({ failed: [] });
});

const personsOf = async (r: Awaited<ReturnType<typeof rig>>) => [
  await personOf([{ receptionistId: r.store.receptionistId, db: r.store }], r.salt, [r.id], [MAIL]),
];

/** A mail reply that waits, and what is shown with it. */
async function waiting(r: Awaited<ReturnType<typeof rig>>, to: string) {
  const [contactId = ''] = addressIds(r.salt, { email: to });
  const held = await holdReply(r.store, {
    sessionId: 's1',
    channelId: 'channel.gmail',
    threadId: 'g1',
    contactId,
    draftText: 'Tuesday works.',
    mailTo: to,
    expireDays: 7,
    now: new Date(r.time.now),
  });
  if (!held.ok) throw new Error(held.reason);
  const { reply } = held;
  const show = () => readShown(r.store, reply, { serving: true, now: r.time.now });
  const yes = (seen?: string, emails = [to]) =>
    r.send({
      channelId: 'channel.gmail',
      thread: 'g1',
      to: { emails },
      replyId: reply.id,
      ...(seen === undefined ? {} : { seen }),
    } as More);
  return { show, yes };
}

it('a yes counts for the gaps it was shown and for no other', async () => {
  const r = await rig();
  const w = await waiting(r, MAIL);
  const early = (await w.show()).seen;
  let unclear = '2026-03-01T13:00:00.000Z';
  r.box.search = async () => ({ mails: [], unclear });
  r.time.now += 61_000;
  expect(await w.yes(early)).toMatch(/^Not sent: in channel\.gmail there is mail .* then approve this again/);
  expect(await w.yes()).toMatch(/^Not sent: in channel\.gmail/);
  const { seen } = await w.show();
  unclear = '2026-03-02T13:00:00.000Z';
  expect(await w.yes(seen)).toMatch(/^Not sent: in channel\.gmail/);
  expect(await w.yes((await w.show()).seen)).toBe('it left');
});

it('what is shown, the mark and the check mean the same person, whichever spelling the mail goes to', async () => {
  const r = await rig();
  const [bare = ''] = addressIds(r.salt, { email: 'alex@shop.example' });
  await recordLeft(r.store, r.salt, {
    contactId: bare,
    channelId: 'channel.slack',
    ref: 'out-1',
    purpose: 'reply',
    at: new Date(r.time.now).toISOString(),
  });
  const w = await waiting(r, 'alex+news@shop.example');
  expect(await w.yes()).toMatch(/our message out-1/);
  const { out, seen } = await w.show();
  expect(out.map((one) => one.ref)).toEqual(['out-1']);
  expect(await w.yes(seen)).toBe('it left');
});

it('an address the operator put into the draft is what the next yes is shown for', async () => {
  const r = await rig();
  r.mailbox['quinn@example.com'] = [HAND];
  const w = await waiting(r, MAIL);
  expect(await w.yes((await w.show()).seen, ['quinn@example.com'])).toMatch(/from your own mailbox/);
  r.time.now += 61_000;
  const { out, seen } = await w.show();
  expect(out).toHaveLength(1);
  expect(await w.yes(seen, ['quinn@example.com'])).toBe('it left');
});
