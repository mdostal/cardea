// s46-dates (PANT-4343): what the reader takes for a date or a time, and what it says it is not sure about.
import { expect, it } from 'vitest';
import { type Mention, readDates } from '../../src/outgoing/date-words.js';

const ZONE = 'America/Chicago';
const WEDNESDAY = Date.parse('2026-03-04T16:00:00.000Z'); // 10:00 there
const day = (n: number | undefined) => (n === undefined ? '' : new Date(n * 86_400_000).toISOString().slice(5, 10));
const clock = (n: number) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
const show = ({ from, to, bound, time, over }: Mention) =>
  [
    ...(over ? ['over'] : []),
    ...(bound ? [bound] : []),
    ...(from === undefined ? [] : [from === to ? day(from) : `${day(from)}..${day(to)}`]),
    ...(time === undefined
      ? []
      : [
          `${time.loose ? 'about ' : ''}${time.bound ? `${time.bound} ` : ''}${clock(time.from)}${time.to === undefined ? '' : `-${clock(time.to)}`}`,
        ]),
    ...(time?.zone === undefined ? [] : [time.zone]),
  ].join(' ');
const read = (text: string) => {
  const { mentions, odd, foreign } = readDates(text, WEDNESDAY, ZONE);
  return { all: mentions.map(show), odd: odd.map((one) => one.text), foreign };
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
  ['I cannot do Tuesday, but Thursday is fine.', ['03-10', '03-05']],
  ['We spoke yesterday.', ['over 03-03']],
  ['Does 2 PM work?', ['14:00']],
  ['In 2 days', ['03-06']],
  ['Tuesday morning', ['03-10 0:00-12:00']],
  ['It is on 14/3 at 9 AM', ['03-14 9:00']],
  ['On 3 January we met.', ['01-03']],
  ['Tuesday the 10th', ['03-10']],
  // Days and times written in other ways.
  ['Tuesday 10 or Wednesday 11 March at 2 PM', ['03-10 14:00', '03-11 14:00']],
  ['March 11/12 at 2 PM', ['03-11 14:00', '03-12 14:00']],
  ['The 11th at 2 PM works.', ['03-11 14:00']],
  ['See you on the twenty-first of March', ['03-21']],
  ['11-Mar-2026, 2026/03/12 and 13March', ['03-11', '03-12', '03-13']],
  ['Monday 3/9', ['03-09']],
  ['Friday week, or a week on Tuesday', ['03-13', '03-17']],
  ['Wednesday next week', ['03-11']],
  ['any day next week except Wednesday', ['03-09..03-15', '03-11']],
  ['See you tues at 14h30', ['03-10 14:30']],
  ['Tuesday at 1600', ['03-10 16:00']],
  ['Tuesday from 4 PM', ['03-10 after 16:00']],
  ['Tuesday at 2', ['03-10 14:00']],
  ['Tuesday at 2:30', ['03-10 14:30']],
  ['Tuesday at half past two', ['03-10 14:30']],
  ['Tuesday at a quarter to four', ['03-10 15:45']],
  ['Tuesday between 4 and 5', ['03-10 16:00-17:00']],
  ['Tuesday, 4 to 5', ['03-10 16:00-17:00']],
  ['Tuesday from 9 to 5', ['03-10 9:00-17:00']],
  ['Tuesday at 7', ['03-10 about 7:00']],
  ['Tuesday at 8', ['03-10 8:00']],
  ['Tuesday at lunchtime', ['03-10 11:00-14:00']],
  ['Tuesday:\n- 9 AM\n- 11 AM', ['03-10 9:00', '03-10 11:00']],
  ['Tuesday 9 AM or 11 AM, Friday 10 AM', ['03-10 9:00', '03-10 11:00', '03-06 10:00']],
  ['Friday or Monday next week', ['03-13', '03-09']],
  ['Last Tuesday it rained.', ['over 03-03']],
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
  'We are at 12 March Street, 2nd floor, room 14.',
  'Your order 12/10, version 10.2.24, see section 4:12.',
  '9/10 of our customers stay. A share of 3/4 clients too.',
  'Call +49 30 12-34-56 or 512-555-0100.',
  'It is done.\n\nBest regards,\nApril',
  'Best, Jan',
  'We are on the 2nd and 3rd floor, for the 1st time.',
])('no date in: %s', (text) => {
  expect(read(text)).toEqual({ all: [], odd: [], foreign: false });
});

it.each([
  ['Tuesday 11 March', /Tuesday 11 March.*that day is a Wednesday/],
  ['31 April at 2 PM', /there is no such day/],
  ['5/6 at 2 PM', /which of the two is the month/],
  ['next Friday', /this week or the one after/],
  ['Wednesday at 2 PM', /same day or a week later/],
  ['Tuesday at half three', /cannot read/],
  ['See you in a fortnight', /cannot read/],
  ['Friday after next', /cannot read/],
  ['Next Friday', /this week or the one after/],
  ['11.3. at 14:00', /cannot read/],
  ['The 11th hour', /cannot read/],
  ['Mondays at 9 AM', /come again/],
  ['Tuesday at 9 AM IST', /time zone/],
  ['Tuesday at 9 AM Dubai time', /time zone/],
  ['Tuesday at 9 AM your time', /time zone/],
  ['Tuesday at 9 AM, all in Singapore Time.', /time zone/],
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

/** The quickest of three reads: on a busy computer a single one may be held up by something else. */
const fastest = (text: string): number =>
  Math.min(
    ...[1, 2, 3].map(() => {
      const began = performance.now();
      readDates(text, WEDNESDAY, ZONE);
      return performance.now() - began;
    }),
  );

it.each(['1', '1:', 'Tuesday ', '2 or ', '5 May - ', 'at 1 ', '1-', ' ', 'between ', 'May ', '1.'])(
  'a long run of %j is read in good time',
  (one) => {
    expect(fastest(one.repeat(8000 / one.length))).toBeLessThan(400);
  },
);

it.each(['a@', 'a@a.', 'www.', '1', '2-', '12:', 'Tuesday ', 'in Aa ', 'On a wrote', 'between ', '? '])(
  'a message full of "%s" is read at once',
  (bit) => {
    expect(fastest(bit.repeat(Math.ceil(8_000 / bit.length)))).toBeLessThan(1_500);
  },
);

it('an address or a link says nothing of dates', () => {
  expect(read('Write to desk.5-6@example.com or see (https://example.com/2026/03/10?at=14:00).')).toEqual({
    all: [],
    odd: [],
    foreign: false,
  });
});
