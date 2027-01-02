#!/usr/bin/env node
// The security lint: applies the rules of security-rules.mjs to every tracked text file of the repository in
// the current directory, line by line. Each rule names a sensitive behaviour (starting a service, reading a key
// file, a shell program in a string, ...). A hit is allowed only in a file that scripts/security-allow.json
// lists for that rule; anywhere else it is printed as "path:line rule" and the run fails. So a sensitive
// behaviour stays in the files that were reviewed for it, and a new place shows up in review.
//
//   node scripts/security-lint.mjs [--report] [--staged | --root <dir>] [--allow <file>] [--today <date>]
//   node scripts/security-lint.mjs --archive [<commit>] [--report]
//   node scripts/security-lint.mjs --archive --root <dir> [--report]
//
// Exit 0 when every hit is allowed and the allow list is sound, 1 on a finding or an unsound allow list,
// 2 on a usage error.
//
// --archive  is a second check with other rules and NO allow list: the gate rules of security-rules.mjs, applied
//            to exactly the files `git archive <commit>` exports (HEAD without a commit). That is what a release is
//            packed from and what GitHub packs as the download zip of a branch (the compiled program a signed
//            release archive adds is not read). Four of the rules may have listed lines, see below. Every file is
//            read, binary ones and lockfiles too, and every hit is printed as "path:line rule". With --root
//            it reads an unpacked archive in <dir> instead, for the check of a zip that was really downloaded.
//            It reads committed content: a change that is not committed yet is not seen.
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
//
// The listed lines (scripts/security-listed.json, beside this file):
//   { "version": 1, "lines": [ { "path": "...", "rule": "...", "text": "...", "reason": "...", "reviewed": "YYYY-MM-DD" } ] }
// Four gate rules read words that an honest program may need, above all the patterns that look for an attack.
// Such a line is named here with its whole text and its reason. It is then printed as listed, with the reason, on
// every archive check, so a reader sees it. Any change of the line makes it a hit again. The other six gate
// rules cannot be listed, and a listed line that is no longer in its file fails the run.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import {
  findingsOf,
  GATE_RULE_NAMES,
  gateFindingsOf,
  LISTABLE_RULE_NAMES,
  RULE_NAMES,
  SKIPPED,
} from './security-rules.mjs';

const USAGE =
  'usage: node scripts/security-lint.mjs [--report] [--staged | --root <dir>] [--allow <file>] [--today <date>]\n' +
  '       node scripts/security-lint.mjs --archive [<commit> | --root <dir>] [--report]';
// The lint does not read its own rule table: that file has to name, in plain text, everything the rules look
// for. It is the one file left out, here and nowhere else, and it is not part of a download archive.
export const SELF = ['scripts/security-rules.mjs'];
const MAX_DAYS = 370;
const MAX_BYTES = 4 * 1024 * 1024;

function fail(message) {
  process.stderr.write(`security-lint: ${message}\n`);
  process.exit(2);
}

const ALL_RULE_NAMES = [...RULE_NAMES, ...GATE_RULE_NAMES];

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
      if (!ALL_RULE_NAMES.includes(rule)) bad(`unknown rule ${rule}`);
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

/** The listed lines and the problems of the list itself. */
export function readListedLines(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { lines: [], problems: [`the listed lines are not JSON: ${error.message}`] };
  }
  if (parsed?.version !== 1 || !Array.isArray(parsed.lines))
    return { lines: [], problems: ['the listed lines need "version": 1 and a "lines" array'] };
  const problems = [];
  for (const [index, one] of parsed.lines.entries()) {
    const bad = (why) => problems.push(`listed line ${index + 1} (${one?.path ?? 'no path'}): ${why}`);
    if (typeof one?.path !== 'string' || one.path === '' || one.path.includes('*')) bad('path must be one file');
    if (!LISTABLE_RULE_NAMES.includes(one?.rule)) bad(`${one?.rule} cannot be listed`);
    if (typeof one?.text !== 'string' || one.text.trim() === '' || one.text !== one.text.trim())
      bad('text must be the whole line without the spaces around it');
    if (typeof one?.reason !== 'string' || one.reason.trim().length < 20)
      bad('reason must say, in a sentence, why the line stays');
    if (!DATE.test(one?.reviewed ?? '')) bad('reviewed must be a date, YYYY-MM-DD');
  }
  return { lines: problems.length === 0 ? parsed.lines : [], problems };
}

/** The findings of one file, apart: those no listed line names, and those one does, with its reason. */
export function apartListed(path, text, findings, listed, used = new Set()) {
  const mine = listed.filter((one) => one.path === path);
  if (mine.length === 0) return { found: findings, listed: [] };
  const lines = text.split('\n');
  const found = [];
  const named = [];
  for (const finding of findings) {
    const by = mine.find((one) => one.rule === finding.rule && one.text === lines[finding.line - 1].trim());
    if (by === undefined) found.push(finding);
    else {
      used.add(by);
      named.push({ ...finding, reason: by.reason });
    }
  }
  return { found, listed: named };
}

/** The listed lines beside this file. Without the file no line is listed, so every match is a hit. */
function listedLines() {
  const file = new URL('security-listed.json', import.meta.url);
  return existsSync(file) ? readListedLines(readFileSync(file, 'utf8')) : { lines: [], problems: [] };
}

const isText = (buffer) => !buffer.subarray(0, 8000).includes(0);

/** The paths `git archive HEAD` exports from the repository at `top`: what a download holds. */
function archivedPaths(top) {
  try {
    const tar = git(['archive', '--format=tar', 'HEAD'], { cwd: top, stdio: ['ignore', 'pipe', 'ignore'] });
    return execFileSync('tar', ['-t'], { input: tar, maxBuffer: 256 * 1024 * 1024 })
      .toString('utf8')
      .split('\n')
      .filter((path) => path !== '' && !path.endsWith('/'));
  } catch {
    // A repository with no commit yet has no archive.
    return [];
  }
}

/**
 * Problems for allow entries that list a gate rule and match a path of the download archive. A gate rule may
 * be allowed only where the archive leaves the file out (tests, fixtures, planning records, tooling).
 */
export function gateEntriesInArchive(entries, archived) {
  const problems = [];
  for (const entry of entries) {
    const gate = entry.rules.filter((rule) => GATE_RULE_NAMES.includes(rule));
    if (gate.length === 0) continue;
    const inside = archived.find((path) => entry.matcher.test(path));
    if (inside !== undefined)
      problems.push(
        `allow entry ${entry.at} (${entry.path}): lists ${gate.join(', ')} but matches ${inside}, which is in the download archive; a gate rule can be allowed only for files the archive leaves out`,
      );
  }
  return problems;
}

/** Every file under `top`, as sorted paths with forward slashes. `skip` names folders that are not entered. */
function filesUnder(top, skip = []) {
  const paths = [];
  (function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (skip.includes(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) paths.push(relative(top, path).split(sep).join('/'));
    }
  })(top);
  return paths.sort();
}

/**
 * The gate findings of every file under `top`: `[{ path, line, rule }]` and the number of files read.
 * No file is skipped and there is no allow list. A binary file is read as bytes, one character per byte.
 * A finding on a listed line is in `listed`, with its reason; `unused` holds the listed lines that are no
 * longer in their file.
 */
export function gateFindingsUnder(top, lines = []) {
  const paths = filesUnder(top);
  const found = [];
  const listed = [];
  const used = new Set();
  for (const path of paths) {
    const buffer = readFileSync(join(top, path));
    const binary = !isText(buffer);
    const text = binary ? buffer.toString('latin1') : buffer.toString('utf8');
    const apart = apartListed(path, text, gateFindingsOf(text, undefined, { binary }), lines, used);
    for (const finding of apart.found) found.push({ path, ...finding });
    for (const finding of apart.listed) listed.push({ path, ...finding });
  }
  return {
    found,
    listed,
    unused: lines.filter((one) => paths.includes(one.path) && !used.has(one)),
    files: paths.length,
  };
}

/** The archive check. Returns the exit code. */
function archiveCheck({ root, commit, report }) {
  let top;
  let made;
  let what;
  if (root !== undefined) {
    try {
      top = realpathSync(resolve(root));
      if (!statSync(top).isDirectory()) fail('root is not a directory');
    } catch {
      fail('cannot read the root directory');
    }
    what = `the folder ${root}`;
  } else {
    let repo;
    try {
      repo = git(['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      fail('not inside a git work tree');
    }
    let id;
    try {
      id = git(['rev-parse', '--verify', '--quiet', `${commit}^{commit}`], { cwd: repo, encoding: 'utf8' }).trim();
    } catch {
      fail(`not a commit: ${commit}`);
    }
    made = mkdtempSync(join(tmpdir(), 'cardea-archive-check-'));
    top = made;
    // The attribute file of the commit itself decides what is exported, as for a release and for GitHub's zip.
    const tar = git(['archive', '--format=tar', id], { cwd: repo });
    execFileSync('tar', ['-x', '-C', top], { input: tar, maxBuffer: 256 * 1024 * 1024 });
    what = `git archive of ${id.slice(0, 12)}`;
  }
  try {
    const list = listedLines();
    for (const problem of list.problems) process.stderr.write(`security-lint --archive: ${problem}\n`);
    if (list.problems.length > 0) return 1;
    const { found, listed, unused, files } = gateFindingsUnder(top, list.lines);
    for (const one of listed) console.log(`listed ${one.path}:${one.line} ${one.rule}: ${one.reason}`);
    for (const one of unused)
      process.stderr.write(`security-lint --archive: no such line any more: ${one.path} ${one.rule}\n`);
    for (const one of found) console.log(`${one.path}:${one.line} ${one.rule}`);
    const counts = GATE_RULE_NAMES.map((rule) => `${rule} ${found.filter((one) => one.rule === rule).length}`);
    const hitFiles = new Set(found.map((one) => one.path)).size;
    if (found.length === 0) {
      const named = listed.length === 0 ? '' : `, ${listed.length} listed line(s) printed above`;
      if (unused.length > 0 && !report) return 1;
      console.log(`security-lint --archive: ok (${what}, ${files} files, no allow list${named})`);
      return 0;
    }
    const summary = `${found.length} line(s) in ${hitFiles} file(s) of ${what} (${files} files) match a gate rule: ${counts.join(', ')}.`;
    if (report) {
      console.log(`security-lint --archive: ${summary} Reported only.`);
      return 0;
    }
    process.stderr.write(
      `security-lint --archive: ${summary} There is no allow list for this check: take the behaviour out of what ships, or change what really happens. docs/contributing.md says when a wording may change. Never respell the text.\n`,
    );
    return 1;
  } finally {
    if (made !== undefined) rmSync(made, { recursive: true, force: true });
  }
}

function main() {
  let options;
  let positionals;
  try {
    options = parseArgs({
      options: {
        report: { type: 'boolean', default: false },
        staged: { type: 'boolean', default: false },
        root: { type: 'string' },
        allow: { type: 'string' },
        today: { type: 'string' },
        archive: { type: 'boolean', default: false },
      },
      allowPositionals: true,
    });
    positionals = options.positionals;
    options = options.values;
  } catch (error) {
    fail(`${error.message}\n${USAGE}`);
  }
  if (options.staged && options.root !== undefined) fail('--staged and --root cannot be used together');
  if (options.archive) {
    if (options.staged || options.allow !== undefined || options.today !== undefined)
      fail(`--archive takes no --staged, --allow or --today: it has no allow list\n${USAGE}`);
    if (positionals.length > 1 || (positionals.length === 1 && options.root !== undefined))
      fail(`--archive takes one commit, or --root <dir>\n${USAGE}`);
    return archiveCheck({ root: options.root, commit: positionals[0] ?? 'HEAD', report: options.report });
  }
  if (positionals.length > 0) fail(`unexpected argument ${positionals[0]}\n${USAGE}`);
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
    paths = filesUnder(top, ['.git', 'node_modules']);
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

  // A fixture tree read with --root has no listed lines of its own.
  const list = options.root === undefined ? listedLines() : { lines: [], problems: [] };
  problems.push(...list.problems);
  const used = new Set();
  const files = new Map();
  for (const path of paths) {
    if (SKIPPED.some((skip) => skip.test(path)) || SELF.includes(path)) continue;
    let buffer;
    try {
      buffer = read(path);
    } catch {
      continue; // A tracked file that is gone from the working copy, or a submodule.
    }
    if (buffer.length > MAX_BYTES || !isText(buffer)) continue;
    const text = buffer.toString('utf8');
    // The six gate rules run here too, with the allow list: tests, fixtures and planning records hold such
    // lines on purpose. The archive check (--archive) runs them over what people download, with no list.
    files.set(path, [...findingsOf(text), ...apartListed(path, text, gateFindingsOf(text), list.lines, used).found]);
  }
  const { refused, stale } = judge(files, entries, { whole: !options.staged });
  if (!options.staged)
    for (const one of list.lines)
      if (!used.has(one)) stale.push(`listed line ${one.path} (${one.rule}): no such line any more; remove it`);
  // No entry may list a gate rule for a file people download: there the archive check decides, with no list.
  if (options.root === undefined) problems.push(...gateEntriesInArchive(entries, archivedPaths(top)));

  if (options.report) {
    const top1 = (path) => (path.includes('/') ? path.split('/')[0] : '(top level)');
    const rows = new Map(
      ALL_RULE_NAMES.map((rule) => [rule, { lines: 0, files: new Set(), refusedLines: 0, refusedFiles: new Set() }]),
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
