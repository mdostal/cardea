#!/usr/bin/env node
// The test step of scripts/verify (`npm run test:verify`). Runs `vitest run` once, with the
// default reporter and scripts/vitest-run-report.mjs, which writes a JSON report of the run.
// When the run fails only because test workers crashed (the worker exited on a crash signal,
// "Worker exited unexpectedly with signal SIGSEGV ..."), it reruns those test files once.
// A file that failed a test or an assertion is never rerun, and nothing is rerun when any
// other file failed or the run had any other error. The step passes when the first run passes,
// or when the rerun passes; a rerun that crashes again or fails fails the step, and the first
// run's output stays above. Every line it prints starts with "verify test:".
// `npm test` is plain `vitest run` and never reruns anything.
//
//   node scripts/test-rerun-crashed.mjs [vitest arguments...]   # e.g. --root <dir>

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Signals that mean the worker process crashed (or the kernel killed it), not that a test failed. */
export const CRASH_SIGNALS = Object.freeze(['SIGSEGV', 'SIGBUS', 'SIGABRT', 'SIGILL', 'SIGFPE', 'SIGTRAP', 'SIGKILL']);

const POOL_ERROR = /^\[vitest-pool\]: Worker \S+ emitted error\.$/;
const WORKER_EXIT =
  /^Worker exited unexpectedly with (?:exit code -?\d+ )?signal (SIG[A-Z0-9]+) during \S+ state while running test files? (.+)$/s;

const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/**
 * Reads a worker crash from one unhandled error of the run.
 * @param {{ message: string, cause: string | null }} error
 * @returns {{ signal: string, files: string[] } | null} null when the error is not a worker exit on a signal
 */
export function parseWorkerCrash(error) {
  let text = null;
  if (POOL_ERROR.test(error.message) && error.cause != null) text = error.cause;
  else if (error.message.startsWith('Worker exited unexpectedly')) text = error.message;
  if (text == null) return null;
  const match = WORKER_EXIT.exec(text.trim());
  if (!match) return null;
  return { signal: match[1], files: match[2].split(', ') };
}

/**
 * Sorts a run report into files that crashed (and failed nothing else), files that failed,
 * files that did not finish for no known reason, and errors that are not a worker crash.
 * @param {RunReport} report
 */
export function classifyRun(report) {
  const byFile = new Map(report.modules.map((module) => [module.file, module]));
  /** @type {Map<string, string>} */
  const crashSignal = new Map();
  /** @type {string[]} */
  const otherErrors = [];
  for (const error of report.errors) {
    const crash = parseWorkerCrash(error);
    if (!crash || !CRASH_SIGNALS.includes(crash.signal) || !crash.files.every((file) => byFile.has(file))) {
      otherErrors.push(error.cause ? `${error.message} (${error.cause})` : error.message);
      continue;
    }
    for (const file of crash.files) crashSignal.set(file, crash.signal);
  }
  const failed = report.modules
    .filter((module) => module.state === 'failed' || module.failedTests.length > 0 || module.errors.length > 0)
    .map((module) => module.file);
  const failedSet = new Set(failed);
  const crashed = [...crashSignal].filter(([file]) => !failedSet.has(file)).map(([file, signal]) => ({ file, signal }));
  const unfinished = report.modules
    .filter(
      (module) =>
        !['passed', 'skipped'].includes(module.state) && !failedSet.has(module.file) && !crashSignal.has(module.file),
    )
    .map((module) => module.file);
  return { crashed, failed, unfinished, otherErrors };
}

/**
 * Decides what to do after the first run.
 * @param {number} exitCode the first run's exit code
 * @param {RunReport | null} report null when vitest wrote no report
 */
export function planAfterFirstRun(exitCode, report, cwd = process.cwd()) {
  if (exitCode === 0) return { action: 'pass', lines: [] };
  if (report == null) {
    return { action: 'fail', lines: [`vitest exited with code ${exitCode} and wrote no run report; nothing is rerun`] };
  }
  const { crashed, failed, unfinished, otherErrors } = classifyRun(report);
  if (crashed.length === 0) return { action: 'fail', lines: [] };
  const lines = crashed.map(
    ({ file, signal }) => `worker crashed with ${signal} while running ${relative(cwd, file)}; no test in it failed`,
  );
  const blockers = [];
  if (failed.length > 0) blockers.push(`${plural(failed.length, 'test file')} failed`);
  if (unfinished.length > 0) blockers.push(`${plural(unfinished.length, 'test file')} did not finish`);
  if (otherErrors.length > 0) blockers.push(plural(otherErrors.length, 'other error'));
  if (blockers.length > 0) {
    lines.push(`not rerunning the crashed files: ${blockers.join(', ')}; the step fails`);
    return { action: 'fail', lines };
  }
  const names = crashed.map(({ file }) => relative(cwd, file)).join(', ');
  lines.push(`rerunning ${plural(crashed.length, 'crashed test file')} once: ${names}`);
  return { action: 'rerun', files: crashed, lines };
}

/**
 * Judges the rerun: it passes only when vitest exits 0 and every rerun file passed.
 * @param {Array<{ file: string, signal: string }>} files the files that were rerun
 * @param {number} exitCode the rerun's exit code
 * @param {RunReport | null} report
 */
export function judgeRerun(files, exitCode, report, cwd = process.cwd()) {
  const count = plural(files.length, 'test file');
  if (report == null) {
    return {
      pass: false,
      lines: [
        `rerun failed: vitest exited with code ${exitCode} and wrote no run report`,
        `the step fails after rerunning ${count} that crashed; the first run's output is above`,
      ],
    };
  }
  const crashedAgain = new Map(classifyRun(report).crashed.map(({ file, signal }) => [file, signal]));
  const byFile = new Map(report.modules.map((module) => [module.file, module]));
  const lines = files.map(({ file }) => {
    const name = relative(cwd, file);
    const module = byFile.get(file);
    if (crashedAgain.has(file)) return `rerun failed: ${name} crashed again with ${crashedAgain.get(file)}`;
    if (!module) return `rerun failed: ${name} did not run`;
    if (module.state === 'passed') return `rerun passed: ${name}`;
    return `rerun failed: ${name} (${module.state})`;
  });
  const pass = exitCode === 0 && files.every(({ file }) => byFile.get(file)?.state === 'passed');
  lines.push(
    pass
      ? `the step passes: ${count} crashed on the first run and passed on the rerun; no test failed`
      : `the step fails after rerunning ${count} that crashed (vitest exit code ${exitCode}); the first run's output is above`,
  );
  return { pass, lines };
}

/** @typedef {{ modules: Array<{ file: string, state: string, failedTests: string[], errors: string[] }>, errors: Array<{ message: string, cause: string | null }> }} RunReport */

const reporterPath = fileURLToPath(new URL('./vitest-run-report.mjs', import.meta.url));

function say(lines) {
  for (const line of lines) process.stdout.write(`verify test: ${line}\n`);
}

// No shell: vitest runs as `node <vitest.mjs> run ...` with an argument array.
function runVitest(vitest, args, reportFile) {
  const result = spawnSync(
    process.execPath,
    [vitest, 'run', '--reporter=default', `--reporter=${reporterPath}`, ...args],
    {
      stdio: 'inherit',
      env: { ...process.env, CARDEA_TEST_RUN_REPORT: reportFile },
    },
  );
  let report = null;
  try {
    report = JSON.parse(readFileSync(reportFile, 'utf8'));
  } catch {
    report = null;
  }
  return { exitCode: result.status ?? 1, report };
}

function main() {
  const args = process.argv.slice(2);
  const vitest = join(createRequire(import.meta.url).resolve('vitest/package.json'), '..', 'vitest.mjs');
  const scratch = mkdtempSync(join(tmpdir(), 'cardea-test-run-'));
  try {
    const first = runVitest(vitest, args, join(scratch, 'first.json'));
    const plan = planAfterFirstRun(first.exitCode, first.report);
    say(plan.lines);
    if (plan.action === 'pass') return 0;
    if (plan.action === 'fail') return first.exitCode || 1;
    const rerun = runVitest(vitest, [...args, ...plan.files.map(({ file }) => file)], join(scratch, 'rerun.json'));
    const verdict = judgeRerun(plan.files, rerun.exitCode, rerun.report);
    say(verdict.lines);
    return verdict.pass ? 0 : rerun.exitCode || first.exitCode || 1;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
