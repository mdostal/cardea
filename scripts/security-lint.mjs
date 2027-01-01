#!/usr/bin/env node
// The security lint: applies the rules of security-rules.mjs to every tracked text file of the repository in
// the current directory, line by line. Each rule names a sensitive behaviour (starting a service, reading a key
// file, a shell program in a string, ...). A hit is allowed only in a file that scripts/security-allow.json
// lists for that rule; anywhere else it is printed as "path:line rule" and the run fails. So a sensitive
// behaviour stays in the files that were reviewed for it, and a new place shows up in review.
//
//   node scripts/security-lint.mjs [--report] [--staged | --root <dir>] [--allow <file>] [--today <date>]
//
// Exit 0 when every hit is allowed and the allow list is sound, 1 on a finding or an unsound allow list,
// 2 on a usage error.
//
// --report   prints the counts per rule and per top-level folder, allowed and not, and exits 0 whatever it finds.
// --staged   lints the staged content of the files staged for commit (the pre-commit hook), against the staged
//            allow list, and prints nothing when all is well. Entries of the allow list that match nothing are
//            not reported then: only part of the tree is read.
// --root     lints every file under <dir> without requiring a git work tree (the tests use it).
//
// The allow list (scripts/security-allow.json):
//   { "version": 1, "entries": [ { "path": "...", "rules": ["..."], "reason": "...", "reviewed": "YYYY-MM-DD", "expires": "YYYY-MM-DD" } ] }
// `path` is one file, or a pattern with * (within one folder) and ** (any depth). Every entry needs a reason,
// the date a person or reviewer last read the files for these rules, and an expiry date at most 370 days
// later. The run fails on an entry that is expired, names an unknown rule, matches no tracked file, or lists
// a rule that no longer hits in any file it matches: the list cannot rot.

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { findingsOf, RULE_NAMES, SKIPPED } from './security-rules.mjs';

const USAGE =
  'usage: node scripts/security-lint.mjs [--report] [--staged | --root <dir>] [--allow <file>] [--today <date>]';
const MAX_DAYS = 370;
const MAX_BYTES = 4 * 1024 * 1024;

function fail(message) {
  process.stderr.write(`security-lint: ${message}\n`);
  process.exit(2);
}

const git = (args, options = {}) => execFileSync('git', args, { maxBuffer: 256 * 1024 * 1024, ...options });

/** A path pattern as a regular expression: ** is any depth, * stays inside one folder. */
export function patternOf(path) {
  const source = path
    .split(/(\*\*\/|\*\*|\*)/)
    .map((part) =>
      part === '**/'
        ? '(?:.*/)?'
        : part === '**'
          ? '.*'
          : part === '*'
            ? '[^/]*'
            : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'),
    )
    .join('');
  return new RegExp(`^${source}$`);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const days = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * Reads the allow list. Returns `{ entries, problems }`; each entry gets `matcher` and `at` (its number,
 * from 1). Problems are sentences about the list itself, independent of the tree.
 */
export function readAllowList(text, today) {
  const problems = [];
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { entries: [], problems: [`the allow list is not JSON: ${error.message}`] };
  }
  if (parsed?.version !== 1 || !Array.isArray(parsed.entries))
    return { entries: [], problems: ['the allow list needs "version": 1 and an "entries" array'] };
  const entries = [];
  const seen = new Set();
  for (const [index, entry] of parsed.entries.entries()) {
    const at = index + 1;
    const where = `allow entry ${at} (${typeof entry?.path === 'string' ? entry.path : 'no path'})`;
    const bad = (why) => {
      problems.push(`${where}: ${why}`);
    };
    if (
      typeof entry?.path !== 'string' ||
      entry.path === '' ||
      entry.path.startsWith('/') ||
      entry.path.includes('..')
    ) {
      bad('path must be a path inside the repository');
      continue;
    }
    if (!Array.isArray(entry.rules) || entry.rules.length === 0) {
      bad('rules must list at least one rule');
      continue;
    }
    for (const rule of entry.rules) {
      if (!RULE_NAMES.includes(rule)) bad(`unknown rule ${rule}`);
      if (seen.has(`${entry.path}\n${rule}`)) bad(`${rule} is listed twice for this path`);
      seen.add(`${entry.path}\n${rule}`);
    }
    if (typeof entry.reason !== 'string' || entry.reason.trim().length < 20)
      bad('reason must say, in a sentence, why these files may do this');
    if (!DATE.test(entry.reviewed ?? '') || Number.isNaN(Date.parse(entry.reviewed)))
      bad('reviewed must be a date, YYYY-MM-DD');
    else if (entry.reviewed > today) bad(`reviewed ${entry.reviewed} is in the future`);
    if (!DATE.test(entry.expires ?? '') || Number.isNaN(Date.parse(entry.expires)))
      bad('expires must be a date, YYYY-MM-DD');
    else if (entry.expires <= today) bad(`expired on ${entry.expires}: read the files again and renew the entry`);
    else if (DATE.test(entry.reviewed ?? '') && days(entry.reviewed, entry.expires) > MAX_DAYS)
      bad(`expires more than ${MAX_DAYS} days after it was reviewed`);
    entries.push({ ...entry, at, matcher: patternOf(entry.path) });
  }
  return { entries, problems };
}

/**
 * Judges findings against the allow list. `files` maps a path to its findings (`[{ line, rule }]`); every
 * tracked path is a key, with [] when clean. Returns the findings that are not allowed, and, when `whole` is
 * true (the whole tree was read), the entries that match no file or list a rule that hits nowhere.
 */
export function judge(files, entries, { whole = true } = {}) {
  const refused = [];
  const used = new Map(entries.map((entry) => [entry.at, { files: 0, rules: new Set() }]));
  for (const [path, found] of files) {
    const mine = entries.filter((entry) => entry.matcher.test(path));
    for (const entry of mine) used.get(entry.at).files += 1;
    for (const finding of found) {
      const by = mine.find((entry) => entry.rules.includes(finding.rule));
      if (by) used.get(by.at).rules.add(finding.rule);
      else refused.push({ path, ...finding });
    }
  }
  const stale = [];
  if (whole) {
    for (const entry of entries) {
      const seen = used.get(entry.at);
      if (seen.files === 0) stale.push(`allow entry ${entry.at} (${entry.path}): matches no tracked file`);
      else
        for (const rule of entry.rules)
          if (!seen.rules.has(rule))
            if (![...files].some(([path, found]) => entry.matcher.test(path) && found.some((f) => f.rule === rule)))
              // Another entry for the same files may have taken the hit first; only an entry that is not needed is stale.
              stale.push(`allow entry ${entry.at} (${entry.path}): ${rule} no longer hits there; remove it`);
    }
  }
  return { refused, stale };
}

const isText = (buffer) => !buffer.subarray(0, 8000).includes(0);

function main() {
  let options;
  try {
    options = parseArgs({
      options: {
        report: { type: 'boolean', default: false },
        staged: { type: 'boolean', default: false },
        root: { type: 'string' },
        allow: { type: 'string' },
        today: { type: 'string' },
      },
      allowPositionals: false,
    }).values;
  } catch (error) {
    fail(`${error.message}\n${USAGE}`);
  }
  if (options.staged && options.root !== undefined) fail('--staged and --root cannot be used together');
  const today = options.today ?? new Date().toISOString().slice(0, 10);
  if (!DATE.test(today)) fail('--today must be a date, YYYY-MM-DD');

  let top;
  let paths;
  let read;
  if (options.root !== undefined) {
    try {
      top = realpathSync(resolve(options.root));
      if (!statSync(top).isDirectory()) fail('root is not a directory');
    } catch {
      fail('cannot read the root directory');
    }
    paths = [];
    (function walk(dir) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.isFile()) paths.push(relative(top, path).split(sep).join('/'));
      }
    })(top);
    read = (path) => readFileSync(join(top, path));
  } else {
    try {
      top = realpathSync(
        git(['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(),
      );
    } catch {
      fail('not inside a git work tree');
    }
    const list = options.staged
      ? git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], { cwd: top })
      : git(['ls-files', '-z'], { cwd: top });
    paths = list.toString('utf8').split('\0').filter(Boolean);
    read = options.staged ? (path) => git(['show', `:${path}`], { cwd: top }) : (path) => readFileSync(join(top, path));
  }
  paths.sort();

  const allowFile = options.allow ?? join(top, 'scripts', 'security-allow.json');
  let allowText = '{"version":1,"entries":[]}';
  try {
    allowText =
      options.staged && options.allow === undefined
        ? git(['show', ':scripts/security-allow.json'], { cwd: top, stdio: ['ignore', 'pipe', 'ignore'] }).toString(
            'utf8',
          )
        : readFileSync(allowFile, 'utf8');
  } catch {
    if (options.allow !== undefined) fail(`cannot read the allow list ${options.allow}`);
  }
  const { entries, problems } = readAllowList(allowText, today);

  const files = new Map();
  for (const path of paths) {
    if (SKIPPED.some((skip) => skip.test(path))) continue;
    let buffer;
    try {
      buffer = read(path);
    } catch {
      continue; // A tracked file that is gone from the working copy, or a submodule.
    }
    if (buffer.length > MAX_BYTES || !isText(buffer)) continue;
    files.set(path, findingsOf(buffer.toString('utf8')));
  }
  const { refused, stale } = judge(files, entries, { whole: !options.staged });

  if (options.report) {
    const top1 = (path) => (path.includes('/') ? path.split('/')[0] : '(top level)');
    const rows = new Map(
      RULE_NAMES.map((rule) => [rule, { lines: 0, files: new Set(), refusedLines: 0, refusedFiles: new Set() }]),
    );
    const folders = new Map();
    const refusedKey = new Set(refused.map((one) => `${one.path}\n${one.line}\n${one.rule}`));
    for (const [path, found] of files) {
      for (const finding of found) {
        const row = rows.get(finding.rule);
        row.lines += 1;
        row.files.add(path);
        const folder = folders.get(top1(path)) ?? { files: new Set(), refusedFiles: new Set() };
        folder.files.add(path);
        if (refusedKey.has(`${path}\n${finding.line}\n${finding.rule}`)) {
          row.refusedLines += 1;
          row.refusedFiles.add(path);
          folder.refusedFiles.add(path);
        }
        folders.set(top1(path), folder);
      }
    }
    const all = new Set();
    const allRefused = new Set();
    console.log('security-lint report');
    console.log(`files read: ${files.size}; allow entries: ${entries.length}`);
    console.log('');
    console.log('rule                 files  lines  files not allowed  lines not allowed');
    for (const [rule, row] of rows) {
      for (const path of row.files) all.add(path);
      for (const path of row.refusedFiles) allRefused.add(path);
      console.log(
        `${rule.padEnd(20)} ${String(row.files.size).padStart(5)}  ${String(row.lines).padStart(5)}  ${String(row.refusedFiles.size).padStart(17)}  ${String(row.refusedLines).padStart(17)}`,
      );
    }
    console.log(
      `${'any rule'.padEnd(20)} ${String(all.size).padStart(5)}  ${''.padStart(5)}  ${String(allRefused.size).padStart(17)}`,
    );
    console.log('');
    console.log('top-level folder     files with a hit  files not allowed');
    for (const [folder, row] of [...folders].sort((a, b) => b[1].files.size - a[1].files.size))
      console.log(
        `${folder.padEnd(20)} ${String(row.files.size).padStart(16)}  ${String(row.refusedFiles.size).padStart(17)}`,
      );
    if (problems.length + stale.length > 0) {
      console.log('');
      for (const line of [...problems, ...stale]) console.log(`allow list: ${line}`);
    }
    return 0;
  }

  for (const line of [...problems, ...stale]) process.stderr.write(`security-lint: ${line}\n`);
  for (const one of refused) console.log(`${one.path}:${one.line} ${one.rule}`);
  if (refused.length > 0)
    process.stderr.write(
      `security-lint: ${refused.length} hit(s) outside the allow list. Move the behaviour into a file that is listed for it, or add the file to scripts/security-allow.json with a reason and have it reviewed.\n`,
    );
  if (refused.length + problems.length + stale.length > 0) return 1;
  // The commit hook says nothing when there is nothing to say.
  if (!options.staged) console.log(`security-lint: ok (${files.size} files, ${entries.length} allow entries)`);
  return 0;
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(new URL(import.meta.url).pathname)) {
  process.exit(main());
}
