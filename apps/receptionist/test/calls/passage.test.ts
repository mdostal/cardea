import { describe, expect, it } from 'vitest';
import { passageAbout } from '../../src/calls/passage.js';

const line = (n: number) => `Caller: filler number ${n} about nothing at all.`;
const long = [
  ...Array.from({ length: 40 }, (_, n) => line(n)),
  'Caller: When are you delivering the walnut desk?',
  'Assistant: It was moved to 24 March.',
  ...Array.from({ length: 40 }, (_, n) => line(n + 40)),
].join('\n');

describe('the passage cut out of a long conversation', () => {
  it('is everything when it fits', () => {
    expect(passageAbout('Caller: Hello.', 'desk', 100)).toBe('Caller: Hello.');
  });

  it('is whole lines around the best match, the answer with the question', () => {
    const passage = passageAbout(long, 'is my walnut desk delivered yet', 300);
    expect(passage.length).toBeLessThanOrEqual(300);
    expect(passage).toContain('walnut desk?\nAssistant: It was moved to 24 March.');
    for (const part of passage.split('\n')) expect(long.split('\n')).toContain(part);
  });

  it('starts at the beginning when no line has a word of the question', () => {
    expect(passageAbout(long, 'zirconquartz', 120)).toBe(`${line(0)}\n${line(1)}`);
  });

  it('is the part around the word when one line alone is too long', () => {
    const passage = passageAbout(`Caller: ${'so '.repeat(400)}the desk ${'and '.repeat(400)}`, 'desk', 200);
    expect(passage.length).toBeLessThanOrEqual(200);
    expect(passage).toContain('the desk');
  });
});
