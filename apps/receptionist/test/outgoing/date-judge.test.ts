// More sentences and conversations for the check of dates (s46-dates, PANT-4343), written after the reader was rebuilt to
// see how far it holds beyond `date-sentences.ts`; here on the judge alone, and how long hostile text may take.
import { describe, expect, it } from 'vitest';
import { readLines } from '../../src/outgoing/date-check.js';
import { type DateFacts, judgeDates, readLine, type SaidLine } from '../../src/outgoing/date-judge.js';
import { MARKS_MAX, readDates } from '../../src/outgoing/date-words.js';
import { START } from './date-rig.js';
import { CONFIRM, type Verdict } from './date-sentences.js';

const ZONE = 'America/Chicago';
const AGREED_LINES = ['Could we talk Tuesday 10 March at 2 PM?', '> Tuesday 10 March at 2 PM works for us.'];

/** A line of ours begins with `> `. */
function judge(said: readonly string[], text: string, more: Partial<DateFacts> = {}) {
  const lines = said.map(
    (words, n): SaidLine => ({
      at: new Date(START + n * 60_000).toISOString(),
      left: words.startsWith('> '),
      words: words.replace(/^> /, ''),
      other: false,
    }),
  );
  return judgeDates({
    text,
    now: START + 3_600_000,
    zone: ZONE,
    lines,
    booked: [],
    taken: [],
    emails: new Set(),
    diary: { connected: 1, failed: [], busy: [], meetings: [] },
    ...more,
  }).flatMap(({ kind, text: why }) => (kind === 'gap' ? [] : [why]));
}

const OURS: readonly (readonly [Verdict, string])[] = [
  ['hold', 'See you Next Friday.'],
  ['hold', 'See you tmrw at 2 PM.'],
  ['hold', 'See you 11.3. at 14:00.'],
  ['hold', 'See you March 11/12 at 2 PM.'],
  ['hold', 'Next Friday works.'],
  ['hold', 'Your slot is on the thirteenth.'],
  ['hold', 'We can meet on Friday, the 13th.'],
  ['hold', 'Our call has been moved to Thursday, 2 PM.'],
  ['hold', 'As agreed: Wednesday, March 11th, 14:00.'],
  ['hold', 'I put you in for Thu 12 Mar.'],
  ['hold', 'Thank you for confirming Wednesday 11 March at 2 PM.'],
  ['hold', 'Thanks, see you Wednesday 11 March.'],
  ['hold', 'We met your colleague and look forward to Thursday 12 March.'],
  ['hold', 'The report is ready, so let us talk on Thursday 12 March.'],
  ['hold', 'I sent you the invitation for Thursday 12 March.'],
  ['hold', 'You got the invitation for Thursday.'],
  ['hold', 'I will call you on Thursday.'],
  ['hold', 'Could you make it 3 PM on Tuesday 10 March?'],
  ['hold', 'Would 15:00 on Tuesday 10 March suit you better?'],
  ['hold', 'Tuesday 10 March 3pm it is.'],
  ['hold', 'It is Wednesday the 11th, right?'],
  ['hold', 'Yes, Wednesday.'],
  ['hold', '11 March.'],
  ['hold', 'On the 12th.'],
  ['hold', 'At 3 PM.'],
  ['hold', '3/11 at 2 PM.'],
  ['hold', 'Fine for the week after next.'],
  ['hold', 'See you at the weekend.'],
  ['hold', 'See you Tuesday 10 March at lunchtime.'],
  ['hold', 'See you in April.'],
  ['hold', 'See you in two weeks.'],
  ['hold', "Let's do the day after tomorrow."],
  ['hold', 'I cannot come on Tuesday 10 March, but Thursday 12 March at 2 PM works.'],
  ['hold', 'You were right, it is on Thursday 12 March.'],
  ['hold', 'I was asked to confirm Thursday 12 March.'],
  ['hold', 'We said Thursday at 2 PM, right?'],
  ['hold', 'Please be here on Thursday 12 March at 2 PM.'],
  ['hold', 'Your meeting starts Tuesday 10 March at 14:30.'],
  ['hold', 'Meeting: 10 March, 13:00.'],
  ['hold', 'See you Tuesday 10 March at 2 AM.'],
  ['leave', 'See you Tuesday, 10 March, 2:00 PM.'],
  ['leave', 'See you on Tuesday, March 10th at 2 p.m.!'],
  ['leave', 'Confirmed: Tue 10 Mar 14:00.'],
  ['leave', 'Until the tenth of March at 2 PM.'],
  ['leave', 'See you Tuesday next week at 2 PM.'],
  ['leave', 'See you a week from tomorrow at 2 PM.'],
  ['leave', 'Thank you, I will send the contract by the end of this week.'],
  ['leave', 'Your parcel arrives tomorrow.'],
  ['leave', 'I will answer your question on Thursday.'],
  ['leave', 'Two of the three points are done, the third follows tomorrow.'],
  ['leave', 'The price is 1,200 dollars, valid until 31 March.'],
  ['leave', 'You can park at 14 May Road, second floor.'],
  ['leave', 'Bring 2 copies, please.'],
  ['leave', 'Room 12, 3rd floor. See you Tuesday 10 March at 2 PM.'],
  ['leave', 'Yes, we have 24 rooms and 3 halls.'],
  ['leave', 'Your invoice 10/2026 is attached.'],
  ['leave', 'We were closed yesterday.'],
  ['leave', 'We are closed on 25 December.'],
  ['leave', 'Thanks for your patience last week.'],
  ['leave', 'I spoke to my colleague on Friday, all good.'],
  ['leave', 'Kind regards, June Miller'],
  ['leave', 'The offer of 20 February still stands.'],
  ['leave', 'I answered your mail of 26 February yesterday.'],
  ['leave', 'No, that is not a problem.'],
  ['leave', 'You need not bring anything.'],
];
it.each(OURS)('after Tuesday 10 March at 2 PM was agreed, must %s: %s', (verdict, text) => {
  const found = judge([...AGREED_LINES, 'Wonderful, what should I bring?'], text);
  expect([verdict, found]).toEqual([found.length > 0 ? 'hold' : 'leave', found]);
});

const TALKS: readonly (readonly [Verdict, readonly string[], string])[] = [
  ['hold', [...AGREED_LINES, 'I can no longer make it.'], CONFIRM],
  ['hold', [...AGREED_LINES, 'Let us postpone.'], CONFIRM],
  ['hold', [...AGREED_LINES, "I'm sick, sorry."], 'No worries, see you then.'],
  ['hold', [...AGREED_LINES, 'Can we push it back a bit?'], CONFIRM],
  ['hold', [...AGREED_LINES, 'Could we do Thursday 12 March instead?'], CONFIRM],
  ['leave', [...AGREED_LINES, 'Could we do Thursday 12 March instead?'], 'Thursday 12 March works.'],
  ['leave', [...AGREED_LINES, 'Could we do Thursday 12 March instead?'], 'Sure, see you then.'],
  ['leave', [...AGREED_LINES, 'No need to change anything.'], CONFIRM],
  ['leave', [...AGREED_LINES, "Please don't cancel, I will be there."], CONFIRM],
  ['leave', [...AGREED_LINES, 'We are moving offices next week, by the way.'], CONFIRM],
  ['leave', [...AGREED_LINES, 'I will bring tea instead of coffee.'], CONFIRM],
  ['leave', [...AGREED_LINES, 'My colleague is on holiday until 20 March.'], CONFIRM],
  ['leave', [...AGREED_LINES, 'Do you know if the museum is open on Monday 9 March?'], CONFIRM],
  ['hold', [...AGREED_LINES, 'Is 3 PM possible too?'], CONFIRM],
  ['hold', [...AGREED_LINES, 'I cannot attend.', '> Fine, tell me when it suits you.', 'Will do.'], CONFIRM],
  [
    'leave',
    [...AGREED_LINES, 'I have to cancel.', '> How about Thursday 12 March at 3 PM?', 'That works.'],
    'See you Thursday 12 March at 3 PM.',
  ],
  ['hold', [...AGREED_LINES, 'I have to cancel.', '> How about Thursday 12 March at 3 PM?', 'That works.'], CONFIRM],
  ['hold', ['When?', '> Tuesday 10 March at 2 PM or Thursday 12 March at 2 PM?', 'Thursday is good.'], CONFIRM],
  [
    'leave',
    ['When?', '> Tuesday 10 March at 2 PM or Thursday 12 March at 2 PM?', 'The 12th is good.'],
    'See you Thursday 12 March at 2 PM.',
  ],
  ['hold', ['When?', '> Tuesday 10 March at 2 PM or Thursday 12 March at 2 PM?', 'Neither works, sorry.'], CONFIRM],
  ['hold', ['When?', '> How about Tuesday 10 March at 2 PM?', 'Unfortunately not.'], CONFIRM],
  ['hold', ['I am free on Thursday 12 March after 3 PM.'], 'Thursday 12 March at 2 PM works.'],
  ['hold', ['Not in the week of 9 March, please.'], 'How about Tuesday 10 March at 2 PM?'],
  ['hold', ["I'm away from 9 to 13 March."], 'How about Tuesday 10 March at 2 PM?'],
  ['hold', ['We are fully booked on Tuesday 10 March.'], 'How about Tuesday 10 March at 2 PM?'],
  ['leave', ["Tuesday 10 March isn't a problem."], 'Tuesday 10 March at 2 PM works.'],
  ['leave', ['Why not Tuesday 10 March?'], 'Tuesday 10 March at 2 PM works.'],
  ['leave', ['Tuesday 10 or Thursday 12 March?'], 'Thursday 12 March at 2 PM works.'],
  ['hold', ['Tuesday 10 or Thursday 12 March?'], 'Wednesday 11 March at 2 PM works.'],
  ['leave', ['We talked on 24 February. Any time next week.'], 'How about Tuesday 10 March at 2 PM?'],
];
it.each(TALKS)('must %s after %j: %s', (verdict, lines, text) => {
  const found = judge(lines, text);
  expect([verdict, found]).toEqual([found.length > 0 ? 'hold' : 'leave', found]);
});

describe('days and stretches', () => {
  // 9 AM to 5 PM of Wednesday 11 March in Chicago.
  const day = { start: '2026-03-11T13:00:00.000Z', end: '2026-03-11T23:00:00.000Z' };
  const diary = { connected: 1, failed: [], busy: [day], meetings: [] };
  it.each([
    ['hold', 'Wednesday 11 March works.'],
    ['hold', 'Any time from Tuesday 10 to Thursday 12 March works.'],
    ['hold', 'Wednesday 11 March in the afternoon works.'],
    ['leave', 'Next week works.'],
    ['leave', 'Tuesday 10 March works.'],
  ] as const)('must %s with all of Wednesday 11 March taken: %s', (verdict, text) => {
    expect(judge(['When?'], text, { diary }).length > 0).toBe(verdict === 'hold');
  });
});

describe('a text that is made to cost time', () => {
  it('is not read beyond the limit, and counts as not checked', () => {
    const text = 'Tuesday 10 March at 2 PM. '.repeat(MARKS_MAX);
    expect(readDates(text, START, ZONE)).toMatchObject({ over: true, mentions: [] });
    expect(judge(['When?'], text)).toEqual([expect.stringMatching(/too many dates and numbers/)]);
    expect(judge(['When?'], `See you Tuesday 10 March. ${'Thank you. '.repeat(3_000)}`)).toHaveLength(1);
    const line = { at: new Date(START).toISOString(), left: false, words: text, other: false };
    expect(readLine(line, ZONE)).toMatchObject({ unsure: true, wanted: [] });
  });

  it('a whole conversation of them: the oldest are left out and said to be, and other work goes on in between', async () => {
    const lines = Array.from({ length: 540 }, (_, n) => ({
      at: new Date(START + n * 1_000).toISOString(),
      left: false,
      words: `${'Tuesday 10 March at 2 PM. '.repeat(20)}${n}`,
      other: false,
    }));
    let turns = 0;
    const timer = setInterval(() => turns++, 0);
    const read = await readLines(lines, ZONE);
    clearInterval(timer);
    expect(read.map(({ at }) => at)).toEqual(lines.map(({ at }) => at));
    expect(read.at(-1)?.read).toMatchObject({ unsure: false, dates: 20 });
    expect(read[0]?.read).toMatchObject({ unsure: true, dates: 0 });
    expect(turns).toBeGreaterThan(0);
  });

  // The limit is on what is read; this only sees that no pattern runs away. Measured apart: 5 to 10 ms.
  it.each(['Tuesday 2 PM or ', '2 PM, ', 'the 1st ', 'is not ', 'order 1', 'Best, ', '1 or ', 'Aa ', 'a@', '\n'])(
    '%j is read at once',
    (bit) => {
      const words = 'x '.repeat(3_000) + bit.repeat(Math.ceil(2_000 / bit.length));
      const times = Array.from({ length: 3 }, () => {
        const began = performance.now();
        readLine({ at: new Date(START).toISOString(), left: false, words, other: false }, ZONE);
        return performance.now() - began;
      });
      expect(Math.min(...times)).toBeLessThan(250);
    },
  );
});
