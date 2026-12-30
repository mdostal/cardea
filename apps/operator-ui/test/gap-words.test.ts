// PANT-4301 and PANT-4312 on one page: what a call says of a stretch that is missing, and of one the service had.
import { expect, it } from 'vitest';
import { gapWords } from '../src/records/plain.js';

const START = '2026-12-29T10:00:00.000Z';
const FILLED = "What was said then is from the meeting service's own transcript.";

it('says when nothing was heard, and that the words of that time are from the service when they are', () => {
  const deaf = { from_ms: 240_000, to_ms: 540_000, why: 'not_heard' as const };
  expect(gapWords(deaf, START)).toMatch(/^Nothing heard from \d\d:04 to \d\d:09\.$/);
  expect(gapWords({ ...deaf, to_ms: null }, START)).toMatch(/to the end\.$/);
  expect(gapWords(deaf, START, true)).toMatch(/^Nothing heard from \d\d:04 to \d\d:09\. /);
  expect(gapWords(deaf, START, true)).toContain(FILLED);
  expect(gapWords({ ...deaf, why: 'connection' }, START, true)).toContain(FILLED);
});
