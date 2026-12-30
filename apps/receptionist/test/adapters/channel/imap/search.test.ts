// s46-imap (PANT-4342, D180): the mail with one person is read on a connection of its own, beside the long wait for new
// mail, from the folders the operator named, and nothing on the server changes by it. The client library is the real one.
import { expect, it, onTestFinished, vi } from 'vitest';
import { imapApi } from '../../../../src/adapters/channel/imap/api.js';
import { HEADERS_READ, KEEP_MS } from '../../../../src/adapters/channel/imap/search.js';
import { config } from '../../../support/fake-imap.js';
import { imapServer } from '../../../support/imap-server.js';

const MAIL = 'riley@example.com';
const never = new AbortController().signal;
const mail = (uid: number, day: string, headers: string[], text = 'Hello', flags = '') => ({
  uid,
  at: `${day}-Mar-2026 09:00:00 +0000`,
  flags,
  raw: [...headers, 'Content-Type: text/plain', '', text].join('\r\n'),
});
const sent = (uid: number, day: string, to = MAIL, text?: string) =>
  mail(uid, day, ['From: desk@example.org', `To: ${to}`, `Message-ID: <s${uid}@example.org>`], text);
const heard = (uid: number, day: string, from = MAIL, more: string[] = [], flags?: string) =>
  mail(uid, day, [`From: ${from}`, 'To: desk@example.org', `Message-ID: <h${uid}@example.com>`, ...more], 'Hi', flags);

async function rig() {
  const server = await imapServer();
  const api = imapApi(config, server.connect);
  onTestFinished(async () => {
    api.close?.();
    await server.close();
  });
  const search = (names = [MAIL], signal = never) => {
    if (!api.search) throw new Error('no search');
    return api.search(names, signal);
  };
  return { server, api, search };
}

it('reads by address beside the long wait for new mail, and changes nothing on the server', async () => {
  const { server, api, search } = await rig();
  server.folders.INBOX = [heard(3, '02')];
  server.folders.Sent = [sent(5, '01', `Riley <${MAIL}>`, 'Here is the offer.\r\n\r\n> an older line')];
  await api.profile();
  const stop = new AbortController();
  let over = false;
  const waiting = api.wait?.(stop.signal).then(() => {
    over = true;
  });
  await vi.waitFor(() => expect(server.commands.at(-1)).toBe('1 IDLE'));
  const { mails, unclear } = await search();
  expect(unclear).toBeUndefined();
  expect(mails).toMatchObject([
    { id: '7_3', left: false, at: '2026-03-02T09:00:00.000Z', words: 'Hi' },
    { left: true, at: '2026-03-01T09:00:00.000Z', words: 'Here is the offer.' },
  ]);
  expect(over).toBe(false);
  await search();
  expect(server.connections).toBe(2);
  const second = server.commands.filter((one) => one.startsWith('2 '));
  expect(second.filter((one) => /SELECT|STORE|APPEND|EXPUNGE|COPY|MOVE|Drafts/i.test(one))).toEqual([]);
  expect(second.filter((one) => /BODY(?!\.PEEK)/.test(one))).toEqual([]);
  expect(second.filter((one) => one.includes('EXAMINE'))).toHaveLength(4);
  stop.abort();
  await waiting?.catch(() => {});
});

it('finds copies, blind copies and other spellings, and names junk and automatic replies rightly', async () => {
  const { server, search } = await rig();
  server.folders.Sent = [
    mail(1, '01', ['From: desk@example.org', 'To: a@example.org', `Cc: ${MAIL}`]),
    mail(2, '02', ['From: desk@example.org', 'To: a@example.org', `Bcc: ${MAIL}`]),
    sent(3, '03', 'joriley@example.com'),
    sent(4, '04', 'riley+news@example.com'),
  ];
  server.folders.INBOX = [
    heard(1, '05', MAIL, ['Auto-Submitted: auto-replied']),
    heard(2, '06', MAIL, [], '$Junk'),
    heard(3, '07', `"Riley, Guest" <${MAIL}>`),
  ];
  const { mails } = await search(['riley+news@example.com', MAIL]);
  expect(mails.map(({ at, left }) => `${at.slice(8, 10)} ${left}`)).toEqual([
    '07 false',
    '04 true',
    '02 true',
    '01 true',
  ]);
});

it('knows a mail in the sent folder by the same id when it looks whether a draft was sent', async () => {
  const { server, api, search } = await rig();
  const reply = sent(5, '01');
  server.folders.Sent = [
    { ...reply, raw: `In-Reply-To: <h1@example.com>\r\n${reply.raw}` },
    sent(6, '02', 'a@example.org'),
  ];
  const { mails } = await search();
  await api.profile();
  expect(await api.thread('any', '<h1@example.com>')).toMatchObject([
    { id: mails[0]?.id, internalDate: String(Date.parse('2026-03-01T09:00:00Z')) },
  ]);
  // The server gave the mails of the folder new numbers.
  server.folders.Sent = server.folders.Sent.map((one) => ({ ...one, uid: one.uid + 10 }));
  expect((await search()).mails).toMatchObject([{ id: mails[0]?.id }]);
});

it('reads a bounded number and says when the newest cannot be told', async () => {
  const { server, search } = await rig();
  const many = HEADERS_READ + 20;
  const uids = Array.from({ length: many }, (_, i) => i + 1);
  server.folders.Sent = uids.map((n) => sent(n, '01'));
  const found = await search();
  expect(found.mails).toHaveLength(8);
  expect(found.unclear).toBeUndefined();
  const asked = server.commands.filter((one) => one.includes('UID FETCH'));
  expect(asked).toHaveLength(2);
  expect(asked[0]?.split(' ')[3]?.split(',').map(Number)).toEqual(uids.slice(-HEADERS_READ).reverse());
  server.folders.Sent = uids.map((n) => sent(n, '01', n === 1 ? MAIL : `jo${MAIL}`));
  expect(await search()).toEqual({ mails: [], unclear: 'many' });
  server.folders.Sent = [];
  server.folders.INBOX = [heard(1, '03', `${MAIL}, <broken`), heard(2, '02')];
  expect((await search()).unclear).toBe('2026-03-03T09:00:00.000Z');
  expect(await search(['jürgen@example.com'])).toEqual({ mails: [], unclear: 'address' });
});

it('a refused second connection or a folder that is not there fails the search, and the first goes on', async () => {
  const { server, api, search } = await rig();
  await api.profile();
  server.most = 1;
  await expect(search()).rejects.toThrow();
  await api.profile();
  server.most = 2;
  await expect(search()).resolves.toEqual({ mails: [] });
  delete server.folders.Sent;
  await expect(search()).rejects.toThrow();
  await vi.waitFor(() => expect(server.open).toBe(1));
});

it('a search nobody waits for any more is given up, and the next one works', async () => {
  const { server, search } = await rig();
  server.folders.Sent = [sent(5, '01')];
  server.silent = true;
  const stop = new AbortController();
  const slow = search([MAIL], stop.signal);
  const queued = search([MAIL], stop.signal);
  await vi.waitFor(() => expect(server.commands.at(-1)).toMatch(/UID SEARCH/));
  const both = Promise.allSettled([slow, queued]);
  stop.abort();
  expect((await both).map(({ status }) => status)).toEqual(['rejected', 'rejected']);
  server.silent = false;
  expect((await search()).mails).toHaveLength(1);
  expect(server.connections).toBe(2);
});

it('closes the second connection when it is not used for a while, and for good with the mailbox', async () => {
  const { server, api, search } = await rig();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => void vi.useRealTimers());
  await search();
  expect(server.open).toBe(1);
  vi.advanceTimersByTime(KEEP_MS);
  vi.useRealTimers();
  await vi.waitFor(() => expect(server.open).toBe(0));
  await search();
  api.close?.();
  await vi.waitFor(() => expect(server.open).toBe(0));
  await expect(search()).rejects.toThrow('given up');
});
