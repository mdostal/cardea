// The scrub check for Meet page fixtures (PANT-2802): what a file under
// apps/receptionist/test/fixtures/meet/ must and must not hold. It reads the raw text, so it needs no
// DOM. The personal-data scan (scripts/scan.mjs) still runs over the same files, with the operator's
// denylist when one is set; this check adds what is specific to a recorded page: no code, no media, no
// URL (avatars are URLs), no meeting code, no phone number or long id, and only placeholder names
// where the page marks a name.

import { readFileSync } from 'node:fs';
import policy from './capture.js';

const table = JSON.parse(readFileSync(new URL('./states.json', import.meta.url), 'utf8'));

export const STATES = table.states;
export const FIXTURE_IDS = STATES.flatMap((state) => state.fixtures);
if (JSON.stringify(policy.states) !== JSON.stringify(FIXTURE_IDS)) throw new Error('Capture states out of sync');
export const FIXTURE_DIR = 'apps/receptionist/test/fixtures/meet';
export const PROVENANCES = ['recorded', 'synthetic'];

const HEADER = /^<!-- cardea-meet-fixture (\{.*\}) -->\r?\n/;
const NAMES = new Set(table.placeholderNames);
const isPlaceholderName = (name) => NAMES.has(name.trim());

const FORBIDDEN = [
  ['code', /<\s*(?:script|style|link|iframe|object|embed|base|meta\s+http-equiv)\b/i],
  ['media', /<\s*(?:video|audio|canvas|source|track)\b/i],
  ['handler', /\son[a-z]+\s*=/i],
  ['url-attribute', /\s(?:src|srcset|href|action|poster|background|jsdata|jsaction)\s*=/i],
  ['url', /(?:\b[a-z][a-z0-9+.-]*:)?\/\/[a-z0-9]/i],
  ['css-url', /url\s*\(/i],
  ['data-uri', /\bdata:[a-z]+\//i],
  ['avatar-host', /googleusercontent|ggpht|gstatic|lh\d\.google/i],
  ['long-number', /\d{7,}/],
  ['phone', /\d(?:[ ().#-]*\d){9,}/],
  ['opaque-id', /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}(?![A-Za-z0-9_-])/],
];
const CODE = /\b[a-z]{3}-[a-z]{4}-[a-z]{3}\b/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;
const STYLE = /\sstyle\s*=\s*"([^"]*)"/gi;
const NAME_LABEL =
  /aria-label="(?:Admit|Deny entry to|Deny|Remove|Mute|Pin|Unpin|More options for|More actions for|View)\s+([^"]+?)(?:['’]s\b[^"]*)?"/g;
const SPEAKER = /<[^>]*\b(?:class="[^"]*\bNWpY1d\b[^"]*"|data-speaker-name\b)[^>]*>([^<]*)</g;
const NAME_ATTRIBUTE = /data-(?:self|speaker|participant|sender)-name="([^"]*)"/g;

/**
 * The findings for one fixture file: `{ line, rule }` (line 0 for the file as a whole). `dir` is the
 * directory the file sits in (`recorded` or `synthetic`), `id` its name without `.html`.
 */
export function checkFixture(text, { id, dir }) {
  const findings = [];
  const add = (line, rule) => findings.push({ line, rule });
  const header = HEADER.exec(text);
  let meta;
  try {
    meta = header ? JSON.parse(header[1]) : undefined;
  } catch {
    meta = undefined;
  }
  if (!meta) add(1, 'header');
  else {
    if (meta.state !== id || !FIXTURE_IDS.includes(id)) add(1, 'header-state');
    if (!PROVENANCES.includes(meta.provenance) || meta.provenance !== dir) add(1, 'header-provenance');
    if (meta.provenance === 'recorded' && !/^\d{4}-\d{2}-\d{2}$/.test(meta.captured ?? '')) add(1, 'header-captured');
  }
  const expected =
    dir === 'recorded'
      ? { state: id, provenance: dir, captured: meta?.captured, tool: 2 }
      : { state: id, provenance: dir, note: 'hand-written from the selectors meet-page.ts assumes; not a recording' };
  if (!header || header[1] !== JSON.stringify(expected) || !policy.reduced(text.slice(header[0].length)))
    add(1, 'reduced-format');
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    const at = index + 1;
    for (const [rule, pattern] of FORBIDDEN) if (pattern.test(line)) add(at, rule);
    if (line.match(CODE)) add(at, 'meeting-code');
    if (line.match(EMAIL)) add(at, 'email');
    for (const match of line.matchAll(STYLE)) {
      if (!/^(?:display:none|visibility:hidden)$/.test(match[1])) add(at, 'style');
    }
    for (const match of line.matchAll(NAME_LABEL)) if (!isPlaceholderName(match[1])) add(at, 'name');
    for (const match of line.matchAll(NAME_ATTRIBUTE)) if (match[1] && !isPlaceholderName(match[1])) add(at, 'name');
  });
  // A speaker element may span lines (the capture breaks lines inside tags).
  for (const match of text.matchAll(SPEAKER)) {
    if (match[1].trim() && !isPlaceholderName(match[1])) {
      add(text.slice(0, match.index).split('\n').length, 'name');
    }
  }
  return findings;
}
