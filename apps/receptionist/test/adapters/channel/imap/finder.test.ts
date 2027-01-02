// PANT-5010: searching an IMAP mailbox, old mail included, and opening one thread, on a connection of its own; every
// folder is opened for reading only, and nothing on the server changes. The client library is the real one.
import { expect, it, onTestFinished } from 'vitest';
import { mailFinder } from '../../../../src/adapters/channel/imap/finder.js';
import { MailTokenError } from '../../../../src/contracts/mail-finder.js';
import { config } from '../../../support/fake-imap.js';
import { imapServer } from '../../../support/imap-server.js';

const never = new AbortController().signal;
const mail = (uid: number, at: string, headers: string[], text: string) => ({
  uid,
  at,
  raw: [...headers, 'Content-Type: text/plain', '', text].join('\r\n'),
});

async function rig() {
  const server = await imapServer();
  const finder = mailFinder(config, server.connect);
  onTestFinished(async () => {
    finder.close();
    await server.close();
  });
  server.folders.INBOX = [
    mail(
      4,
      '03-May-2019 09:00:00 +0000',
      ['From: Guest <guest@example.com>', 'To: desk@example.org', 'Subject: Invoice', 'Message-ID: <a@example.com>'],
      'The invoice for May.',
    ),
    mail(
      9,
      '07-May-2019 09:00:00 +0000',
      [
        'From: Guest <guest@example.com>',
        'To: desk@example.org',
        'Subject: Re: Invoice',
        'Message-ID: <c@example.com>',
        'In-Reply-To: <b@example.org>',
        'References: <a@example.com> <b@example.org>',
      ],
      'Thanks, paid.',
    ),
    mail(
      12,
      '08-May-2019 09:00:00 +0000',
      ['From: Other <other@example.net>', 'To: desk@example.org', 'Subject: Lunch', 'Message-ID: <d@example.net>'],
      'Lunch?',
    ),
  ];
  server.folders.Sent = [
    mail(
      2,
      '05-May-2019 09:00:00 +0000',
      [
        'From: desk@example.org',
        'To: Guest <guest@example.com>',
        'Subject: Re: Invoice',
        'Message-ID: <b@example.org>',
        'In-Reply-To: <a@example.com>',
        'References: <a@example.com>',
      ],
      'Received, thank you.',
    ),
  ];
  return { server, finder };
}

it('lists the mails of a sender newest first, a page at a time, and opens the thread from every folder', async () => {
  const { server, finder } = await rig();
  const first = await finder.find({ from: 'guest@example.com', limit: 1 }, never);
  expect(first.mails.map(({ date, from, subject, preview }) => ({ date, from, subject, preview }))).toEqual([
    {
      date: '2019-05-07T09:00:00.000Z',
      from: 'Guest <guest@example.com>',
      subject: 'Re: Invoice',
      preview: 'Thanks, paid.',
    },
  ]);
  expect(first.next).toBe('1');
  const second = await finder.find({ from: 'guest@example.com', limit: 1, page: first.next ?? '' }, never);
  expect(second.mails.map(({ subject, preview }) => [subject, preview])).toEqual([['Invoice', 'The invoice for May.']]);
  expect(second.next).toBeNull();

  const thread = await finder.open(first.mails[0]?.thread ?? '', never);
  expect(thread.map(({ date, to, text }) => ({ date, to, text: text.trim() }))).toEqual([
    { date: '2019-05-03T09:00:00.000Z', to: 'desk@example.org', text: 'The invoice for May.' },
    { date: '2019-05-05T09:00:00.000Z', to: 'Guest <guest@example.com>', text: 'Received, thank you.' },
    { date: '2019-05-07T09:00:00.000Z', to: 'desk@example.org', text: 'Thanks, paid.' },
  ]);

  // Read only: every folder examined, nothing selected, stored, moved or marked as read; one connection of its own.
  const sent = server.commands.map((one) => one.replace(/^\d+ /, ''));
  expect(
    sent.filter((one) => /^(?:SELECT|STORE|APPEND|EXPUNGE|COPY|MOVE|UID STORE|UID MOVE|UID COPY)/.test(one)),
  ).toEqual([]);
  expect(sent.filter((one) => /BODY\[(?!\])/.test(one) && !/BODY\.PEEK/.test(one))).toEqual([]);
  expect(sent.some((one) => one.startsWith('EXAMINE'))).toBe(true);
  expect(server.connections).toBe(1);
});

it('takes only page numbers and thread tokens it could have given', async () => {
  const { server, finder } = await rig();
  await expect(finder.find({ limit: 5, page: 'abc' }, never)).rejects.toBeInstanceOf(MailTokenError);
  await expect(finder.open('not-a-token', never)).rejects.toBeInstanceOf(MailTokenError);
  const elsewhere = Buffer.from(JSON.stringify(['Drafts', '7', 1])).toString('base64url');
  await expect(finder.open(elsewhere, never)).rejects.toBeInstanceOf(MailTokenError);
  expect(server.commands.filter((one) => one.includes('Drafts'))).toEqual([]);
});
