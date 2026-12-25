// The checker's rule table is the repository's own (s23-lesson-format, S23.8).
import { describe, expect, it } from 'vitest';
import { RULES } from '../../../../scripts/scan-rules.mjs';
import { loadScanRules } from '../../src/share/scan-rules.js';

describe('loadScanRules', () => {
  it('loads the rules of scripts/scan-rules.mjs in a checkout', async () => {
    const rules = await loadScanRules();
    expect(rules.map((r) => r.name)).toEqual(RULES.map((r: { name: string }) => r.name));
    expect(rules.map((r) => r.name)).toEqual(
      expect.arrayContaining(['email', 'url-host', 'calendar-url', 'token-prefix', 'host-path', 'abs-path']),
    );
  });

  it('fails when no rule table is found, so nothing can pass unchecked', async () => {
    await expect(loadScanRules([new URL('./no-such-rules.mjs', import.meta.url)])).rejects.toThrow(/rule table/);
  });
});
