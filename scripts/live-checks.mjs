// The ledger of live checks (docs/live-checks.yaml, PANT-2782) and the honest-notes rule.
// Used by scripts/docs-check.mjs (release notes may not promise what was never run live) and by
// scripts/release-gate.mjs (the ledger is well formed before a release).

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';

export const LEDGER_FILE = 'docs/live-checks.yaml';
const TICKETS_FILE = '.pHive/live-check-tickets.yaml';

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

/** The meeting check a release claim rests on (PANT-3224, OD4): L1 of `cardea check live meeting`. */
export const MEETING_CHECK_ID = 'meeting-live-check';

/** The L2 meeting check (#229's three speakers and ten turns): recorded, never required for the claim. */
export const MEETING_L2_CHECK_ID = 'meeting-live-check-l2';

/** How old a passing L1 may be, in days, for a release to claim meetings. */
export const MEETING_FRESH_DAYS = 7;

/** L1 deadlines (S14-07): the receptionist joins within 60 s of the start; each reply is heard within 3 s. */
export const MEETING_JOIN_SECONDS = 60;
export const MEETING_REPLY_MS = 3000;
export const MEETING_L1_TURNS = 3;

/** Release notes, wherever the release story puts them. */
export const RELEASE_NOTES_FILES = ['CHANGELOG.md', 'RELEASE_NOTES.md', 'docs/release-notes/*.md'];

/** Reads and parses the ledger under `root`; undefined when the file is missing. */
export function loadLedger(root) {
  const path = join(root, LEDGER_FILE);
  if (!existsSync(path)) return undefined;
  const ledger = parse(readFileSync(path, 'utf8'));
  // The ticket numbers are planning notes: they live beside the plans, not in the documentation.
  const planned = join(root, TICKETS_FILE);
  if (existsSync(planned) && Array.isArray(ledger?.checks)) {
    const tickets = parse(readFileSync(planned, 'utf8'))?.tickets ?? {};
    for (const check of ledger.checks)
      if (check && check.tickets === undefined) check.tickets = tickets[check.id] ?? [];
  }
  return ledger;
}

export const isDate = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().startsWith(value);
const isText = (value) => typeof value === 'string' && value.trim() !== '';
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** A full or abbreviated git commit id. */
export const isCommit = (value) => typeof value === 'string' && /^[0-9a-f]{7,40}$/.test(value);

/** An ISO date-time with a zone, such as 2026-12-23T10:04:00Z. */
const isTime = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value) &&
  Number.isFinite(Date.parse(value));

/**
 * The problems with the `measurements` of a meeting check. `status` is the check's status; a passed L1
 * must meet every deadline, a failed run must say why (`reason`), and either names its level, time and
 * gate mode. Receive energy is the aggregate RMS of what one end heard (0 to 1); nothing else about the
 * audio is kept.
 */
export function meetingMeasurementProblems(measurements, { status, level, date }) {
  if (!isObject(measurements)) return ['measurements must be a mapping'];
  const problems = [];
  const m = measurements;
  if (m.level !== level) problems.push(`measurements.level must be ${level}`);
  if (!isTime(m.time)) problems.push('measurements.time must be an ISO date-time with a zone');
  else if (isDate(date) && new Date(m.time).toISOString().slice(0, 10) !== date)
    problems.push('measurements.time must fall on the date of the run (UTC)');
  if (!isText(m.gate)) problems.push('measurements.gate must name the gate mode (strict, ...)');
  if (!Array.isArray(m.turns)) problems.push('measurements.turns must be a list');
  if (m.joined_after_s !== null && m.joined_after_s !== undefined && !isNumber(m.joined_after_s))
    problems.push('measurements.joined_after_s must be a number of seconds');
  for (const end of ['tester', 'receptionist']) {
    const energy = m.receive?.[end];
    if (energy !== undefined && energy !== null && (!isNumber(energy) || energy < 0 || energy > 1))
      problems.push(`measurements.receive.${end} must be an RMS between 0 and 1`);
  }
  const turns = Array.isArray(m.turns) ? m.turns : [];
  for (const [at, turn] of turns.entries()) {
    const where = `measurements.turns[${at}]`;
    if (!isObject(turn)) {
      problems.push(`${where} must be a mapping`);
      continue;
    }
    if (typeof turn.heard !== 'boolean') problems.push(`${where}.heard must be true or false`);
    if (typeof turn.reply_spoken !== 'boolean') problems.push(`${where}.reply_spoken must be true or false`);
    if (turn.first_audio_ms !== null && !isNumber(turn.first_audio_ms))
      problems.push(`${where}.first_audio_ms must be a number or null`);
    if (turn.receive_rms !== null && (!isNumber(turn.receive_rms) || turn.receive_rms < 0 || turn.receive_rms > 1))
      problems.push(`${where}.receive_rms must be an RMS between 0 and 1, or null`);
  }
  if (status === 'failed') {
    if (!isText(m.reason)) problems.push('a failed run needs measurements.reason');
    return problems;
  }
  if (status !== 'passed' || problems.length > 0) return problems;
  if (level === 'L1') {
    if (!isNumber(m.joined_after_s) || m.joined_after_s > MEETING_JOIN_SECONDS)
      problems.push(`a passed L1 needs joined_after_s of at most ${MEETING_JOIN_SECONDS}`);
    if (m.opening?.heard !== true || m.opening?.reply_spoken !== true)
      problems.push('a passed L1 needs the opening heard by the tester and its reply.spoken event');
    if (!(m.receive?.tester > 0)) problems.push('a passed L1 needs non-zero receive energy at the tester');
    if (turns.length < MEETING_L1_TURNS) problems.push(`a passed L1 needs ${MEETING_L1_TURNS} turns`);
  } else if (turns.length < 10 || !(m.speakers >= 3)) {
    problems.push('a passed L2 needs three speakers and ten turns');
  }
  for (const [at, turn] of turns.entries()) {
    const where = `measurements.turns[${at}]`;
    if (turn.heard !== true || turn.reply_spoken !== true)
      problems.push(`${where}: a passed run needs turn.heard and reply.spoken`);
    if (!isNumber(turn.first_audio_ms) || turn.first_audio_ms > MEETING_REPLY_MS)
      problems.push(`${where}: a passed run needs reply audio within ${MEETING_REPLY_MS} ms`);
    if (!(turn.receive_rms > 0)) problems.push(`${where}: a passed run needs non-silent reply audio`);
  }
  return problems;
}

/** Checks whose runs carry `commit` and `measurements`, with the level their measurements name. */
const MEASURED = { [MEETING_CHECK_ID]: 'L1', [MEETING_L2_CHECK_ID]: 'L2' };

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
    // Only where the planning notes are: loadLedger adds the tickets from there.
    if (check.tickets !== undefined && (!Array.isArray(check.tickets) || check.tickets.length === 0))
      problems.push(`${where}: no ticket`);
    if (!Array.isArray(check.claims) || check.claims.length === 0 || !check.claims.every(isText)) {
      problems.push(`${where}: claims must be a non-empty list of words`);
    }
    if (!STATUSES.includes(check.status)) {
      problems.push(`${where}: status must be one of ${STATUSES.join(', ')}, not "${check.status}"`);
      continue;
    }
    const level = MEASURED[id];
    if (check.status === 'not_run') {
      if (check.date !== null || check.evidence !== null)
        problems.push(`${where}: not_run needs explicit null date and evidence`);
      if ((check.commit ?? null) !== null || (check.measurements ?? null) !== null)
        problems.push(`${where}: not_run has no commit or measurements`);
    } else {
      if (!isDate(check.date)) problems.push(`${where}: ${check.status} needs the date of the run (YYYY-MM-DD)`);
      if (!isText(check.evidence)) problems.push(`${where}: ${check.status} needs evidence`);
      if (level !== undefined && !isCommit(check.commit))
        problems.push(`${where}: ${check.status} needs the commit it ran on (a git commit id)`);
      else if (level === undefined && (check.commit ?? null) !== null && !isCommit(check.commit))
        problems.push(`${where}: commit must be a git commit id`);
      if (level !== undefined) {
        for (const problem of meetingMeasurementProblems(check.measurements, {
          status: check.status,
          level,
          date: check.date,
        }))
          problems.push(`${where}: ${problem}`);
      }
    }
  }
  for (const id of requiredIds) if (!seen.has(id)) problems.push(`${LEDGER_FILE}: ${id}: required check is missing`);
  return problems;
}

/** True when `commit` is `head` or one of its ancestors in the git repository at `root`. */
export function isAncestor(root, commit, head = 'HEAD') {
  if (!isCommit(commit)) return false;
  try {
    execFileSync('git', ['-C', root, 'merge-base', '--is-ancestor', commit, head], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether the ledger supports a release claiming meetings (OD4): a passed L1 of `meeting-live-check`,
 * at most MEETING_FRESH_DAYS old on `date` (the release day), run on a commit in the release's own
 * history. Returns `{ proven, reason }`; the reason says what is missing when it is not proven.
 */
export function meetingEvidence(root, ledger, { date = new Date().toISOString().slice(0, 10), head = 'HEAD' } = {}) {
  const check = Array.isArray(ledger?.checks) ? ledger.checks.find((one) => one?.id === MEETING_CHECK_ID) : undefined;
  if (check === undefined) return { proven: false, reason: 'no meeting-live-check in the ledger' };
  if (check.status !== 'passed') return { proven: false, reason: `the last L1 run is ${check.status}` };
  const problems = meetingMeasurementProblems(check.measurements, { status: 'passed', level: 'L1', date: check.date });
  if (!isDate(check.date) || problems.length > 0)
    return { proven: false, reason: `the recorded L1 pass is incomplete (${problems[0] ?? 'no date'})` };
  const age = (Date.parse(date) - Date.parse(check.date)) / 86_400_000;
  if (!Number.isFinite(age) || age < 0)
    return { proven: false, reason: `the L1 pass of ${check.date} is after ${date}` };
  if (age > MEETING_FRESH_DAYS)
    return { proven: false, reason: `the L1 pass of ${check.date} is older than ${MEETING_FRESH_DAYS} days` };
  if (!isAncestor(root, check.commit, head))
    return { proven: false, reason: `the L1 pass ran on ${check.commit}, which is not in this release's history` };
  return { proven: true, reason: `L1 passed on ${check.date} at ${check.commit}` };
}

const RECORDED = ['status', 'date', 'evidence', 'commit', 'measurements'];

/**
 * The ledger text with check `id` set to `result` ({ status, date, evidence, commit?, measurements? }).
 * Only the recorded keys inside the check's own block are rewritten, so comments, the order of the file
 * and every other check stay as they are. Throws when the check is not in the ledger or the result would
 * leave it malformed.
 */
export function recordCheck(text, id, result) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.trim() === `- id: ${id}`);
  if (start < 0) throw new Error(`${LEDGER_FILE} has no check ${id}`);
  let end = lines.findIndex((line, i) => i > start && /^\s*- id: /.test(line));
  if (end < 0) end = lines.length;
  const indent = ' '.repeat(lines[start].indexOf('- id:') + 2);
  const keys = RECORDED.filter((key) => key in result);
  const block = [];
  let insertAt;
  for (let i = start + 1; i < end; i++) {
    const line = lines[i];
    const key = line.startsWith(indent) && /^([a-z_]+):/.exec(line.slice(indent.length))?.[1];
    if (key && keys.includes(key)) {
      insertAt ??= block.length;
      // Drop the key and its nested lines.
      while (i + 1 < end && lines[i + 1].startsWith(`${indent} `)) i++;
      continue;
    }
    block.push(line);
  }
  if (insertAt === undefined) {
    // After the last key line of the block, before trailing blank lines.
    insertAt = block.length;
    while (insertAt > 0 && block[insertAt - 1].trim() === '') insertAt--;
  }
  const values = Object.fromEntries(keys.map((key) => [key, result[key] ?? null]));
  const added = stringify(values, { lineWidth: 0 })
    .trimEnd()
    .split('\n')
    .map((line) => `${indent}${line}`);
  block.splice(insertAt, 0, ...added);
  const out = [...lines.slice(0, start + 1), ...block, ...lines.slice(end)].join('\n');
  const problems = validateLedger(parse(out), []).filter((problem) => problem.startsWith(`${LEDGER_FILE}: ${id}:`));
  if (problems.length > 0) throw new Error(problems.join('\n'));
  return out;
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
  const problems = [];
  for (const file of releaseNotesFiles(root, patterns)) {
    problems.push(
      ...checkClaims(file, readFileSync(join(root, file), 'utf8'), ledger).map(
        (problem) => `release notes: ${problem}`,
      ),
    );
  }
  return problems;
}

/**
 * Returns one problem per item of `text` (a paragraph, list item or heading of `file`) that names a
 * behaviour whose live check has not passed without saying "not proven live" in the same item.
 * Used for release notes and the README's first screen (s31-readme).
 */
export function checkClaims(file, text, ledger) {
  if (!ledger || !Array.isArray(ledger.checks)) return [];
  const open = ledger.checks.filter((check) => check && check.status !== 'passed' && Array.isArray(check.claims));
  const problems = [];
  for (const item of noteItems(text)) {
    const words = item.text.replace(/\s+/g, ' ');
    if (mentions(words, NOT_PROVEN)) continue;
    for (const check of open) {
      const claim = check.claims.find((phrase) => isText(phrase) && mentions(words, phrase));
      if (claim !== undefined) {
        problems.push(
          `${file}:${item.line}: "${claim}" relies on live check ${check.id} (${check.status}); mark it "${NOT_PROVEN}"`,
        );
      }
    }
  }
  return problems;
}
