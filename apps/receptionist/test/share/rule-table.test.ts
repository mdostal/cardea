// The checker's rule table is the repository's own (s23-lesson-format, S23.8).
import { describe, expect, it } from 'vitest';
import { RULES } from '../../../../scripts/scan-rules.mjs';
import { loadScanRules } from '../../src/share/rule-table.js';

describe('loadScanRules', () => {
  it('returns the rules of scripts/scan-rules.mjs in a checkout', () => {
    const rules = loadScanRules();
    expect(rules.map((r) => r.name)).toEqual(RULES.map((r: { name: string }) => r.name));
    expect(rules.map((r) => r.name)).toEqual(
      expect.arrayContaining(['email', 'url-host', 'calendar-url', 'token-prefix', 'host-path', 'abs-path']),
    );
  });

  it('fails on an empty or malformed table, so nothing can pass unchecked', () => {
    expect(() => loadScanRules([])).toThrow(/rule table/);
    expect(() => loadScanRules(null)).toThrow(/rule table/);
    expect(() => loadScanRules([{ name: 'x' }])).toThrow(/rule table/);
  });
});
