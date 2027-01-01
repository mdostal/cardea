#!/usr/bin/env node
// release-gate (PANT-2782): what must hold before a release leaves `dev`.
//
//   1. docs/live-checks.yaml is well formed and lists every required live check.
//   2. docs/research/persona-sim/blockers.yaml lists exactly the persona findings that blocked a
//      persona in its source (first/findings.json), with the same counts.
//   3. No such finding is open unless the operator accepted it (D76: the worst findings are fixed
//      before release).
//   4. Release notes exist and promise nothing whose live check has not passed without saying
//      "not proven live" (the same rule docs-check runs on every change).
//   5. A meeting claim needs more than a passed status (PANT-3224, OD4): a passing L1 of
//      `cardea check live meeting` at most seven days old on the release day, run on a commit in the
//      release's own history. Fresh evidence lets the notes claim meetings; stale, failed, unrelated or
//      missing evidence makes the claim "not proven live", as in 4. Releases that claim no meeting are
//      never held back by it.
//   6. A register entry may name the persona run that judged it (`run:`, PANT-3698): its summary file must
//      exist and be about that finding, a fixed entry must be within the run's allowed stops, and the gate
//      prints the finding as the run found it.
//
// Problems with 1 and 2 always fail. 3 and 4 fail a release: the root package.json version has no
// pre-release part (the bump of the release story), or --release is given. On a -dev version they are
// printed as what would block the release, and the gate passes.
//
//   node scripts/release-gate.mjs [--release] [--date YYYY-MM-DD] [repository-root]
//
// --date is the release day (default today, UTC); the commit history is the root's HEAD.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  checkReleaseNotes,
  isDate,
  loadLedger,
  MEETING_CHECK_ID,
  meetingEvidence,
  NOT_PROVEN,
  releaseNotesFiles,
  validateLedger,
} from './live-checks.mjs';

const defaultRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

export const BLOCKERS_FILE = 'docs/research/persona-sim/blockers.yaml';

/** True when `version` is a release version (no pre-release part such as -dev.0). */
export function isReleaseVersion(version) {
  return typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version);
}

/**
 * The persona run an entry names (`run:`): a summary written by the newcomer check
 * (scripts/research/persona-sim/newcomer.mjs in the cardea-ops repository). Returns `{ problem }` or `{ line }`, the finding as the run found it.
 */
export function runEvidence(root, entry) {
  const where = `${BLOCKERS_FILE}: ${entry.id}`;
  if (typeof entry.run !== 'string' || !entry.run.trim()) return { problem: `${where}: run must be a file path` };
  const path = join(root, entry.run);
  if (!statSync(path, { throwIfNoEntry: false })?.isFile())
    return { problem: `${where}: run ${entry.run} does not exist` };
  let run;
  try {
    run = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return { problem: `${where}: run ${entry.run} is not JSON` };
  }
  const counts = [run?.personas, run?.stopped, run?.allowed];
  if (run?.finding !== entry.id || !counts.every((n) => Number.isInteger(n) && n >= 0)) {
    return { problem: `${where}: run ${entry.run} is not a run of ${entry.id} (finding, personas, stopped, allowed)` };
  }
  if (entry.status === 'fixed' && run.stopped > run.allowed) {
    return {
      problem: `${where}: fixed, but ${run.stopped} of ${run.personas} personas stopped in ${entry.run} (at most ${run.allowed} allowed)`,
    };
  }
  const verdict = run.stopped > run.allowed ? 'still stops people' : 'within the allowed stops';
  return {
    line: `${entry.id} ${entry.status}: ${run.stopped} of ${run.personas} personas stopped before the setup page in ${entry.run} (${run.date ?? 'no date'}, ${verdict}; at most ${run.allowed} allowed)`,
  };
}

/**
 * Checks the blockers register against its source findings. Returns `{ problems, open, evidence }`: problems
 * with the register itself, the findings that still block a release, and each finding as its run found it.
 */
export function checkBlockers(root) {
  const problems = [];
  const open = [];
  const evidence = [];
  const path = join(root, BLOCKERS_FILE);
  if (!existsSync(path)) return { problems: [`${BLOCKERS_FILE}: file is missing`], open, evidence };
  const register = parse(readFileSync(path, 'utf8'));
  if (
    !register ||
    !Array.isArray(register.findings) ||
    register.source !== 'docs/research/persona-sim/first/findings.json'
  ) {
    return { problems: [`${BLOCKERS_FILE}: expected "source" and a "findings" list`], open, evidence };
  }
  const sourcePath = join(root, register.source);
  if (!existsSync(sourcePath)) {
    return { problems: [`${BLOCKERS_FILE}: source ${register.source} is missing`], open, evidence };
  }
  const source = JSON.parse(readFileSync(sourcePath, 'utf8'));
  const all = Array.isArray(source) ? source : source.findings;
  const blocking = new Map(all.filter((one) => one.blockers > 0).map((one) => [one.id, one]));

  const listed = new Set();
  for (const entry of register.findings) {
    const where = `${BLOCKERS_FILE}: ${entry?.id ?? '?'}`;
    if (!entry || typeof entry.id !== 'string') {
      problems.push(`${where}: no id`);
      continue;
    }
    if (listed.has(entry.id)) problems.push(`${where}: listed twice`);
    listed.add(entry.id);
    const found = blocking.get(entry.id);
    if (found === undefined) {
      problems.push(`${where}: not a finding with a blocked persona in ${register.source}`);
      continue;
    }
    if (entry.personas !== found.count || entry.blocked !== found.blockers) {
      problems.push(
        `${where}: counts ${entry.personas}/${entry.blocked} differ from ${register.source} (${found.count}/${found.blockers})`,
      );
    }
    if (entry.run !== undefined && entry.run !== null) {
      const judged = runEvidence(root, entry);
      if (judged.problem) problems.push(judged.problem);
      else evidence.push(judged.line);
    }
    if (entry.status === 'fixed') {
      const fix = entry.fixed_by;
      if (!fix || typeof fix.ticket !== 'string' || !fix.ticket.trim() || typeof fix.test !== 'string') {
        problems.push(`${where}: fixed needs fixed_by with a ticket and a test`);
      } else if (!statSync(join(root, fix.test), { throwIfNoEntry: false })?.isFile()) {
        problems.push(`${where}: fixed_by test ${fix.test} does not exist`);
      }
    } else if (entry.status === 'open') {
      const accepted = entry.accepted;
      if (accepted == null) {
        open.push(
          `${entry.id} (${entry.blocked} of ${entry.personas} personas blocked): ${entry.summary ?? ''}`.trim(),
        );
      } else if (
        accepted.by !== 'operator' ||
        !isDate(accepted.date) ||
        typeof accepted.where !== 'string' ||
        !accepted.where.trim()
      ) {
        problems.push(`${where}: accepted needs by: operator, a date (YYYY-MM-DD) and where it was said`);
      }
    } else {
      problems.push(`${where}: status must be open or fixed, not "${entry.status}"`);
    }
  }
  for (const id of blocking.keys()) {
    if (!listed.has(id))
      problems.push(`${BLOCKERS_FILE}: ${id} blocked a persona in ${register.source} and is not listed`);
  }
  return { problems, open, evidence };
}

/** Runs the gate; returns `{ problems, blocking, strict, version, ledger, meeting, evidence }` (the gate fails when problems is non-empty). */
export function runGate(root = defaultRoot, { release, date } = {}) {
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const strict = release === true || isReleaseVersion(version);
  const ledger = loadLedger(root);
  const problems = [...validateLedger(ledger)];
  if (date !== undefined && !isDate(date)) problems.push(`--date ${date} is not YYYY-MM-DD`);
  const blockers = checkBlockers(root);
  problems.push(...blockers.problems);

  // A meeting pass that is stale, unrelated or incomplete counts as not passed for the notes rule.
  const meeting = meetingEvidence(root, ledger, isDate(date) ? { date } : {});
  const notesLedger =
    meeting.proven || !Array.isArray(ledger?.checks)
      ? ledger
      : {
          ...ledger,
          checks: ledger.checks.map((check) =>
            check?.id === MEETING_CHECK_ID ? { ...check, status: `${NOT_PROVEN}: ${meeting.reason}` } : check,
          ),
        };

  const blocking = [
    ...blockers.open.map((one) => `persona finding open and not accepted by the operator: ${one}`),
    ...checkReleaseNotes(root, notesLedger),
  ];
  if (releaseNotesFiles(root).length === 0)
    blocking.push('release notes: none found (CHANGELOG.md, RELEASE_NOTES.md or docs/release-notes/)');
  if (strict) problems.push(...blocking);
  return { problems, blocking, strict, version, ledger, meeting, evidence: blockers.evidence };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const release = args.includes('--release');
  const dateAt = args.indexOf('--date');
  const date = dateAt === -1 ? undefined : (args[dateAt + 1] ?? '');
  const rootArg = args.find((arg, at) => !arg.startsWith('--') && (dateAt === -1 || at !== dateAt + 1));
  const root = rootArg ? resolve(rootArg) : defaultRoot;
  const { problems, blocking, strict, version, ledger, meeting, evidence } = runGate(root, { release, date });
  const checks = Array.isArray(ledger?.checks) ? ledger.checks : [];
  for (const check of checks) {
    process.stdout.write(
      `release-gate: live check ${check.id}: ${check.status}${check.date ? ` ${check.date}` : ''}\n`,
    );
  }
  process.stdout.write(
    meeting.proven
      ? `release-gate: meeting claim proven live: ${meeting.reason}\n`
      : `release-gate: meeting claim ${NOT_PROVEN}: ${meeting.reason}\n`,
  );
  for (const line of evidence) process.stdout.write(`release-gate: persona finding ${line}\n`);
  for (const problem of problems) process.stderr.write(`release-gate: ${problem}\n`);
  if (problems.length > 0) {
    process.stderr.write(`release-gate: FAILED for ${version}${strict ? ' (release)' : ''}\n`);
    process.exit(1);
  }
  if (!strict) {
    for (const one of blocking) process.stdout.write(`release-gate: would block a release: ${one}\n`);
    process.stdout.write(
      `release-gate: ok for ${version} (not a release version; ${blocking.length} item(s) would block a release)\n`,
    );
  } else {
    process.stdout.write(`release-gate: ok for release ${version}\n`);
  }
}
