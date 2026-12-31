// A mail in an IMAP mailbox that is too large, has no text or came with others is never passed over: it is read as far as
// its text goes, or told and nothing is written on top of it (PANT-4633).
import { expect, it } from 'vitest';
import type { InboundEvent } from '../../../../src/contracts/index.js';
import { fakeImap } from '../../../support/fake-imap.js';

const HUGE = 'x'.repeat(2 * 1024 * 1024 + 1);
const REPLY = 'References: <m1@example.org>\r\nIn-Reply-To: <m1@example.org>\r\n';

/** Answers every mail that is handed over for one, as the runner does. */
function box() {
  const told: string[] = [];
  const errors: string[] = [];
  const heard: (string | undefined)[][] = [];
  const fake = fakeImap({
    tell: async (text) => void told.push(text),
    onError: (error) => void errors.push(error.message),
  });
  const sink = async (e: InboundEvent) => {
    if (e.type !== 'message') throw new Error('Unexpected event');
    const why = fake.channel.observing(e.messageRef);
    heard.push([e.text, why]);
    if (why === undefined)
      await fake.channel.hold({
        sessionId: 's',
        thread: e.thread,
        inReplyTo: e.messageRef,
        contactId: 'c',
        text: 'My answer',
      });
  };
  return { ...fake, told, errors, heard, look: () => fake.channel.poll(sink) };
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
