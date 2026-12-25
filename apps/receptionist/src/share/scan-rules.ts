// The rule table of the repository's personal-data scan (scripts/scan-rules.mjs), for the lesson checker
// (s23-lesson-format, layer 2 of docs/plan.md section 3.3). Both sides run the same table: the build copies the scan
// rules beside this module into `dist/share/` (scripts/copy-assets.mjs, the Dockerfile), and a checkout reads them
// from `scripts/`. No table means the checker cannot run, so nothing passes unchecked (fail-closed).
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ScanRule } from './lesson-check.js';

/** Where the table is looked for, in order: the copy shipped beside this module, then the checkout's `scripts/`. */
export const SCAN_RULE_PLACES: readonly URL[] = [
  new URL('./scan-rules.mjs', import.meta.url),
  new URL('../../../../scripts/scan-rules.mjs', import.meta.url),
];

const isRule = (rule: unknown): rule is ScanRule =>
  rule !== null &&
  typeof rule === 'object' &&
  typeof (rule as ScanRule).name === 'string' &&
  typeof (rule as ScanRule).test === 'function';

/** The scan's line rules, from the first place that holds them; throws when none does. */
export async function loadScanRules(places: readonly URL[] = SCAN_RULE_PLACES): Promise<readonly ScanRule[]> {
  for (const place of places) {
    if (!existsSync(fileURLToPath(place))) continue;
    const { RULES } = (await import(place.href)) as { RULES?: unknown };
    if (Array.isArray(RULES) && RULES.length > 0 && RULES.every(isRule)) return RULES;
    throw new Error('the scan rule table holds no rules');
  }
  throw new Error('the scan rule table (scan-rules.mjs) was not found; no lesson can be checked');
}
