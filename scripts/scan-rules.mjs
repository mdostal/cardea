// The rule table of the personal-data scan (scripts/scan.mjs).
//
// Every pattern is written so its own source does not match it (character
// classes, escaped dots), because the scan is strict and has no allowlist: this
// file is scanned like any other tracked file.
//
// Rules, as printed by the scan:
//   email         an address whose domain is not a placeholder
//   url-host      a URL (or bare host) on an IPv4 literal or a private-network name
//   calendar-url  a calendar feed or share URL whose host is not a placeholder
//   token-prefix  a credential with a well-known provider prefix, or a PEM private key
//   operator-token  a CARDEA_OPERATOR_TOKEN line (KEY=value, KEY: value) whose value
//                 looks real: 16 or more token characters and no placeholder word
//   host-path     a path under a user home (home, var-home, Users, tilde-slash) or a
//                 host root from the scrub's prefix table
//   abs-path      a path under the srv or mnt root, or a Windows drive letter
//   invisible-unicode  a literal BiDi control, zero-width format character, or BOM
//                 (use \uXXXX escapes in source and tests instead of raw UTF-8)
//   denylist      an entry of the external denylist (added by scan.mjs)
//
// File rules, judged on the tracked path alone (scan.mjs prints them as path:0):
//   secrets-file  a file named secrets.env
//   db-file       a database file (*.db, instance.db, *.db-wal, *.db-shm, *.sqlite)
//   instance-home a file under a Cardea home layout: an instance/ directory or
//                 receptionists/<slug>/
// A test fixture listed in scripts/scan-fixtures.txt is exempt from the file rules
// (not from the line rules).
//
// Placeholders that pass: example.com, example.org and any .test host, plus the
// other reserved names of RFC 2606 and RFC 6761 (.example, .invalid, localhost).

import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PLACEHOLDER_HOST = /(?:^|\.)(?:example\.(?:com|org|net)|[a-z0-9-]+\.(?:test|example|invalid)|localhost)$/i;

/** True when `host` is a reserved placeholder name. */
export function isPlaceholderHost(host) {
  return PLACEHOLDER_HOST.test(host.replace(/\.$/, ''));
}

// A path root counts only where a path starts: start of line, or after
// whitespace, a quote, a backtick, an opening bracket, `=`, `:` or a file URL.
const ANCHOR = String.raw`(?:^|(?<=[\s'"\x60([{=:])|(?<=file:\/\/))`;

const GENERIC_ROOTS = [
  { rule: 'host-path', source: String.raw`\/[v]ar\/[h]ome\/` },
  { rule: 'host-path', source: String.raw`\/[h]ome\/` },
  { rule: 'host-path', source: String.raw`\/[U]sers\/` },
  { rule: 'host-path', source: String.raw`[~]\/` },
  { rule: 'abs-path', source: String.raw`\/[s]rv\/` },
  { rule: 'abs-path', source: String.raw`\/[m]nt\/` },
  { rule: 'abs-path', source: String.raw`[A-Za-z]:[\\\/](?![\\\/])` },
];

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * Host-root rules from the prefix table of scripts/scrub-host-paths.mjs. The
 * scrub exports `PREFIX_TABLE`, an array of `{ from, to }` (a bare string is
 * accepted too), and `prefixPattern(from)`, the pattern it rewrites with, so the
 * scan and the scrub match the same text. A table without `prefixPattern` falls
 * back to the path-root anchor of the generic rules. Without the script the list
 * is empty and only the generic roots apply.
 */
async function loadHostRootRules() {
  const scrub = new URL('./scrub-host-paths.mjs', import.meta.url);
  if (!existsSync(fileURLToPath(scrub))) return [];
  const { PREFIX_TABLE = [], prefixPattern } = await import(pathToFileURL(fileURLToPath(scrub)).href);
  return PREFIX_TABLE.map((entry) => (typeof entry === 'string' ? entry : entry.from))
    .filter((root) => typeof root === 'string' && root.length > 1)
    .map((root) => ({
      rule: 'host-path',
      pattern: typeof prefixPattern === 'function' ? prefixPattern(root) : new RegExp(`${ANCHOR}${escapeRegExp(root)}`),
    }));
}

const pathRules = [
  ...GENERIC_ROOTS.map(({ rule, source }) => ({ rule, pattern: new RegExp(`${ANCHOR}${source}`) })),
  ...(await loadHostRootRules()),
];

const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})(?![A-Za-z0-9-])/g;

const URL_HOST = /\b[a-z][a-z0-9+.-]*:\/\/(?:[^\s/@]+@)?([^\s/:?#'"\x60<>()[\]{},;]+)/gi;

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const PRIVATE_SUFFIX = /\.(?:ts\.net|local|lan|internal|intranet|corp|home|home\.arpa|localdomain)$/i;
const BARE_TAILNET = /(?<![A-Za-z0-9.-])[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.ts\.net\b/i;
const BARE_PRIVATE_IPV4 =
  /(?<![\d.])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}(?![\d.])/;

/** An IPv4 literal other than loopback, the unspecified address and the documentation ranges. */
function isRealIpv4(host) {
  const octets = IPV4.exec(host);
  if (!octets) return false;
  const [a, b, c] = octets.slice(1).map(Number);
  if (a === 127 || host === '0.0.0.0') return false;
  if ((a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113))
    return false;
  return true;
}

const CALENDAR_SHAPES = [
  /^webcals?:/i,
  /calendar\.google\.com\/calendar\//i,
  /\/owa\/calendar\//i,
  /(?:^|[./])(?:p\d+-)?caldav\.icloud\.com/i,
  /(?:^|[./])p\d+-calendars?\.icloud\.com/i,
  /\/(?:ical|caldav|calendars?)\/[^\s]*(?:private|secret|token|key)/i,
  /\.ics(?:[?#]|$)/i,
];

const URL_TEXT = /\b[a-z][a-z0-9+.-]*:\/\/[^\s'"\x60<>()]+/gi;

function hostOf(url) {
  const match = /^[a-z][a-z0-9+.-]*:\/\/(?:[^\s/@]+@)?([^\s/:?#]+)/i.exec(url);
  return match ? match[1] : '';
}

const TOKEN_PREFIXES = [
  /sk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{20,}/,
  /gh[pousr]_[A-Za-z0-9]{30,}/,
  /github_pat_[A-Za-z0-9_]{30,}/,
  /glpat-[A-Za-z0-9_-]{20,}/,
  /xox[abposr]-[A-Za-z0-9-]{10,}/,
  /xapp-[A-Za-z0-9-]{10,}/,
  /(?:AKIA|ASIA)[0-9A-Z]{16}/,
  /AIza[0-9A-Za-z_-]{35}/,
  /[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/,
  /SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/,
  /npm_[A-Za-z0-9]{36}/,
  /hf_[A-Za-z0-9]{30,}/,
  /gsk_[A-Za-z0-9]{30,}/,
  /xai-[A-Za-z0-9]{30,}/,
  /tskey-[A-Za-z0-9-]{16,}/,
  /(?:AC|SK)[0-9a-f]{32}/,
  /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
].map((pattern) => new RegExp(`(?<![A-Za-z0-9_-])${pattern.source}`));
const PRIVATE_KEY = /-{5}BEGIN [A-Z ]*PRIVATE KEY-{5}/;

// The operator token key, then `=` or `:` (an optional quote around the key), then the value up to a
// quote or whitespace. The value counts when it is made of token characters only, is at least 16 long
// (the real token is 43) and holds no placeholder word; `<token>`, `${TOKEN}`, `tok`, `xxxx` pass.
const OPERATOR_TOKEN = /CARDEA_OPERATOR_TOKE[N]['"]?\s*[=:]\s*['"]?([^\s'"\x60]*)/g;
const TOKEN_VALUE = /^[A-Za-z0-9_+/=.~-]{16,}$/;
const PLACEHOLDER_VALUE = /placeholder|example|changeme|change-me|redacted|dummy|fake|your[_-]?token|^(.)\1*$/i;

/** True when `value` looks like a real operator token rather than a placeholder. */
function isRealTokenValue(value) {
  return TOKEN_VALUE.test(value) && !PLACEHOLDER_VALUE.test(value);
}

const INVISIBLE_UNICODE = /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/;

/** The fixed rules, in print order. Each `test` takes one line and says whether it hits. */
export const RULES = [
  {
    name: 'email',
    test: (line) => [...line.matchAll(EMAIL)].some((match) => !isPlaceholderHost(match[1])),
  },
  {
    name: 'url-host',
    test: (line) =>
      [...line.matchAll(URL_HOST)].some((match) => isRealIpv4(match[1]) || PRIVATE_SUFFIX.test(match[1])) ||
      BARE_TAILNET.test(line) ||
      BARE_PRIVATE_IPV4.test(line),
  },
  {
    name: 'calendar-url',
    test: (line) =>
      [...line.matchAll(URL_TEXT)].some(
        (match) => !isPlaceholderHost(hostOf(match[0])) && CALENDAR_SHAPES.some((shape) => shape.test(match[0])),
      ),
  },
  {
    name: 'token-prefix',
    test: (line) => PRIVATE_KEY.test(line) || TOKEN_PREFIXES.some((pattern) => pattern.test(line)),
  },
  {
    name: 'operator-token',
    test: (line) => [...line.matchAll(OPERATOR_TOKEN)].some((match) => isRealTokenValue(match[1])),
  },
  ...['host-path', 'abs-path'].map((name) => ({
    name,
    test: (line) => pathRules.some(({ rule, pattern }) => rule === name && pattern.test(line)),
  })),
  {
    name: 'invisible-unicode',
    test: (line) => INVISIBLE_UNICODE.test(line),
  },
];

const DB_FILE = /\.(?:db|db-wal|db-shm|db-journal|sqlite3?)$/i;

/**
 * The file rules, in print order. Each `test` takes a tracked path (slash-separated, relative to the
 * repository root) and says whether the file must not be tracked at all, whatever it holds.
 */
export const FILE_RULES = [
  { name: 'secrets-file', test: (path) => /(?:^|\/)secrets\.env$/.test(path) },
  { name: 'db-file', test: (path) => DB_FILE.test(path) },
  { name: 'instance-home', test: (path) => /(?:^|\/)(?:instance\/|receptionists\/[^/]+\/)/.test(path) },
];

/** Only files under this directory may be listed as fixtures exempt from the file rules. */
export const FIXTURE_ROOT = 'test/fixtures/';

/** The denylist rule: a case-insensitive substring match on any entry. Entries are never printed. */
export function denylistRule(entries) {
  const lowered = entries.map((entry) => entry.toLowerCase());
  return {
    name: 'denylist',
    test: (line) => {
      const text = line.toLowerCase();
      return lowered.some((entry) => text.includes(entry));
    },
  };
}
