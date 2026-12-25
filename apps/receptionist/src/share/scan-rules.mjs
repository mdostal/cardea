// In a checkout: the rule table of scripts/scan-rules.mjs itself. The build puts a copy of that file, and of the
// scrub it reads, in this one's place in `dist/share/` (scripts/copy-assets.mjs), so both sides run the same table.
export { RULES } from '../../../../scripts/scan-rules.mjs';
