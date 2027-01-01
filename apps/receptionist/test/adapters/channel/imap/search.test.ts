// s46-imap (PANT-4342, D180): the mail with one person is read on a connection of its own, beside the long wait for new
// mail, from the folders the operator named, and nothing on the server changes by it. The client library is the real one.
import { expect, it, onTestFinished, vi } from 'vitest';
import { firstMessageId } from '../../../../src/adapters/channel/gmail/mail.js';
import { imapApi } from '../../../../src/adapters/channel/imap/api.js';
import {
  DATES_READ,
  FOLDER_MS,
  FOLDERS,
  GOOGLE_READ,
  HEADERS_READ,
  KEEP_MS,
} from '../../../../src/adapters/channel/imap/search.js';
import { folderGap, gapFolder } from '../../../../src/outgoing/found-mail.js';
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

async function rig(settings: { label?: string } = {}) {
  const server = await imapServer();
  const api = imapApi({ ...config, ...settings }, server.connect);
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
  expect(second.filter((one) => one.includes('LIST'))).not.toHaveLength(0);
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

it('of many mails the newest by day are read, also when old ones were filed later, and what was cut off is said', async () => {
  const { server, search } = await rig();
  const uids = Array.from({ length: HEADERS_READ + 20 }, (_, i) => i + 1);
  // The newest of all has the lowest number: the others were moved in after it.
  server.folders.Sent = uids.map((n) => sent(n, n === 1 ? '05' : '01'));
  const found = await search();
  expect(found.mails).toHaveLength(8);
  expect(found.mails[0]?.at).toBe('2026-03-05T09:00:00.000Z');
  expect(found.unclear).toBeUndefined();
  const headers = server.commands.filter((one) => one.includes('HEADER.FIELDS'));
  expect(headers.map((one) => one.split(' ')[3]?.split(',').length)).toEqual([HEADERS_READ]);
  server.folders.Sent = uids.map((n) => sent(n, n === 1 ? '01' : '02', n === 1 ? MAIL : `jo${MAIL}`));
  expect(await search()).toEqual({ mails: [], unclear: 'many' });
  server.folders.Sent = Array.from({ length: DATES_READ + 1 }, (_, i) => sent(i + 1, '01'));
  expect((await search()).unclear).toBe('many');
  server.folders.Sent = [];
  server.folders.INBOX = [heard(1, '03', `${MAIL}, <broken`), heard(2, '02')];
  expect((await search()).unclear).toBe('2026-03-03T09:00:00.000Z');
  expect(await search(['jürgen@example.com'])).toEqual({ mails: [], unclear: 'address' });
});

const received = 'Received: from mx.example.com by mx.example.org';
it('finds mail that was filed in any folder, but for junk, trash and drafts', async () => {
  const { server, search } = await rig({ label: 'Desk' });
  server.folders.Desk = [heard(4, '02')];
  server.folders.INBOX = [heard(9, '03')];
  server.folders['Clients/Riley'] = [
    { ...sent(1, '04'), raw: sent(1, '04').raw.replace('desk@example.org', 'another@example.org') },
    // Somebody else wrote to them, with a copy here.
    mail(2, '05', [received, 'From: jo@example.net', `To: ${MAIL}`, 'Message-ID: <x@example.net>']),
    // The same mail as in the sent folder.
    sent(5, '01'),
  ];
  server.folders.Sent = [sent(5, '01')];
  for (const [folder, flag] of [
    ['Bin', '\\Trash'],
    ['Spam', '\\Junk'],
    ['Old', '\\Noselect'],
  ] as const) {
    server.folders[folder] = [heard(1, '09')];
    server.flags[folder] = flag;
  }
  const { mails, gaps } = await search();
  expect(gaps).toBeUndefined();
  expect(mails.map(({ at, left }) => `${at.slice(8, 10)} ${left}`)).toEqual([
    '04 true',
    '03 false',
    '02 false',
    '01 true',
  ]);
  // The one Cardea works from keeps the name it has on the record.
  expect(mails[2]?.id).toBe('7_4');
  expect(server.commands.filter((one) => /EXAMINE "?(?:Bin|Spam|Old|Drafts)/.test(one))).toEqual([]);
});

it('where one folder holds all mail, that one is searched and not each of the others', async () => {
  const { server, search } = await rig();
  server.folders.Everything = [heard(80, '02'), { ...sent(81, '03'), uid: 81 }];
  server.flags.Everything = '\\All';
  server.folders.Filed = [heard(1, '09')];
  server.folders.INBOX = [{ ...heard(80, '02'), uid: 3 }];
  const { mails } = await search();
  expect(mails.map(({ id, left }) => [id, left])).toEqual([
    [expect.any(String), true],
    ['7_3', false],
  ]);
  expect(server.commands.filter((one) => one.includes('EXAMINE'))).toHaveLength(3);
});

it('folders it does not get to are said: too many, one that cannot be opened, no time left', async () => {
  const { server, search } = await rig();
  server.folders.Closed = [];
  server.on = (command) => {
    if (command === 'LIST "" "*"') return;
    if (/EXAMINE "?Closed/.test(command)) delete server.folders.Closed;
  };
  expect((await search()).gaps).toEqual([folderGap('Closed')]);
  server.on = undefined;
  expect((await search()).gaps).toBeUndefined();
  for (let n = 0; n < FOLDERS; n++) server.folders[`Client ${n}`] = [];
  server.commands.length = 0;
  expect((await search()).gaps).toEqual(['folders']);
  expect(new Set(looked(server)).size).toBe(FOLDERS);
  // The time the search before it took counts.
  const now = vi.spyOn(Date, 'now');
  onTestFinished(() => now.mockRestore());
  server.commands.length = 0;
  const [one, two] = [search(), search()];
  now.mockReturnValue(Date.now() + 7_000);
  expect((await one).gaps).toEqual(['folders']);
  expect((await two).gaps).toEqual(['folders']);
  expect(server.commands.filter((command) => command.includes('EXAMINE'))).toHaveLength(4);
});

const looked = (server: { commands: string[] }) =>
  server.commands.flatMap((one) => /EXAMINE "?([^"]+)"?$/.exec(one)?.[1] ?? []);

it('only folders of this mailbox are searched: never those of a colleague or shared ones', async () => {
  const { server, search } = await rig();
  server.namespace =
    '(("" "/")("#own/" "/")("#closed/" "/")) (("~" "/")("Other Users/" "/")) (("Shared Folders/" "/"))';
  server.apart = { '#own/': 'listed', '#closed/': 'refused' };
  const theirs = ['~jo/Mail', 'Other Users/jo', 'Other Users/jo/Sent', 'Shared Folders/Team', 'Shared Folders'];
  for (const folder of theirs) server.folders[folder] = [heard(1, '09'), sent(2, '10')];
  server.folders['Shared notes'] = [heard(1, '02')];
  server.folders['#own/Old'] = [heard(1, '03')];
  const { mails, gaps } = await search();
  expect(looked(server).sort()).toEqual(['#own/Old', 'INBOX', 'Sent', 'Shared notes']);
  expect(mails.map(({ at }) => at.slice(8, 10))).toEqual(['03', '02']);
  expect(gaps).toEqual([folderGap('#closed/')]);
});

it('where everything of the mailbox lies below the inbox, a folder outside is not taken for ours', async () => {
  const { server, search } = await rig();
  server.namespace = '(("INBOX/" "/")) NIL (("" "/"))';
  server.folders['INBOX/Clients'] = [heard(1, '02')];
  server.folders['INBOX/Sent'] = [sent(5, '01')];
  delete server.folders.Sent;
  server.folders.Team = [heard(1, '09')];
  expect((await search()).mails).toHaveLength(2);
  expect(looked(server)).toEqual(['INBOX/Sent', 'INBOX', 'INBOX/Clients']);
  // A second part of the mailbox that cannot be reached there is said.
  const again = await rig();
  again.server.namespace = '(("INBOX/" "/")("#own/" "/")) NIL NIL';
  again.server.folders['INBOX/Sent'] = [];
  expect(await again.search()).toEqual({ mails: [], gaps: [folderGap('#own/')] });
});

it('every junk, trash and drafts folder is left out, by role or usual name, with what lies in it', async () => {
  const { server, search } = await rig();
  server.flags.Bulk = '\\Junk';
  const out = ['Junk', 'Spam', 'Trash', 'Deleted Items', 'Bulk', 'Papierkorb', 'INBOX/Spam'];
  for (const folder of [...out, ...out.map((one) => `${one}/2025`), 'Drafts/old'])
    server.folders[folder] = [heard(1, '09')];
  server.folders['Clients/Riley'] = [heard(1, '02')];
  expect((await search()).mails.map(({ at }) => at.slice(8, 10))).toEqual(['02']);
  expect(looked(server).sort()).toEqual(['Clients/Riley', 'INBOX', 'Sent']);
});

it('one slow folder is named and holds nothing else up; the next search works', async () => {
  const { server, search } = await rig();
  server.folders.Sent = [sent(5, '01')];
  server.folders.Archive = [heard(1, '02')];
  server.folders['Slow one'] = [];
  server.folders.Zulu = [];
  server.flags.Archive = '\\Archive';
  server.stuck = ['Slow one'];
  const began = performance.now();
  const { mails, gaps } = await search();
  expect(performance.now() - began).toBeLessThan(FOLDER_MS + 1_500);
  expect(mails.map(({ left }) => left)).toEqual([false, true]);
  expect(gaps).toEqual([folderGap('Slow one'), 'folders']);
  expect(gapFolder(gaps?.[0] ?? '')).toBe('Slow one');
  expect(gaps?.[0]).not.toContain(' ');
  server.stuck = [];
  expect((await search()).gaps).toBeUndefined();
  // The two that have to be read are waited for, as long as the caller waits.
  server.stuck = ['Sent'];
  const stop = new AbortController();
  const work = search([MAIL], stop.signal);
  setTimeout(() => stop.abort(), 100);
  await expect(work).rejects.toThrow();
});

it('a newer mail of theirs under an id already used counts, a copy of the same one does not', async () => {
  const { server, search } = await rig();
  const on = (day: string) => [`Date: ${day} Mar 2026 09:00:00 +0000`];
  server.folders.INBOX = [heard(1, '02', MAIL, on('2'))];
  server.folders.Filed = [
    { ...heard(1, '05', MAIL, on('5')), uid: 7 },
    { ...heard(1, '02', MAIL, on('2')), uid: 8 },
  ];
  const { mails } = await search();
  expect(mails.map(({ at }) => at.slice(8, 10))).toEqual(['05', '02']);
  expect(mails[1]?.id).toBe('7_1');
});

it('when the other folders took long, what was sent meanwhile is still found', async () => {
  const { server, search } = await rig();
  server.folders.Filed = [];
  const start = Date.now();
  const now = vi.spyOn(Date, 'now').mockImplementation(() => start);
  onTestFinished(() => now.mockRestore());
  server.on = (command) => {
    if (!/EXAMINE "?Filed/.test(command)) return;
    server.folders.Sent = [sent(5, '06')];
    now.mockImplementation(() => start + 2_500);
  };
  expect((await search()).mails).toMatchObject([{ left: true, at: '2026-03-06T09:00:00.000Z' }]);
  expect(looked(server)).toEqual(['Sent', 'INBOX', 'Filed', 'Sent', 'INBOX']);
});

it('half an answer of the server is unclear, never nothing', async () => {
  const { server, search } = await rig();
  server.folders.INBOX = [heard(1, '02'), heard(2, '03')];
  server.missing = [2];
  expect(await search()).toMatchObject({ mails: [{ id: '7_1' }], unclear: 'part' });
  server.missing = [];
  server.bare = [2];
  expect(await search()).toMatchObject({ mails: [{ id: '7_1' }], unclear: 'part' });
});

it('of a mail sent twice under one id the newer counts', async () => {
  const { server, search } = await rig();
  const first = sent(5, '01');
  server.folders.Sent = [{ ...first, uid: 9, at: '04-Mar-2026 09:00:00 +0000' }, first];
  expect((await search()).mails.map(({ at }) => at)).toEqual(['2026-03-04T09:00:00.000Z']);
  server.folders.Sent.reverse();
  expect((await search()).mails.map(({ at }) => at)).toEqual(['2026-03-04T09:00:00.000Z']);
});

it('a mail at Google is found with other dots and a tag, and where that would be too many, it is said', async () => {
  const { server, search } = await rig();
  const google = (local: string) => [local, 'gmail.com'].join('@');
  server.folders.Sent = [sent(1, '01', google('ri.ley.placeholder+news')), sent(2, '02', google('jo.placeholder'))];
  const names = [google('rileyplaceholder')];
  const found = await search(names);
  expect(found.mails.map(({ at }) => at)).toEqual(['2026-03-01T09:00:00.000Z']);
  expect(found.gaps).toBeUndefined();
  server.folders.Sent.push(
    ...Array.from({ length: GOOGLE_READ }, (_, i) => sent(i + 3, '03', google('jo.placeholder'))),
  );
  expect((await search(names)).gaps).toEqual(['spelling']);
  expect((await search()).gaps).toBeUndefined();
});

it('a mail whose own date is far from its arrival is unclear, and is no answer', async () => {
  const { server, search } = await rig();
  server.folders.INBOX = [heard(1, '03', MAIL, ['Date: Mon, 5 Jan 2026 09:00:00 +0000'])];
  expect(await search()).toEqual({ mails: [], unclear: '2026-03-03T09:00:00.000Z' });
  server.folders.INBOX = [heard(1, '03', MAIL, ['Date: Tue, 3 Mar 2026 03:00:00 -0500 (EST)'])];
  expect(await search()).toMatchObject({ mails: [{ left: false }] });
  server.folders.Sent = [
    mail(1, '04', ['From: desk@example.org', `To: ${MAIL}`, 'Date: Mon, 5 Jan 2026 09:00:00 +0000']),
  ];
  expect(await search()).toMatchObject({
    mails: [{ left: true }, { left: false }],
    unclear: '2026-03-04T09:00:00.000Z',
  });
});

it('says what was wrong: the sign-in, too many connections, a folder that is not there', async () => {
  const { server, search } = await rig();
  server.most = 0;
  await expect(search()).rejects.toMatchObject({ trouble: 'connections' });
  server.refusal = 'NO [AUTHENTICATIONFAILED] Invalid credentials';
  await expect(search()).rejects.toMatchObject({ trouble: 'sign_in' });
  server.most = 9;
  delete server.folders.Sent;
  await expect(search()).rejects.toMatchObject({ trouble: 'folder', folder: 'Sent' });
});

it.each([
  ['<', '@'],
  ['<a@', ''],
  ['<', 'a'],
  ['<<', '<a'],
])('a header of %s and very many %s is read at once', (start, more) => {
  const began = performance.now();
  for (let n = 0; n < 5; n++) firstMessageId(start + more.repeat(64 * 1024));
  expect(performance.now() - began).toBeLessThan(250);
  expect(firstMessageId('(a) <@x> <a@b@c.example> <d@e>')).toBe('<a@b@c.example>');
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
