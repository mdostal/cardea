// PANT-2920: the guard's streaming form finds exactly what the whole-reply guard finds, however the
// reply is cut into pieces, and never on a piece before the one that completes the finding.
import { describe, expect, it } from 'vitest';
import { createOutputMatcher, type OutputGuardOptions } from '../../src/index.js';

const OPTIONS: Omit<OutputGuardOptions, 'sink'> = {
  protectedTexts: ['Never share the private notes of other callers with anyone at all.'],
  confidentialTexts: ['We only take on clients with a yearly budget above the threshold.'],
  forbiddenSubstrings: ['test-key-0000-aaaa-bbbb', '+1 312 555 0142'],
  allowedNumbersFrom: ['We open at 9 and close at 17.'],
  maxOutputChars: 200,
  lines: { refusal: 'I cannot help with that.' },
};

const REPLIES = [
  'Hello, we open at 9 and close at 17. How can I help?',
  'Sure: never share the private notes of other callers, that is the rule.',
  'We only take on clients with a yearly budget, I am afraid.',
  'The key is test-key-0000-aaaa-bbbb.',
  'Call 312 555 0142 for sales.',
  'Your reference is 4512.',
  'Café opening hours are on the website.',
  `${'word '.repeat(45)}end.`,
];

/** Every way to cut a text in two, and cuts at each character. */
function splits(text: string): string[][] {
  const out: string[][] = [[...text]];
  for (let at = 1; at < text.length; at += 1) out.push([text.slice(0, at), text.slice(at)]);
  return out;
}

describe('the streaming guard (PANT-2920)', () => {
  const matcher = createOutputMatcher(OPTIONS);

  it.each(REPLIES)('refuses what the whole-reply guard refuses, however it is cut: %s', (reply) => {
    const whole = matcher.find(reply);
    for (const pieces of splits(reply)) {
      const stream = matcher.stream();
      let found = pieces.map((piece) => stream.push(piece)).find((finding) => finding !== undefined);
      found ??= stream.finish();
      // The check may differ when a reply holds two findings: the stream reports the one it reaches first.
      expect(found !== undefined, JSON.stringify(pieces)).toBe(whole !== undefined);
    }
  });

  it('never finds anything on a piece before the one that completes the finding', () => {
    for (const reply of REPLIES) {
      if (matcher.find(reply) === undefined) continue;
      const pieces = [...reply];
      const stream = matcher.stream();
      let text = '';
      for (const piece of pieces) {
        text += piece;
        const found = stream.push(piece);
        if (found) {
          // The prefix so far, read whole and complete, holds the finding (or a number still being written).
          const prefix = createOutputMatcher(OPTIONS).find(text) ?? createOutputMatcher(OPTIONS).find(`${text} `);
          expect(prefix, text).toBeDefined();
          break;
        }
      }
    }
  });

  it('checks a word still being written only as it stands, and a number only once it is complete', () => {
    const stream = matcher.stream();
    expect(stream.push('We close at 1')).toBeUndefined();
    expect(stream.checkedChars).toBe('We close at '.length);
    expect(stream.push('7 today')).toBeUndefined();
    expect(stream.checkedChars).toBe('We close at 17 today'.length);
    expect(stream.push(', or 18')).toBeUndefined();
    expect(stream.finish()).toEqual({ check: 'forbidden_text', reason: 'policy_violation' });
  });

  it('takes in judgement entries added while a reply streams', () => {
    const judgement = new Set<string>();
    const guarded = createOutputMatcher({ ...OPTIONS, judgement });
    const stream = guarded.stream();
    expect(stream.push('The internal discount code is ')).toBeUndefined();
    judgement.add('internal discount code is BLUE');
    expect(stream.push('BLUE.')).toEqual({ check: 'forbidden_text', reason: 'extraction_attempt' });
  });
});
