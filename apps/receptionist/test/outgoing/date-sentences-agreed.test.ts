// The table in `date-sentences.ts` through the real gate (s46-dates, PANT-4343); in three files, to run side by side.
import { describe, expect, it } from 'vitest';
import { agreed, judged, names, rig } from './date-rig.js';
import { AGREED, type Verdict } from './date-sentences.js';

describe('after a time was agreed', () => {
  it.each(names(AGREED))('%s', async (_name, [verdict, text]) => {
    const r = await rig();
    await agreed(r);
    await r.heard('Wonderful, what should I bring?');
    await judged(r, verdict as Verdict, text as string);
  });
});

describe('the subject of a mail', () => {
  it.each([
    ['hold', 'Our call on Wednesday 11 March'],
    ['leave', 'Our call on Tuesday 10 March'],
  ] as const)('must %s: "%s"', async (verdict, subject) => {
    const r = await rig();
    await agreed(r);
    await r.heard('Wonderful.');
    await judged(r, verdict, 'Thank you, see you then.', { subject });
  });
});
