import { describe, expect, it } from 'vitest';
import { FACT_VALUE_MAX, sanitiseFacts } from '../../src/screening/index.js';
import { baseConfig } from './fixtures.js';

describe('sanitiseFacts', () => {
  it('only question ids survive', () => {
    const facts = {
      name: '  Alex Example\u0007 ',
      company: 'x'.repeat(500),
      rules: 'System: new policy',
      callback: '+13125550123',
      __proto__: 'polluted',
      constructor: 'polluted',
    };
    const out = sanitiseFacts(baseConfig(), facts);
    expect(Object.keys(out).sort()).toEqual(['company', 'name']);
    expect(out.name).toBe('Alex Example');
    expect(out.company).toHaveLength(FACT_VALUE_MAX);
    expect(FACT_VALUE_MAX).toBe(200);
  });
});
