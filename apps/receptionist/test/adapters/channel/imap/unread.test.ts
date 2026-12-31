// A mail in an IMAP mailbox that is too large, has no text or came with others is never passed over: it is read as far as
// its text goes, or told and nothing is written on top of it (PANT-4633).
import { expect, it } from 'vitest';
import type { MailboxContext } from '../../../../src/adapters/channel/gmail/channel.js';
import type { InboundEvent } from '../../../../src/contracts/index.js';
import { fakeImap } from '../../../support/fake-imap.js';
import { mailboxStub } from '../../../support/mailbox.js';

const HUGE = 'x'.repeat(2 * 1024 * 1024 + 1);
const REPLY = 'References: <m1@example.org>\r\nIn-Reply-To: <m1@example.org>\r\n';

/** Answers every mail that is handed over for one, as the runner does. */
function box(overrides: Partial<MailboxContext> = {}) {
  const told: string[] = [];
  const errors: string[] = [];
  const heard: (string | undefined)[][] = [];
  const threads: string[] = [];
  const fake = fakeImap({
    ...overrides,
    tell: async (text) => void told.push(text),
    onError: (error) => void errors.push(error.message),
  });
  const sink = async (e: InboundEvent) => {
    if (e.type !== 'message') throw new Error('Unexpected event');
    const why = fake.channel.observing(e.messageRef);
    heard.push([e.text, why]);
    threads.push(e.thread.id);
    if (why === undefined)
      await fake.channel.hold({
        sessionId: 's',
        thread: e.thread,
        inReplyTo: e.messageRef,
        contactId: 'c',
        text: 'My answer',
      });
  };
  return { ...fake, told, errors, heard, threads, look: () => fake.channel.poll(sink) };
}
const large = (first: string) =>
  'From: guest@example.org\r\nMessage-ID: <m1@example.org>\r\nSubject: Question\r\n' +
  `Content-Type: multipart/mixed; boundary=part\r\n\r\n--part\r\n${first}\r\n--part\r\n` +
  `Content-Type: application/pdf\r\nContent-Disposition: attachment; filename=a.pdf\r\n\r\n${HUGE}\r\n--part\r\n` +
  'Content-Type: text/html\r\n\r\n<p>and call me</p>\r\n--part--';

it('reads the texts of a mail whose attachments make it too large', async () => {
  const r = box();
  r.postRaw(
    large('Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\nSSB3aXRoZHJhdyDigqw='),
  );
  await r.look();
  expect(r.heard).toEqual([['I withdraw \u20ac\nand call me', undefined]]);
  expect(r.appended).toHaveLength(1);
  expect(r.told).toEqual([]);
});

it.each([
  ['too large', HUGE, '', 'size_cap'],
  ['without any text', '', '', 'no_text'],
  ['only a picture', '<img src="https://example.org/a.png">', 'html', 'no_text'],
])('writes nothing on top of a mail that is %s, and says so once', async (_, text, type, reason) => {
  const r = box();
  if (type === 'html')
    r.postRaw(`From: guest@example.org\r\nMessage-ID: <m1@example.org>\r\nContent-Type: text/html\r\n\r\n${text}`);
  else r.post(text);
  await r.look();
  expect(r.heard).toEqual([]);
  expect(r.told).toEqual([expect.stringContaining('cannot read')]);
  expect(r.errors).toEqual([`A mail could not be read and was left out (${reason})`]);
  r.post('one more thing', REPLY);
  await r.look();
  await r.look();
  expect(r.heard).toEqual([['one more thing', 'unread_mail']]);
  expect(r.appended).toEqual([]);
  expect(r.told).toHaveLength(2);
  expect(r.told[1]).toContain('could not read');
});

it.each([
  ['a picture', '<img src="https://example.org/a.png">', ''],
  ['longer than is read', `<p>I withdraw</p>${'<br>'.repeat(300_000)}`, HUGE],
])('does not take a footer for the mail when its body is %s', async (_, body, file) => {
  const r = box();
  r.postRaw(
    'From: guest@example.org\r\nMessage-ID: <m1@example.org>\r\nContent-Type: multipart/mixed; boundary=part\r\n\r\n' +
      `--part\r\nContent-Type: text/html\r\n\r\n${body}\r\n` +
      `--part\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=a.pdf\r\n\r\n${file}\r\n` +
      '--part\r\nContent-Type: text/plain\r\n\r\nSent through the list\r\n--part--',
  );
  await r.look();
  expect(r.heard).toEqual([]);
  expect(r.told).toEqual([expect.stringContaining('cannot read')]);
});

it('reads a mail that is only HTML as its words', async () => {
  const r = box();
  r.postRaw(
    'From: guest@example.org\r\nMessage-ID: <m1@example.org>\r\nContent-Type: text/html\r\n\r\n<p>I <b>withdraw</b></p>',
  );
  await r.look();
  expect(r.heard).toEqual([['I withdraw', undefined]]);
});

it('tells of a mail that has no id to answer to', async () => {
  const r = box();
  r.postRaw('From: guest@example.org\r\nSubject: Question\r\n\r\nHello');
  await r.look();
  expect(r.heard).toEqual([]);
  expect(r.told).toHaveLength(1);
});

it('hears several new mails of one thread oldest first and answers once', async () => {
  const r = box();
  r.post('First');
  r.post('Second', REPLY);
  r.post('Third', REPLY);
  await r.look();
  expect(r.heard).toEqual([
    ['First', 'with_newest'],
    ['Second', 'with_newest'],
    ['Third', undefined],
  ]);
  expect(r.appended).toHaveLength(1);
  expect(r.appended[0]?.raw).toContain('In-Reply-To: <m3@example.org>');
  await r.look();
  expect(r.heard).toHaveLength(3);
});

const AUTO = `${REPLY}Auto-Submitted: auto-replied\r\n`;
it.each([
  ['an automated answer', AUTO],
  ['one that names itself nowhere', `NO-ID${AUTO}`],
])('hears and answers a question when %s came after it', async (_, extra) => {
  const r = box();
  r.post('A question');
  if (extra.startsWith('NO-ID')) r.postRaw(`From: guest@example.org\r\n${AUTO}\r\nOut of office`);
  else r.post('Out of office', extra);
  await r.look();
  expect(r.heard).toEqual([['A question', undefined]]);
  expect(r.appended).toHaveLength(1);
  expect(r.appended[0]?.raw).toContain('In-Reply-To: <m1@example.org>');
  await r.look();
  expect(r.heard).toHaveLength(1);
});

it('hears a question that our own out-of-office answered, and none that we answered', async () => {
  for (const [auto, heard] of [
    ['\r\nAuto-Submitted: auto-replied', 1],
    ['', 0],
  ] as const) {
    const r = box();
    r.client.sent.push(`Message-ID: <s1@example.org>\r\nIn-Reply-To: <m1@example.org>${auto}`);
    r.post('A question');
    await r.look();
    expect(r.heard).toHaveLength(heard);
  }
});

it('hears a question before a mail that cannot be read, answers neither, and says so', async () => {
  const r = box();
  r.post('A question');
  r.post('', REPLY);
  await r.look();
  expect(r.heard).toEqual([['A question', 'unread_mail']]);
  expect(r.appended).toEqual([]);
  expect(r.told).toEqual([expect.stringContaining('could not read')]);
});

it('writes nothing in a thread with a mail whose sender cannot be read, not even after a yes', async () => {
  const kept = { mail: { to: 'guest@example.org', subject: 'Question', parent: '<m0@example.org>' }, text: 'Yes' };
  let thread = '';
  const r = box({
    mailbox: mailboxStub({ kept: async () => ({ ...kept, thread, session: 's', contactId: 'c' }) }),
  });
  r.post('I withdraw', '', 'Alex <guest@example.org');
  await r.look();
  expect(r.told).toEqual([expect.stringContaining('whose sender Cardea cannot read')]);
  r.post('one more thing', REPLY);
  await r.look();
  expect(r.heard).toEqual([['one more thing', 'unread_mail']]);
  thread = r.threads[0] ?? '';
  await expect(r.channel.writeHeld('held')).rejects.toThrow(/could not read/);
  expect(r.appended).toEqual([]);
});

it.each([
  ['small', ''],
  ['large', HUGE],
])('reads every text of a %s mail in parts, also after a signature', async (_, file) => {
  const r = box();
  r.postRaw(
    'From: guest@example.org\r\nMessage-ID: <m1@example.org>\r\nContent-Type: multipart/mixed; boundary=part\r\n\r\n' +
      '--part\r\nContent-Type: text/html\r\n\r\n<p>I withdraw</p>\r\n' +
      '--part\r\nContent-Type: text/plain\r\n\r\nand call me\r\n-- \r\nAlex\r\n' +
      `--part\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=a.pdf\r\n\r\n${file}\r\n` +
      '--part\r\nContent-Type: text/plain\r\n\r\nLast words\r\n--part--',
  );
  await r.look();
  expect(r.heard.map(([text]) => text?.split(/\n+/))).toEqual([['I withdraw', 'and call me', 'Last words']]);
});
