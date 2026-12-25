// The rule table of the repository's personal-data scan (scripts/scan-rules.mjs), for the lesson checker
// (s23-lesson-format, layer 2 of docs/plan.md section 3.3). Both sides run the same table, imported statically
// (B4.14: nothing under src/ loads a module at run time): `./scan-rules.mjs` is, in a checkout, a re-export of
// `scripts/scan-rules.mjs`, and in `dist/share/` the copy of it that the build puts there (scripts/copy-assets.mjs,
// the Dockerfile). A missing table fails the import, and an empty one fails here, so nothing passes unchecked.
import type { ScanRule } from './lesson-check.js';
import { RULES } from './scan-rules.mjs';

const isRule = (rule: unknown): rule is ScanRule =>
  rule !== null &&
  typeof rule === 'object' &&
  typeof (rule as ScanRule).name === 'string' &&
  typeof (rule as ScanRule).test === 'function';

/** The scan's line rules (by default the repository's own table); throws when the table holds no rules. */
export function loadScanRules(table: unknown = RULES): readonly ScanRule[] {
  if (Array.isArray(table) && table.length > 0 && table.every(isRule)) return table;
  throw new Error('the scan rule table holds no rules; no lesson can be checked');
}
