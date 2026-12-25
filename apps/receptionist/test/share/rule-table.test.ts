// The checker's rule table is the repository's own (s23-lesson-format, S23.8).
import { describe, expect, it } from 'vitest';
import { RULES } from '../../../../scripts/scan-rules.mjs';
import { loadScanRules } from '../../src/share/rule-table.js';

describe('loadScanRules', () => {
  it('loads the rules of scripts/scan-rules.mjs in a checkout', () => {
    const rules = loadScanRules();
    expect(rules.map((r) => r.name)).toEqual(RULES.map((r: { name: string }) => r.name));
    expect(rules.map((r) => r.name)).toEqual(
      expect.arrayContaining(['email', 'url-host', 'calendar-url', 'token-prefix', 'host-path', 'abs-path']),
    );
  });

  it('fails on a table without rules, so nothing can pass unchecked', () => {
    for (const table of [null, [], [{ name: 'email' }], {}]) expect(() => loadScanRules(table)).toThrow(/rule table/);
  });
});
