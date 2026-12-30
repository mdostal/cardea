// The table in `date-sentences.ts` through the real gate (s46-dates, PANT-4343); in three files, to run side by side.
import { describe, expect, it } from 'vitest';
import { FREE, judged, names, rig, TUESDAY } from './date-rig.js';
import { BUSY, PLAIN, type Verdict } from './date-sentences.js';

describe('with nothing agreed', () => {
  it.each(names(PLAIN))('%s', async (_name, [verdict, text]) => {
    const r = await rig();
    await r.heard('Hello, a question about your service.');
    await judged(r, verdict as Verdict, text as string);
  });

  it('must leave: a thank-you with a day in it, also while a calendar does not answer', async () => {
    const r = await rig([{ name: 'the calendar of studio (calendar.fake)' }]);
    await r.heard('Hello.');
    await judged(r, 'leave', 'Thanks for reaching out today!');
  });
});

describe('beside a taken time', () => {
  it.each(names(BUSY))('%s', async (_name, [verdict, text]) => {
    const r = await rig([{ ...FREE, busy: [TUESDAY] }]);
    await r.heard('When?');
    await judged(r, verdict as Verdict, text as string);
  });
});
