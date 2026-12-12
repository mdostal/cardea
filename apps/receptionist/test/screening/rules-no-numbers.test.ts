import { describe, expect, it } from 'vitest';
import { createScreeningRulesProvider, numbersOf } from '../../src/screening/index.js';
import { baseConfig, FICTIONAL_E164 } from './fixtures.js';

describe('rules and numbers', () => {
  it('the model never sees a number', () => {
    const config = baseConfig();
    expect(numbersOf(config).get('studio-desk')).toBe(FICTIONAL_E164);

    const text = createScreeningRulesProvider(config).rules().text;
    const digits = FICTIONAL_E164.replace(/\D/g, '');
    expect(text).not.toContain(FICTIONAL_E164);
    for (let start = 0; start + 4 <= digits.length; start++) {
      expect(text).not.toContain(digits.slice(start, start + 4));
    }
    // No run of three digits at all: the only digits are the rules version.
    expect(text.replace(/Rules version: \S+/, '')).not.toMatch(/\d{3}/);
    expect(text).toContain('- studio-desk: Studio desk');
  });
});
