#!/usr/bin/env node
// docs-check: required statements must be present in the docs that carry them,
// and stale strings must be absent from the docs a newcomer reads.
// Each case names a file, an optional section heading the statements must sit
// under, and the phrases that must appear (case-insensitive). Prints
// "docs-check: <case>: <file>: missing \"<phrase>\"" for every miss and
// "docs-check: stale string: <file>: \"<phrase>\"" for every stale string found.
// Exit 0 when every case passes and no stale string remains, 1 otherwise.
//
//   node scripts/docs-check.mjs [repository-root]
//
// F1b (f1-docs-reconcile) adds the required security statements and the stale
// strings; F4 stories add the docs/adapters.md cases.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

/** @typedef {{ name: string, file: string, section?: string, required: string[] }} DocsCase */

/** @type {DocsCase[]} */
export const CASES = [
  {
    // B1.7 (f1-docs-reconcile): the security limits an operator must read before running Cardea.
    name: 'README has the Security notes',
    file: 'README.md',
    section: 'Security notes',
    required: ['not secure erase', 'unencrypted at rest', 'trusted in-process code', 'no dynamic loading'],
  },
  {
    // B1.7: the engine boundary test is a lint, and the engine README says so.
    name: 'engine README states the boundary check is a lint',
    file: 'packages/conversation/README.md',
    required: ['lint, not a sandbox'],
  },
  {
    // B1.7: the local hooks are a convenience, and the contributing guide says so.
    name: 'contributing guide states the hooks are bypassable',
    file: 'docs/contributing.md',
    required: ['bypassable'],
  },
  {
    // B4.23 (f4-paper-calls-adapter): the paper adapter and its gap list.
    name: 'adapters.md has the paper phone-channel adapter and its gap list',
    file: 'docs/adapters.md',
    section: 'Paper adapter: phone channel (Twilio-shaped)',
    required: [
      // the descriptor sketch, written against the F4 types
      'id: "channel.phone-example"',
      'capability: "channel"',
      'kind: "live"',
      'pathSuffix: "/voice/inbound"',
      'pathSuffix: "/voice/media"',
      'rawBody: true',
      'ACCOUNT_ID',
      'AUTH_SECRET',
      'receptionistOnly: true',
      'settingsSchema',
      'wizardSteps',
      'doctor(',
      'create(scope, settings)',
      // the drain rule and the Transport port
      'dispose()',
      'Transport',
      'inbound',
      'send(',
      'terminate(',
      // the gap list: one phrase per required gap
      'Gaps found',
      'route mounting by the core',
      'receptionist-binding lookup',
      'opaque route id',
      'raw-body access',
      'websocket upgrade',
      'a `Transport` implementation',
      'in-memory per-call state',
      'provider signature verification',
      '`numbers` capability',
      '`voice_runtime` composition',
      'contact assurance',
      'carrier attestation',
    ],
  },
];

/** B1.7: strings that described an earlier plan and must not come back. */
export const STALE_STRINGS = ['Postgres-ready', 'queued to tack into'];

/**
 * The docs a newcomer reads, where stale strings are checked. Planning documents
 * under `.pHive/epics/` and `.pHive/planning/` are history and are not checked.
 */
export const STALE_FILES = [
  'README.md',
  'KICKOFF.md',
  'CLAUDE.md',
  'docs/deep-dive/*.md',
  '.pHive/CONTEXT.md',
  '.pHive/project-profile.yaml',
];

/** Expands STALE_FILES under `root`: a `dir/*.md` entry lists that directory; missing files are skipped. */
export function staleFiles(root, patterns = STALE_FILES) {
  const files = [];
  for (const pattern of patterns) {
    const star = pattern.indexOf('/*');
    if (star === -1) {
      if (existsSync(join(root, pattern))) files.push(pattern);
      continue;
    }
    const dir = pattern.slice(0, star);
    const suffix = pattern.slice(star + 2);
    if (!existsSync(join(root, dir))) continue;
    for (const name of readdirSync(join(root, dir)).sort()) {
      if (name.endsWith(suffix)) files.push(`${dir}/${name}`);
    }
  }
  return files;
}

/** Returns one problem per stale string found in a checked file (case-insensitive). */
export function checkStale(root = defaultRoot, strings = STALE_STRINGS, patterns = STALE_FILES) {
  const problems = [];
  for (const file of staleFiles(root, patterns)) {
    const haystack = readFileSync(join(root, file), 'utf8').toLowerCase();
    for (const phrase of strings) {
      if (haystack.includes(phrase.toLowerCase())) problems.push(`stale string: ${file}: "${phrase}"`);
    }
  }
  return problems;
}

/**
 * Returns the text of the section that starts at `heading` (any level) and
 * ends at the next heading of the same or a higher level, or undefined.
 */
export function sectionText(text, heading) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^#{1,6} /.test(line) && line.replace(/^#+ /, '').trim() === heading);
  if (start === -1) return undefined;
  const level = lines[start].match(/^#+/)[0].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const match = lines[i].match(/^(#{1,6}) /);
    if (match && match[1].length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

/** Runs every case against `root`; returns the list of problems (empty when clean). */
export function check(root = defaultRoot, cases = CASES) {
  const problems = [];
  for (const docsCase of cases) {
    const path = join(root, docsCase.file);
    if (!existsSync(path)) {
      problems.push(`${docsCase.name}: ${docsCase.file}: file is missing`);
      continue;
    }
    let text = readFileSync(path, 'utf8');
    if (docsCase.section) {
      const section = sectionText(text, docsCase.section);
      if (section === undefined) {
        problems.push(`${docsCase.name}: ${docsCase.file}: missing heading "${docsCase.section}"`);
        continue;
      }
      text = section;
    }
    const haystack = text.toLowerCase();
    for (const phrase of docsCase.required) {
      if (!haystack.includes(phrase.toLowerCase())) {
        problems.push(`${docsCase.name}: ${docsCase.file}: missing "${phrase}"`);
      }
    }
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ? resolve(process.argv[2]) : defaultRoot;
  const problems = [...check(root), ...checkStale(root)];
  for (const problem of problems) process.stderr.write(`docs-check: ${problem}\n`);
  if (problems.length > 0) process.exit(1);
  process.stdout.write(`docs-check: ${CASES.length} case(s) ok, no stale strings\n`);
}
