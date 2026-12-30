import { expect, it } from 'vitest';
import {
  addressesIn,
  mailAddress,
  mailboxOf,
  readAddresses,
  spellingsOf,
  writableAddress,
} from '../../src/contracts/mail-address.js';

const google = (name: string, domain = 'gmail.com') => [name, domain].join('@');
const ALEX = 'alex@example.com';

it.each([
  ['alex@example.com', [ALEX]],
  ['Alex <Alex@Example.com>', [ALEX]],
  ['"Guest, Alex" <alex@example.com>', [ALEX]],
  ['Guest, Alex <alex@example.com>', [ALEX]],
  ['"Guest \\"Al, ex\\"" <alex@example.com>, kim@example.com', [ALEX, 'kim@example.com']],
  ['alex@example.com (at, work (mostly))', [ALEX]],
  ['Alex (Sales <alex@example.com>', [ALEX]],
  ['Alex "Al <alex@example.com>', [ALEX]],
  ['Team: Alex <alex@example.com>, kim@example.com;, sam@example.com', [ALEX, 'kim@example.com', 'sam@example.com']],
  ['undisclosed-recipients:;', []],
  ['', []],
  ['"kim@example.com" <alex@example.com>', [ALEX]],
  ['kim@example.com <alex@example.com>', [ALEX]],
  ['<@relay.example:alex@example.com>', [ALEX]],
  ["o'neil@example.com", ["o'neil@example.com"]],
  ['alex@bücher.example', ['alex@xn--bcher-kva.example']],
])('reads %s', (header, addresses) => {
  expect(readAddresses(header)).toMatchObject({ addresses, clear: true });
});

it.each(['Alex', 'Alex <alex@example.com', 'Alex <>', '"a b"@example.com', 'alex@example.com Alex', '@', 'a@b@c <x>'])(
  'says that %s cannot be read',
  (header) => {
    expect(readAddresses(header).clear).toBe(false);
  },
);

it('gives the name of the first one, decoded', () => {
  expect(readAddresses('=?UTF-8?Q?J=C3=B6rg_?= =?UTF-8?B?R2FzdA==?= <alex@example.com>').name).toBe('Jörg Gast');
  expect(readAddresses('"Guest, Alex" <alex@example.com>').name).toBe('Guest, Alex');
});

it('passes over a run no address can hold, however long', () => {
  const began = performance.now();
  for (const run of ['a'.repeat(50_000), `${'a'.repeat(50_000)}@example.com`, `a@${'a'.repeat(50_000)}`])
    expect(addressesIn(run)).toEqual([]);
  expect(performance.now() - began).toBeLessThan(200);
  expect(addressesIn(`${'a'.repeat(65)}@example.com, ${'b'.repeat(64)}@example.com`)).toEqual([
    `${'b'.repeat(64)}@example.com`,
  ]);
});

it('takes a long header without slowing down', () => {
  const began = performance.now();
  for (const piece of ['"\\"', '(', '<', ',', '"', ': ']) readAddresses(piece.repeat(50_000));
  expect(performance.now() - began).toBeLessThan(2_000);
});

it.each([
  ['*riley@example.com*', 'riley@example.com'],
  ['**riley@example.com**, thanks', 'riley@example.com'],
  ['_riley@example.com_', 'riley@example.com'],
  ['_riley@example.com', '_riley@example.com'],
  ['`riley@example.com`', 'riley@example.com'],
  ['<mailto:riley@example.com|riley@example.com>', 'riley@example.com'],
  ['a&b@example.com.', 'a&b@example.com'],
])('finds the address in %s', (text, address) => {
  expect(addressesIn(text)).toEqual([address]);
});

it('knows which spellings are one mailbox', () => {
  expect(mailboxOf(google('riley.placeholder+x', 'googlemail.com'))).toBe(google('rileyplaceholder'));
  expect(mailboxOf('ri.ley+x@example.com')).toBe('ri.ley+x@example.com');
  expect(spellingsOf('ri.ley+x@example.com')).toEqual(['ri.ley+x@example.com', 'ri.ley@example.com']);
  expect(spellingsOf(google('riley.placeholder'))).toContain(google('rileyplaceholder', 'googlemail.com'));
});

it('never lets an address hold what could change a search or a header', () => {
  for (const odd of [
    'a"b@example.com',
    'a b@example.com',
    'a\nb@example.com',
    'a@example.com} in:x',
    '{a@example.com',
    '',
  ])
    expect(mailAddress(odd)).toBeUndefined();
  expect(writableAddress('jörg@example.com')).toBeUndefined();
});
