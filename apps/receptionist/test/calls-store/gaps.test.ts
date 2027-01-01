// PANT-4301: a stretch in which nothing was heard, as the notes and the call say it.
import { describe, expect, it } from 'vitest';
import { gapClock, gapsText, stillUnheard } from '../../src/calls/gaps.js';

const at = gapClock('2026-12-29T10:00:00.000Z', 'UTC');
const MINUTE = 60_000;

describe('what the notes say of a stretch in which nothing was heard', () => {
  it('names the times on the clock, or the end', () => {
    expect(gapsText([{ fromMs: 4 * MINUTE, toMs: 9 * MINUTE, why: 'not_heard' }], at)).toBe(
      'Nothing heard from 10:04 to 10:09.',
    );
    expect(gapsText([{ fromMs: 4 * MINUTE, toMs: null, why: 'not_heard' }], at)).toBe(
      'Nothing heard from 10:04 to the end.',
    );
  });

  it('says where the words come from when the meeting service had them', () => {
    const gaps = [
      { fromMs: 4 * MINUTE, toMs: 9 * MINUTE, why: 'not_heard' as const },
      { fromMs: 12 * MINUTE, toMs: 14 * MINUTE, why: 'connection' as const },
    ];
    expect(gapsText(gaps, at)).toContain('What was said then is missing.');
    const filled = gapsText(gaps, at, { service: 'Google Meet', whole: false });
    expect(filled).toMatch(/^Nothing heard from 10:04 to 10:09\. Cardea was out of the meeting from minute 1\d to/);
    expect(filled).toMatch(/minute 1\d\. What was said then is from Google Meet's own transcript\.$/);
    expect(filled).not.toContain('missing');
  });

  it('is still going on only while the last stretch has no end', () => {
    expect(stillUnheard([])).toBe(false);
    expect(stillUnheard([{ since: 1, until: 2 }])).toBe(false);
    expect(stillUnheard([{ since: 1, until: 2 }, { since: 3 }])).toBe(true);
  });
});
