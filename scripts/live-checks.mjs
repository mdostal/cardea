// The ledger of live checks (docs/live-checks.yaml, PANT-2782) and the honest-notes rule.
// Used by scripts/docs-check.mjs (release notes may not promise what was never run live) and by
// scripts/release-gate.mjs (the ledger is well formed before a release).

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export const LEDGER_FILE = 'docs/live-checks.yaml';

/** The phrase a release-notes paragraph must carry when it names a behaviour whose check has not passed. */
export const NOT_PROVEN = 'not proven live';

export const STATUSES = ['passed', 'failed', 'not_run'];

/** Every live criterion the first release depends on (grill round 1, U1 and C2); none may be dropped. */
export const REQUIRED_CHECK_IDS = [
  'first-receptionist-acceptance',
  's11-09-own-server',
  's11-16-one-phone',
  'meeting-live-check',
  'plivo-callbacks',
  'pwa-on-a-phone',
];

/** Release notes, wherever the release story puts them. */
export const RELEASE_NOTES_FILES = ['CHANGELOG.md', 'RELEASE_NOTES.md', 'docs/release-notes/*.md'];

/** Reads and parses the ledger under `root`; undefined when the file is missing. */
export function loadLedger(root) {
  const path = join(root, LEDGER_FILE);
  if (!existsSync(path)) return undefined;
  return parse(readFileSync(path, 'utf8'));
}

export const isDate = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().startsWith(value);
const isText = (value) => typeof value === 'string' && value.trim() !== '';

/** Returns one problem per thing wrong with the ledger (empty when it is well formed). */
export function validateLedger(ledger, requiredIds = REQUIRED_CHECK_IDS) {
  if (ledger === undefined) return [`${LEDGER_FILE}: file is missing`];
  if (ledger === null || typeof ledger !== 'object' || !Array.isArray(ledger.checks)) {
    return [`${LEDGER_FILE}: expected a "checks" list`];
  }
  const problems = [];
  const seen = new Set();
  for (const [at, check] of ledger.checks.entries()) {
    const id = check && typeof check.id === 'string' ? check.id : `#${at + 1}`;
    const where = `${LEDGER_FILE}: ${id}`;
    if (!check || typeof check.id !== 'string') {
      problems.push(`${where}: no id`);
      continue;
    }
    if (seen.has(id)) problems.push(`${where}: listed twice`);
    seen.add(id);
    if (!isText(check.title)) problems.push(`${where}: no title`);
    if (!isText(check.criterion)) problems.push(`${where}: no criterion`);
    if (!Array.isArray(check.tickets) || check.tickets.length === 0) problems.push(`${where}: no ticket`);
    if (!Array.isArray(check.claims) || check.claims.length === 0 || !check.claims.every(isText)) {
      problems.push(`${where}: claims must be a non-empty list of words`);
    }
    if (!STATUSES.includes(check.status)) {
      problems.push(`${where}: status must be one of ${STATUSES.join(', ')}, not "${check.status}"`);
      continue;
    }
    if (check.status === 'not_run') {
      if (check.date !== null || check.evidence !== null)
        problems.push(`${where}: not_run needs explicit null date and evidence`);
    } else {
      if (!isDate(check.date)) problems.push(`${where}: ${check.status} needs the date of the run (YYYY-MM-DD)`);
      if (!isText(check.evidence)) problems.push(`${where}: ${check.status} needs evidence`);
    }
  }
  for (const id of requiredIds) if (!seen.has(id)) problems.push(`${LEDGER_FILE}: ${id}: required check is missing`);
  return problems;
}

/** Expands RELEASE_NOTES_FILES under `root` to the files that exist. */
export function releaseNotesFiles(root, patterns = RELEASE_NOTES_FILES) {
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
    for (const name of readdirSync(join(root, dir)).sort()) if (name.endsWith(suffix)) files.push(`${dir}/${name}`);
  }
  return files;
}

/**
 * Splits Markdown into items: a paragraph, a heading or one list item (with its continuation lines).
 * Returns each item's text and the line it starts on.
 */
export function noteItems(text) {
  const items = [];
  let current;
  const lines = text.split('\n');
  for (const [at, line] of lines.entries()) {
    const starts = /^\s*(#{1,6} |[-*+] |\d+[.)] )/.test(line);
    if (line.trim() === '') {
      current = undefined;
      continue;
    }
    if (current === undefined || starts) {
      current = { line: at + 1, text: line };
      items.push(current);
    } else {
      current.text += `\n${line}`;
    }
  }
  return items;
}

const escapeRegExp = (phrase) => phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True when `text` uses `phrase` as whole words (case-insensitive). */
export function mentions(text, phrase) {
  return new RegExp(`(^|[^a-z0-9])${escapeRegExp(phrase.toLowerCase())}($|[^a-z0-9])`).test(text.toLowerCase());
}

/**
 * Returns one problem per release-notes item that names a behaviour whose live check has not passed
 * without saying "not proven live" in the same item.
 */
export function checkReleaseNotes(root, ledger = loadLedger(root), patterns = RELEASE_NOTES_FILES) {
  if (!ledger || !Array.isArray(ledger.checks)) return [];
  const open = ledger.checks.filter((check) => check && check.status !== 'passed' && Array.isArray(check.claims));
  const problems = [];
  for (const file of releaseNotesFiles(root, patterns)) {
    for (const item of noteItems(readFileSync(join(root, file), 'utf8'))) {
      const text = item.text.replace(/\s+/g, ' ');
      if (mentions(text, NOT_PROVEN)) continue;
      for (const check of open) {
        const claim = check.claims.find((phrase) => isText(phrase) && mentions(text, phrase));
        if (claim !== undefined) {
          problems.push(
            `release notes: ${file}:${item.line}: "${claim}" relies on live check ${check.id} (${check.status}); mark it "${NOT_PROVEN}"`,
          );
        }
      }
    }
  }
  return problems;
}
