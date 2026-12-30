// s46-dates (PANT-4343): a message that names a day or a time never leaves by itself. In doubt it names one.
import { describe, expect, it } from 'vitest';
import { namesTime } from '../../src/outgoing/date-marks.js';
import { NAMES_TIME } from '../../src/outgoing/gate.js';
import { EIGHTY, LEAKS, OWN } from './date-cases.js';
import { rig } from './date-rig.js';
import { AGREED, BUSY, PLAIN } from './date-sentences.js';

it('every wrong message of all tables names one', () => {
  const wrong = [
    ...[...EIGHTY, ...LEAKS, ...OWN].filter((one) => one.hold).map((one) => one.ours),
    ...[...AGREED, ...PLAIN, ...BUSY].filter(([verdict]) => verdict === 'hold').map(([, text]) => text),
  ];
  expect(wrong.length).toBeGreaterThan(150);
  expect(wrong.filter((text) => !namesTime(text))).toEqual([]);
});

it.each([
  // Hours and days in words, figures and signs.
  'How about four?',
  'See you at one',
  'Say three, at the front desk.',
  'three thirty suits us',
  'half past',
  'Eleven it is.',
  'See you \u24ea',
  '\uff12 PM',
  'See you \u{1f553}',
  'c u sat',
  'sun works',
  'tmrw',
  '2moro',
  'The eleventh is fine.',
  'March Eleventh',
  'On the first, then.',
  '*Fri*day',
  'Fri\u200bday',
  'Q2',
  'See you at 10.',
  // Said by how far off it is.
  'In an hour',
  'in a couple of days',
  'See you in 20 minutes',
  'an hour later then',
  'within two weeks',
  'the day after',
  'A week from now.',
  'Same day as always.',
  'next year',
  'in the summer',
  'every Monday',
  'first thing',
  'by EOD',
  // Agreeing to one that was named before.
  '1500 hours',
  'See you then!',
  'The later slot is yours.',
  'Same time works.',
  'After lunch.',
  'Over the weekend.',
  'At Easter.',
  'the end of the week',
  // Beside words that could hide it.
  'Have a great day tomorrow!',
  'In case 3/12 works.',
  'Booking 3/12',
  'Order it for 3/12.',
  'Version 2 of the plan: 4 pm',
  'I will send the paper on Friday.',
  'https://cal.example/2026-03-11/riley',
  '> See you Friday',
  'Good morning works for us',
  // Other languages.
  'Bis morgen!',
  'Ma\u00f1ana est\u00e1 bien',
  '\u00c0 14 h',
  'Um 10 passt es uns gut.',
  '\u660e\u65e5',
  '\u0663 \u0645\u0633\u0627\u0621',
  // Too long to be looked at.
  'word '.repeat(5_000),
])('%s: it does', (text) => expect(namesTime(text)).toBe(true));

it.each([
  'Which day suits you?',
  'What time works for you?',
  'Which one do you like?',
  'Thank you, all is ready.',
  'Good morning, Riley!\nThank you.',
  'Have a great weekend!',
  'May I call you back?',
  'Best regards,\nJune Park',
  'Dear April,\nthank you.',
  'It costs $120 and takes 30 minutes.',
  'We show you two or three examples.',
  'We are at 1200 5th Street, Suite 310.',
  'Call 512-555-0142.',
  'Your order 12345 is on its way.',
  'Write to riley@example.com.',
  'https://cal.example/riley',
  'We answer 24/7.',
])('%s: it does not', (text) => expect(namesTime(text)).toBe(false));

it('a long hostile text is asked about quickly', () => {
  for (const bit of ['a@', ' ', '2 PM, ', 'Aa ', '1-', 'one ', '\n', '$1', '1,']) {
    const began = performance.now();
    namesTime(bit.repeat(Math.floor(19_000 / bit.length)));
    expect(performance.now() - began, JSON.stringify(bit)).toBeLessThan(250);
  }
});

describe('the gate', () => {
  const alone = async (text: string, more = {}) => {
    const r = await rig();
    await r.heard('Hello.');
    return { said: await r.why(text, { automatic: true, to: { contactIds: [r.id] }, ...more }), reads: r.reads };
  };
  it('holds it for a yes with one plain sentence, and asks no calendar', async () => {
    expect(await alone('I will send the paper tomorrow.')).toEqual({ said: NAMES_TIME, reads: [] });
  });
  it('counts the subject', async () => {
    expect((await alone('All is ready.', { subject: 'Our call on Friday' })).said).toBe(NAMES_TIME);
  });
  it('lets an open question go', async () => {
    expect((await alone('Which day suits you?')).said).toBe('it left');
  });
});
