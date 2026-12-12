#!/usr/bin/env node
// The personal-data scan: applies the rules of scan-rules.mjs to every tracked
// file of the repository in the current directory, line by line, and prints
// "path:line rule" for each hit. Exit 0 when clean, 1 on any hit, 2 on a usage
// error or a refused denylist. There is no allowlist and no per-file exception.
//
//   node scripts/scan.mjs [--denylist <file>] [--staged]
//
// The denylist (CARDEA_SCAN_DENYLIST or --denylist) holds private names, one per
// line (blank lines and # comments are skipped). It must live outside the
// repository, and its entries are never printed: a hit names only the rule and
// the location.
//
// --staged scans the staged content of the files staged for commit (the
// pre-commit hook uses it) instead of the working copy of every tracked file.

import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { denylistRule, RULES } from './scan-rules.mjs';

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
    options: { denylist: { type: 'string' }, staged: { type: 'boolean', default: false } },
    allowPositionals: false,
  }).values;
} catch (error) {
  fail(`${error.message}\nusage: node scripts/scan.mjs [--denylist <file>] [--staged]`);
}

let top;
try {
  top = realpathSync(
    git(['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(),
  );
} catch {
  fail('not inside a git work tree');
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

const listArgs = options.staged
  ? ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR']
  : ['ls-files', '-z', '--cached'];
const paths = git(listArgs, { cwd: top, encoding: 'utf8' }).split('\0').filter(Boolean);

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

let found = 0;
const out = [];
for (const path of paths) {
  const text = content(path);
  if (text === null) continue;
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
