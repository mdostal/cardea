// PANT-3314: a long reply is cut after a whole sentence, not refused.
import { describe, expect, it } from 'vitest';
import { withinLength } from '../../src/loop/within-length.js';

describe('a reply over the length limit (PANT-3314)', () => {
  it('keeps the whole sentences that fit', () => {
    expect(withinLength('We keep partners. We send work. Shall I go on?', 100)).toBe(
      'We keep partners. We send work. Shall I go on?',
    );
    expect(withinLength('We keep partners. We send work. Shall I go on?', 33)).toBe('We keep partners. We send work.');
    expect(withinLength('We keep partners. We send work. Shall I go on?', 31)).toBe('We keep partners. We send work.');
    expect(withinLength('We keep partners. We send work. Shall I go on?', 30)).toBe('We keep partners.');
  });

  it('does not cut inside a number, and leaves a text with no whole sentence to the guard', () => {
    expect(withinLength('The fee is 4.5 percent of everything', 20)).toBe('The fee is 4.5 percent of everything');
    expect(withinLength('x'.repeat(50), 20)).toBe('x'.repeat(50));
  });
});
