// What of a mail is read as its text: every part a reader sees, in order, one form of each, never an attachment, and in
// a time that grows with the mail and no faster (PANT-4633).
import { describe, expect, it } from 'vitest';
import { type Part, plain, senderOf } from '../../../../src/adapters/channel/gmail/mail.js';

const part = (mimeType: string, text: string, more: Partial<Part> = {}): Part => ({
  mimeType,
  body: { data: Buffer.from(text).toString('base64url') },
  ...more,
});
const of = (kind: string, ...parts: Part[]): Part => ({ mimeType: `multipart/${kind}`, parts });
const html = part('text/html', '<p>I <b>withdraw</b></p>');
const text = part('text/plain', 'I withdraw');
const footer = part('text/plain', 'Sent through the list');

describe('the text of a mail in parts', () => {
  it.each<[string, Part, string]>([
    ['an HTML body and a plain footer', of('mixed', html, footer), 'I withdraw\nSent through the list'],
    [
      'two texts around a file',
      of('mixed', text, part('text/plain', 'x', { filename: 'a.txt' }), footer),
      'I withdraw\nSent through the list',
    ],
    [
      'both forms and a footer',
      of('mixed', of('alternative', text, html), footer),
      'I withdraw\nSent through the list',
    ],
    ['both forms', of('alternative', text, html), 'I withdraw'],
    ['an empty plain form', of('alternative', part('text/plain', ' \n'), html), 'I withdraw'],
    [
      'HTML with its pictures',
      of('alternative', part('text/plain', ''), of('related', html, { mimeType: 'image/png', filename: 'a.png' })),
      'I withdraw',
    ],
    [
      'a signature before the next text',
      of('mixed', part('text/plain', 'I withdraw\n-- \nAlex'), footer),
      'I withdraw\nSent through the list',
    ],
    [
      'an attached text without a name',
      of(
        'mixed',
        text,
        part('text/plain', 'private', { headers: [{ name: 'Content-Disposition', value: 'attachment' }] }),
      ),
      'I withdraw',
    ],
  ])('is read whole for %s', (_, mail, words) => {
    expect(plain(mail)).toBe(words);
  });

  it.each<[string, Part]>([
    ['too long', part('text/html', `<p>I withdraw</p>${'<br>'.repeat(300_000)}`)],
    ['a picture', part('text/html', '<img src="https://example.com/a.png">')],
    ['kept elsewhere by the server', { mimeType: 'text/html', body: { attachmentId: 'a1' } }],
  ])('is not read at all when its body is %s, whatever stands under it', (_, body) => {
    expect(plain(of('mixed', body, footer))).toBe('');
  });
});

it.each([
  ['> quoted', 'Yes\n\n  > No'],
  ['a wrote line', 'Yes\nOn Monday Alex wrote:  \nNo'],
  ['an original message', 'Yes\n----- Original Message -----\nNo'],
  ['a signature', 'Yes\r\n-- \r\nAlex'],
  ['a phone', 'Yes\nSent from my phone'],
])('leaves out %s', (_, said) => {
  expect(plain(part('text/plain', said))).toBe('Yes');
});

// Each of these took from seconds to minutes when the time grew with the square of the length; now milliseconds.
it.each<[string, (n: number) => unknown]>([
  ['blank lines', (n) => plain(part('text/plain', `Hello${'\n'.repeat(n)}Bye`))],
  ['blank lines with spaces', (n) => plain(part('text/plain', `Hello${' \n\t'.repeat(n / 3)}Bye`))],
  ['one line of spaces', (n) => plain(part('text/plain', `On a wrote:${' '.repeat(n)}x`))],
  ['a line of wrote', (n) => plain(part('text/plain', `On ${' wrote:'.repeat(n / 7)}x`))],
  ['dashes', (n) => plain(part('text/plain', `${'-'.repeat(n)}x`))],
  ['line breaks in HTML', (n) => plain(part('text/html', `Hello${'<br>'.repeat(n / 4)}Bye`))],
  ['open brackets in HTML', (n) => plain(part('text/html', `${'<a '.repeat(n / 3)}>`))],
  [
    'a sender of names of groups',
    (n) => senderOf({ mimeType: '', headers: [{ name: 'From', value: 'mailto:'.repeat(n / 7) }] }),
  ],
  ['a sender of colons', (n) => senderOf({ mimeType: '', headers: [{ name: 'From', value: `a@${':'.repeat(n)}` }] })],
  [
    'a sender of open quotes',
    (n) => senderOf({ mimeType: '', headers: [{ name: 'From', value: '"(<'.repeat(n / 3) }] }),
  ],
])('reads a very long mail of %s in no time', (_, read) => {
  const before = performance.now();
  read(900_000);
  expect(performance.now() - before).toBeLessThan(5_000);
});
