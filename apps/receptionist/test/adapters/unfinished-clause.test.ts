import { describe, expect, it } from 'vitest';
import { unfinishedClause } from '../../src/adapters/unfinished-clause.js';

describe('unfinished clause (PANT-4924)', () => {
  it('a sentence stopped on a joining word, preposition, article or filler waits for the rest', () => {
    for (const text of [
      'We looked at it, but',
      'Tuesday or',
      'I was thinking that',
      'the one which',
      'I want to talk with',
      'a quote for',
      'the price of',
      "it's in",
      'Call me on',
      'We need the',
      'I want a',
      'It was an',
      'So we, um',
      'Uh...',
      "It's, like,",
      'We just, you know,',
      'It is about',
    ])
      expect(unfinishedClause(text), text).toBe(true);
  });

  it('a whole sentence does not wait', () => {
    for (const text of [
      'Yes.',
      'No, just me.',
      'I would like a quote.',
      'Can you call me back tomorrow?',
      'Nobody else is coming.',
      'Banana',
    ])
      expect(unfinishedClause(text), text).toBe(false);
  });
});
