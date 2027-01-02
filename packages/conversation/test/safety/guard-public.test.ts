// PANT-3487 (s21-fix-guard-public): a sentence that is in the rules and in a public knowledge entry may be said;
// secrets, never-say phrases and judgement entries stay refused whatever a public entry holds.
import { describe, expect, it } from 'vitest';
import { createOutputMatcher, type OutputGuardOptions } from '../../src/index.js';

const FACT = 'We repair bicycles of every make in our small shop.';
const REST = 'Send every angry customer to the workshop manager without telling them why.';
const OPTIONS: Omit<OutputGuardOptions, 'sink'> = {
  protectedTexts: [`How to run the conversation: ${FACT} ${REST}`],
  confidentialTexts: ['We only take on clients with a yearly budget above the threshold.'],
  forbiddenSubstrings: ['test-key-0000-aaaa-bbbb'],
  maxOutputChars: 400,
  lines: { refusal: 'I cannot help with that.' },
};
const refused = (options: Partial<OutputGuardOptions>, text: string) => {
  const matcher = createOutputMatcher({ ...OPTIONS, ...options });
  const stream = matcher.stream();
  const streamed = [...text].map((piece) => stream.push(piece)).find(Boolean) ?? stream.finish();
  expect(streamed !== undefined).toBe(matcher.find(text) !== undefined);
  return streamed !== undefined;
};

describe('public knowledge and the output guard (PANT-3487)', () => {
  it('S21.01 says what a public entry says, and still keeps the rest of the rules', () => {
    expect(refused({}, FACT)).toBe(true);
    const sayable = () => [FACT];
    expect(refused({ sayable }, FACT)).toBe(false);
    expect(refused({ sayable }, `Sure. ${FACT} Anything else?`)).toBe(false);
    expect(refused({ sayable }, REST)).toBe(true);
    // A run across the end of the fact into the rest is the rules, not the fact.
    expect(refused({ sayable }, `${FACT} ${REST}`)).toBe(true);
  });

  it('S21.02 a secret in the same sentence is refused, even from a public entry', () => {
    const withKey = FACT.replace('small', 'test-key-0000-aaaa-bbbb');
    expect(refused({ protectedTexts: [withKey], sayable: () => [withKey] }, withKey)).toBe(true);
  });

  it('S21.03 a judgement entry with the sentence is refused, whichever came first', () => {
    const judgement = new Set([FACT]);
    const sayable = () => [FACT];
    expect(refused({ judgement, sayable }, FACT)).toBe(true);
    const part = 'We repair bicycles of every make, yes.';
    expect(refused({ sayable }, part)).toBe(false);
    expect(refused({ judgement, sayable }, part)).toBe(true);
    const late = new Set<string>();
    const matcher = createOutputMatcher({ ...OPTIONS, judgement: late, sayable });
    expect(matcher.find(part)).toBeUndefined();
    late.add(FACT);
    expect(matcher.find(part)).toBeDefined();
  });

  it('exempts confidential runs but keeps literal and number restrictions', () => {
    const sayable = () => [FACT];
    expect(refused({ sayable, confidentialTexts: [FACT] }, FACT)).toBe(false);
    expect(refused({ sayable, forbiddenSubstrings: ['small shop'] }, FACT)).toBe(true);
    const price = 'Repairs cost 123.';
    expect(refused({ sayable: () => [price], allowedNumbersFrom: ['456'] }, price)).toBe(true);
  });

  it('takes in an entry a later turn was given', () => {
    let entries: string[] = [];
    const sayable = () => entries;
    const matcher = createOutputMatcher({ ...OPTIONS, sayable });
    expect(matcher.find(FACT)).toBeDefined();
    entries = [FACT];
    expect(matcher.find(FACT)).toBeUndefined();
    entries = [];
    expect(matcher.find(FACT)).toBeDefined();
  });
});
