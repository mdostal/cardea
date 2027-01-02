#!/usr/bin/env node
// The personal-data scan: applies the rules of scan-rules.mjs to every tracked
// file of the repository in the current directory, line by line, and prints
// "path:line rule" for each hit. Exit 0 when clean, 1 on any hit, 2 on a usage
// error, a refused denylist or a refused fixture list. There is no allowlist for
// the line rules and no per-file exception from them.
//
// The file rules judge the tracked path itself: a secrets.env, a database file or
// a file under a Cardea home layout must not be tracked, whatever it holds. They
// print as "path:0 rule". The one exception is a test fixture listed, one exact
// path per line, in the tracked scripts/scan-fixtures.txt; every listed path must
// sit under test/fixtures/, or the scan refuses to run.
//
//   node scripts/scan.mjs [--denylist <file>] [--staged | --root <dir>]
//
// The denylist (CARDEA_SCAN_DENYLIST or --denylist) holds private names, one per
// line (blank lines and # comments are skipped). It must live outside the
// repository, and its entries are never printed: a hit names only the rule and
// the location.
//
// --staged scans the staged content of the files staged for commit (the
// pre-commit hook uses it) instead of the working copy of every tracked file.
// --root <dir> scans every file under <dir> without requiring a git work tree.

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { denylistRule, FILE_RULES, FIXTURE_ROOT, RULES } from './scan-rules.mjs';

function fail(message) {
  process.stderr.write(`scan: ${message}\n`);
  process.exit(2);
}

function git(args, options = {}) {
  return execFileSync('git', args, { maxBuffer: 256 * 1024 * 1024, ...options });
}

let options;
try {
  options = parseArgs({
    options: {
      denylist: { type: 'string' },
      staged: { type: 'boolean', default: false },
      root: { type: 'string' },
    },
    allowPositionals: false,
  }).values;
} catch (error) {
  fail(`${error.message}\nusage: node scripts/scan.mjs [--denylist <file>] [--staged | --root <dir>]`);
}

if (options.staged && options.root !== undefined) {
  fail('--staged and --root cannot be used together');
}

let top;
if (options.root !== undefined) {
  try {
    top = realpathSync(resolve(options.root));
    if (!statSync(top).isDirectory()) fail('root is not a directory');
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error) {
      fail('cannot read the root directory');
    }
    throw error;
  }
} else {
  try {
    top = realpathSync(
      git(['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(),
    );
  } catch {
    fail('not inside a git work tree');
  }
}

function loadDenylist(file) {
  let real;
  try {
    real = realpathSync(resolve(file));
  } catch {
    fail('cannot read the denylist file');
  }
  const inside = relative(top, real);
  if (inside === '' || (!inside.startsWith('..') && !isAbsolute(inside))) {
    fail('the denylist must live outside the repository; refusing to run');
  }
  return readFileSync(real, 'utf8')
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '' && !entry.startsWith('#'));
}

const denylistFile = options.denylist ?? process.env.CARDEA_SCAN_DENYLIST;
const rules = denylistFile ? [...RULES, denylistRule(loadDenylist(denylistFile))] : RULES;

function walkFiles(dir, base = dir) {
  const result = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      result.push(...walkFiles(full, base));
    } else if (entry.isFile()) {
      result.push(relative(base, full).split(sep).join(posix.sep));
    }
  }
  return result.sort();
}

const paths =
  options.root !== undefined
    ? walkFiles(top)
    : git(
        options.staged
          ? ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR']
          : ['ls-files', '-z', '--cached'],
        { cwd: top, encoding: 'utf8' },
      )
        .split('\0')
        .filter(Boolean);

const FIXTURE_LIST = 'scripts/scan-fixtures.txt';

/** The fixtures exempt from the file rules, read from the index copy of the list (empty without one). */
function loadFixtures() {
  if (options.root !== undefined) return new Set();
  let text;
  try {
    text = git(['cat-file', 'blob', `:${FIXTURE_LIST}`], {
      cwd: top,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return new Set();
  }
  const entries = text
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '' && !entry.startsWith('#'));
  for (const entry of entries) {
    if (!entry.startsWith(FIXTURE_ROOT) || entry.split('/').includes('..')) {
      fail(`${FIXTURE_LIST} lists ${entry}, which is not under ${FIXTURE_ROOT}; refusing to run`);
    }
  }
  return new Set(entries);
}

const fixtures = loadFixtures();

/** The content to scan, or null for a missing or binary file. */
function content(path) {
  let bytes;
  try {
    bytes = options.staged
      ? git(['cat-file', 'blob', `:${path}`], { cwd: top, stdio: ['ignore', 'pipe', 'ignore'] })
      : readFileSync(join(top, path));
  } catch {
    return null;
  }
  if (bytes.subarray(0, 8000).includes(0)) return null;
  return bytes.toString('utf8');
}

// The scan does not read its own rule table: that file has to name, in plain text, what the rules look for.
// It is the one file left out, here and nowhere else. The build puts a copy of the table into the program
// (scripts/copy-assets.mjs), so a packed program is scanned too: a file named as the table is left out only
// when it is that table byte for byte, and any other text under that name is scanned like every file.
const SELF = 'scripts/scan-rules.mjs';
const OWN_TABLE = readFileSync(new URL('./scan-rules.mjs', import.meta.url), 'utf8');
const isOwnTable = (path, text) => posix.basename(path) === 'scan-rules.mjs' && text === OWN_TABLE;

let found = 0;
const out = [];
for (const path of paths) {
  if (path === SELF) continue;
  if (!fixtures.has(path)) {
    for (const rule of FILE_RULES) {
      if (rule.test(path)) {
        out.push(`${path}:0 ${rule.name}\n`);
        found++;
      }
    }
  }
  const text = content(path);
  if (text === null || isOwnTable(path, text)) continue;
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    for (const rule of rules) {
      if (rule.test(lines[index])) {
        out.push(`${path}:${index + 1} ${rule.name}\n`);
        found++;
      }
    }
  }
}

process.stdout.write(out.join(''));
process.exitCode = found > 0 ? 1 : 0;
