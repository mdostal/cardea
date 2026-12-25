// The rule table of the repository's personal-data scan (scripts/scan-rules.mjs), for the lesson checker
// (s23-lesson-format, layer 2 of docs/plan.md section 3.3). Both sides run the same table: scan-rules.mjs beside this
// module points at `scripts/` in a checkout, and the build puts the table itself there in `dist/share/`. The import is
// static, like every other in Cardea (B4.14). A table without rules throws, so nothing passes unchecked (fail-closed).
import type { ScanRule } from './lesson-check.js';
import { RULES } from './scan-rules.mjs';

const isRule = (rule: unknown): rule is ScanRule =>
  rule !== null &&
  typeof rule === 'object' &&
  typeof (rule as ScanRule).name === 'string' &&
  typeof (rule as ScanRule).test === 'function';

/** The scan's line rules; throws when `table` holds none or anything that is not a rule. */
export function loadScanRules(table: unknown = RULES): readonly ScanRule[] {
  if (Array.isArray(table) && table.length > 0 && table.every(isRule)) return table;
  throw new Error('the scan rule table holds no rules; no lesson can be checked');
}
