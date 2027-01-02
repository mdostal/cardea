#!/usr/bin/env node
// The host-path scrub: rewrites known host prefixes to placeholders, the same
// way every time. The prefix table below is also read by the scan's
// `host-path` rule (scripts/scan-rules.mjs), so the two cannot drift apart.
//
//   node scripts/scrub-host-paths.mjs [--check] [files...]
//
// Default mode rewrites files in place; a second run changes nothing. `--check`
// rewrites nothing, prints each offending file (one per line) and exits 1 when
// any exist. Without file arguments it covers every tracked file of the
// repository in the current directory; with file arguments (the pre-commit hook
// passes the staged files) it covers only those. Exit 2 on a usage error.
//
// It never writes outside the repository: a file argument whose real path is
// outside the work tree is refused, and symlinks are skipped, never followed.
// Binary files are skipped.
//
// This file names no computer. The roots are read from the machine it runs on: the first folder of the path
// this checkout lies in, unless many machines have a folder of that name, and whatever CARDEA_HOST_ROOTS adds
// (absolute paths, separated by colons).

import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

/** Top folders many machines have, and names a path in a text often starts with: none of them gives a computer away. */
const COMMON = new Set(
  (
    'app apps applications bin boot build builds cardea code data dev docs etc home lib lib64 media mnt nix opt packages ' +
    'private proc project projects repo repos root run sbin scripts site srv src sys test tmp ui users usr var volumes ' +
    'work workspace workspaces'
  ).split(' '),
);

/** The host roots for a checkout in `dir`: its own top folder, when that is a name of this machine, and `extra`. */
export function hostRoots(dir, extra = '') {
  const top = /^\/([\w.-]{3,})\//.exec(dir)?.[1];
  const own = top === undefined || COMMON.has(top.toLowerCase()) ? [] : [`/${top}`];
  const added = extra
    .split(':')
    .map((root) => root.trim().replace(/\/+$/, ''))
    .filter((root) => /^(?:\/[\w.-]+)+$/.test(root));
  return [...new Set([...added, ...own])];
}

/**
 * The host roots and their placeholder, most specific first. The placeholder
 * reads as a variable and is safe in Markdown, HTML and YAML alike. `from` matches
 * as a whole path segment at a path root: not after a word character, dot,
 * slash or hyphen, and not followed by a word character or hyphen.
 */
export const PREFIX_TABLE = hostRoots(
  fileURLToPath(new URL('.', import.meta.url)),
  process.env.CARDEA_HOST_ROOTS ?? '',
).map((from) => ({ from, to: '$HOST_ROOT' }));

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** The pattern of one prefix-table root; the scan uses it too. */
export function prefixPattern(from, flags = '') {
  return new RegExp(`(?<![\\w./-])${escapeRegExp(from)}(?![\\w-])`, flags);
}

const REWRITES = PREFIX_TABLE.map(({ from, to }) => ({ pattern: prefixPattern(from, 'g'), to }));

/** The text with every prefix-table root replaced by its placeholder. */
export function scrubText(text) {
  return REWRITES.reduce((result, { pattern, to }) => result.replace(pattern, () => to), text);
}

function fail(message) {
  process.stderr.write(`scrub-host-paths: ${message}\n`);
  process.exit(2);
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      options: { check: { type: 'boolean', default: false } },
      allowPositionals: true,
    });
  } catch (error) {
    fail(`${error.message}\nusage: node scripts/scrub-host-paths.mjs [--check] [files...]`);
  }
  const { values, positionals } = parsed;

  let top;
  try {
    top = realpathSync(
      execFileSync('git', ['rev-parse', '--show-toplevel'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim(),
    );
  } catch {
    fail('not inside a git work tree');
  }

  const inside = (path) => {
    const rel = relative(top, path);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  };

  // Repository-relative paths to cover.
  let paths;
  if (positionals.length > 0) {
    paths = positionals.map((arg) => {
      const absolute = resolve(arg);
      let real;
      try {
        real = join(realpathSync(resolve(absolute, '..')), absolute.split(/[\\/]/).pop());
      } catch {
        fail(`cannot resolve ${arg}`);
      }
      if (!inside(real)) fail(`refusing a file outside the repository: ${arg}`);
      return relative(top, real);
    });
  } else {
    paths = execFileSync('git', ['ls-files', '-z', '--cached'], {
      cwd: top,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    })
      .split('\0')
      .filter(Boolean);
  }

  const offending = [];
  for (const path of [...new Set(paths)]) {
    const file = join(top, path);
    let stat;
    try {
      stat = lstatSync(file);
    } catch {
      continue; // deleted or missing
    }
    if (!stat.isFile()) continue; // symlinks and directories are never followed
    const bytes = readFileSync(file);
    if (bytes.subarray(0, 8000).includes(0)) continue;
    const text = bytes.toString('utf8');
    const scrubbed = scrubText(text);
    if (scrubbed === text) continue;
    offending.push(path);
    if (!values.check) writeFileSync(file, scrubbed);
  }

  if (values.check) {
    process.stdout.write(offending.map((path) => `${path}\n`).join(''));
    process.exitCode = offending.length > 0 ? 1 : 0;
  } else {
    for (const path of offending) process.stdout.write(`scrubbed ${path}\n`);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
