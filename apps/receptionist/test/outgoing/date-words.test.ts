// s46-dates (PANT-4343): what the reader takes for a date or a time, and what it says it is not sure about.
import { expect, it } from 'vitest';
import { type Mention, readDates } from '../../src/outgoing/date-words.js';

const ZONE = 'America/Chicago';
const WEDNESDAY = Date.parse('2026-03-04T16:00:00.000Z'); // 10:00 there
const day = (n: number | undefined) => (n === undefined ? '' : new Date(n * 86_400_000).toISOString().slice(5, 10));
const clock = (n: number) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
const show = ({ from, to, bound, time, over, not }: Mention) =>
  [
    ...(not ? ['not'] : []),
    ...(over ? ['over'] : []),
    ...(bound ? [bound] : []),
    ...(from === undefined ? [] : [from === to ? day(from) : `${day(from)}..${day(to)}`]),
    ...(time === undefined
      ? []
      : [
          `${time.bound ? `${time.bound} ` : ''}${clock(time.from)}${time.to === undefined ? '' : `-${clock(time.to)}`}`,
        ]),
    ...(time?.zone === undefined ? [] : [time.zone]),
  ].join(' ');
const read = (text: string) => {
  const { mentions, odd, foreign } = readDates(text, WEDNESDAY, ZONE);
  return { all: mentions.map(show), odd, foreign };
};

it.each([
  ['Tuesday 10 March at 2 PM works for us.', ['03-10 14:00']],
  ['Shall we say March 10th, 2026, 2:30 p.m. Central Time?', ['03-10 14:30 America/Chicago']],
  ['Tuesday, March 10 at 2:00\u202fPM', ['03-10 14:00']],
  ['It is on 2026-03-10 at 14:00 UTC.', ['03-10 14:00 UTC']],
  ['We could do Tuesday or Thursday at 2 PM.', ['03-10 14:00', '03-05 14:00']],
  ['Tuesday at 2 or 4 PM?', ['03-10 14:00', '03-10 16:00']],
  ['Tuesday 2-3 PM', ['03-10 14:00-15:00']],
  ['Tuesday 11-1 PM', ['03-10 11:00-13:00']],
  ['Tuesday from 10:00 to 11:30', ['03-10 10:00-11:30']],
  ['Any time after 3 PM on Tuesday', ['03-10 after 15:00']],
  ['See you tomorrow at noon.', ['03-05 12:00']],
  ['Can we talk next week?', ['03-09..03-15']],
  ['The week of 16 March is good.', ['03-16..03-22']],
  ['between Monday and Tuesday', ['03-09..03-10']],
  ['5-7 May', ['05-05..05-07']],
  ['I will send it by Friday.', ['before 03-06']],
  ['I cannot do Tuesday, but Thursday is fine.', ['not 03-10', '03-05']],
  ['We spoke yesterday.', ['over 03-03']],
  ['Does 2 PM work?', ['14:00']],
  ['In 2 days', ['03-06']],
  ['Tuesday morning', ['03-10 0:00-12:00']],
  ['It is on 14/3 at 9 AM', ['03-14 9:00']],
  ['On 3 January we met.', ['01-03']],
  ['Tuesday the 10th', ['03-10']],
  ['Thursday at 2 PM on the phone, and 4 PM on Friday.', ['03-05 14:00', '03-06 16:00']],
] as const)('%s', (text, all) => {
  expect(read(text)).toEqual({ all: [...all], odd: [], foreign: false });
});

it.each([
  'Hello, thanks for your mail. You may call us, we sat down in the sun.',
  'It takes 30 minutes and costs $5.10, about 1.5 hours for 2-3 people.',
  'We are here 24/7, version 2.10, call +1 512-555-0100.',
  'See https://example.com/2026/03/05/a and mail a.12:30@example.com',
  'Good morning Riley, good to hear from you.',
  'We are open Mondays to Fridays from 9 AM to 5 PM.',
])('no date in: %s', (text) => {
  expect(read(text)).toEqual({ all: [], odd: [], foreign: false });
});

it.each([
  ['Tuesday 11 March', /Tuesday 11 March.*that day is a Wednesday/],
  ['31 April at 2 PM', /there is no such day/],
  ['5/6 at 2 PM', /which of the two is the month/],
  ['next Friday', /this week or the one after/],
  ['Wednesday at 2 PM', /same day or a week later/],
  ['Tuesday at 2', /what time of day/],
  ['Tuesday at 2:30', /what time of day/],
  ['Tuesday at half past two', /what time of day/],
  ['Tuesday at 9 AM IST', /time zone/],
  ['Tuesday at 9 AM Dubai time', /time zone/],
  ['Tuesday at 9 AM your time', /time zone/],
  ['Tuesday at 9 AM, all in Singapore Time.', /time zone/],
  ['Tuesday at 14h30', /does not understand/],
  ['on 05.06.26', /which of the two is the month/],
])('not sure: %s', (text, why) => {
  expect(read(text).odd.join('\n')).toMatch(why);
});

it.each([
  'Passt Ihnen Dienstag um 14 Uhr?',
  '¿Le va bien el martes a las 14:00?',
  'Mardi 10 mars à 14h, est-ce que ça vous va ?',
  'Übermorgen geht es bei uns.',
  '火曜日の14時はいかがですか',
  'Вторник в 14:00 вам подходит?',
  '5 Januar',
])('another language: %s', (text) => {
  expect(read(text)).toEqual({ all: [], odd: [], foreign: true });
});

it('another language without anything like a date is nothing', () => {
  expect(read('Vielen Dank für Ihre Nachricht.')).toEqual({ all: [], odd: [], foreign: false });
});

it.each(['1', '1:', 'Tuesday ', '2 or ', '5 May - ', 'at 1 ', '1-', ' ', 'between ', 'May ', '1.'])(
  'a long run of %j is read in good time',
  (one) => {
    const began = performance.now();
    readDates(one.repeat(8000 / one.length), WEDNESDAY, ZONE);
    expect(performance.now() - began).toBeLessThan(400);
  },
);

it.each(['a@', 'a@a.', 'www.', '1', '2-', '12:', 'Tuesday ', 'in Aa ', 'On a wrote', 'between ', '? '])(
  'a message full of "%s" is read at once',
  (bit) => {
    const began = performance.now();
    readDates(bit.repeat(Math.ceil(8_000 / bit.length)), WEDNESDAY, ZONE);
    expect(performance.now() - began).toBeLessThan(1_500);
  },
);

it('an address or a link says nothing of dates', () => {
  expect(read('Write to desk.5-6@example.com or see (https://example.com/2026/03/10?at=14:00).')).toEqual({
    all: [],
    odd: [],
    foreign: false,
  });
});
