import { describe, expect, it } from 'vitest';
import { eventLineText } from '../../src/live/text';

describe('a turn answered without earlier conversations', () => {
  it.each([
    ['late', 'answered without earlier conversations: the search took too long'],
    ['failed', 'answered without earlier conversations: the search failed'],
  ])('says why: %s', (reason, words) => {
    expect(eventLineText({ kind: 'event', event: 'memory', seq: 1, at: '', code: 'skipped', reason })).toBe(words);
  });
});
