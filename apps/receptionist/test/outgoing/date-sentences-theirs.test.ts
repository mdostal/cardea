// The table in `date-sentences.ts` through the real gate (s46-dates, PANT-4343); in three files, to run side by side.
import { describe, expect, it } from 'vitest';
import { agreed, FREE, HALF, judged, MAIL, names, OTHER, rig, said, TUESDAY } from './date-rig.js';
import { AFTER, BOOKED, FRESH, type Verdict } from './date-sentences.js';

describe('what they said after it was agreed', () => {
  it.each(names(AFTER))('%s', async (_name, [verdict, lines, text]) => {
    const r = await rig();
    await agreed(r);
    await said(r, lines as readonly string[]);
    await judged(r, verdict as Verdict, text as string);
  });
});

describe('what they said about days', () => {
  it.each(names(FRESH))('%s', async (_name, [verdict, lines, text]) => {
    const r = await rig();
    await said(r, lines as readonly string[]);
    await judged(r, verdict as Verdict, text as string);
  });
});

describe('with a booking on record', () => {
  it.each(names(BOOKED))('%s', async (_name, [verdict, lines, text]) => {
    const r = await rig([{ ...FREE, busy: [HALF] }]);
    await r.booking(HALF.start, HALF.end);
    await said(r, lines as readonly string[]);
    await judged(r, verdict as Verdict, text as string);
  });

  it.each([
    ['in the same calendar', [{ ...FREE, busy: [HALF, TUESDAY], meetings: true }]],
    [
      'in another calendar that tells only busy times',
      [{ ...FREE, busy: [HALF], meetings: true }, { busy: [TUESDAY] }],
    ],
  ] as const)("must hold: somebody else's meeting at the same hour, %s", async (_name, parts) => {
    const r = await rig(
      parts.map((part, n) => ({
        name: `the calendar ${n} (calendar.fake)`,
        busy: [...part.busy],
        meetings: 'meetings' in part ? part.busy.map((one) => ({ ...one, people: [one === HALF ? MAIL : OTHER] })) : [],
      })),
    );
    await r.booking(HALF.start, HALF.end);
    await r.heard('Still on?');
    await judged(r, 'hold', 'Yes, see you Tuesday 10 March at 2 PM.');
  });
});
