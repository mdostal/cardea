// The test step of scripts/verify reruns, once, only the test files whose worker crashed.
// The unit tests feed run reports to the decision functions; the end-to-end tests run the
// script on a scratch vitest project whose files crash, fail or pass. Those fixtures crash
// with SIGKILL, which writes no core dump, so the suite adds nothing to the host's crash dumps.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  CRASH_SIGNALS,
  classifyRun,
  judgeRerun,
  parseWorkerCrash,
  planAfterFirstRun,
  type RunReport,
} from '../../scripts/test-rerun-crashed.mjs';

const script = fileURLToPath(new URL('../../scripts/test-rerun-crashed.mjs', import.meta.url));

const ROOT = '/repo';
const A = '/repo/test/a.test.ts';
const B = '/repo/test/b.test.ts';
const C = '/repo/test/c.test.ts';

const crashError = (signal: string, files: string[]) => ({
  message: '[vitest-pool]: Worker forks emitted error.',
  cause: `Worker exited unexpectedly with signal ${signal} during started state while running test file${
    files.length === 1 ? '' : 's'
  } ${files.join(', ')}`,
});

const passed = (file: string) => ({ file, state: 'passed', failedTests: [], errors: [] });
const crashedModule = (file: string) => ({ file, state: 'pending', failedTests: [], errors: [] });
const failedModule = (file: string) => ({ file, state: 'failed', failedTests: ['adds up'], errors: [] });

describe('parseWorkerCrash', () => {
  it('reads the signal and the file from the pool error vitest reports', () => {
    expect(parseWorkerCrash(crashError('SIGSEGV', [A]))).toEqual({ signal: 'SIGSEGV', files: [A] });
  });

  it('reads several files and an exit code before the signal', () => {
    const error = {
      message: '[vitest-pool]: Worker threads emitted error.',
      cause: `Worker exited unexpectedly with exit code 139 signal SIGBUS during started state while running test files ${A}, ${B}`,
    };
    expect(parseWorkerCrash(error)).toEqual({ signal: 'SIGBUS', files: [A, B] });
  });

  it('ignores an exit without a signal and errors that are not a worker exit', () => {
    expect(
      parseWorkerCrash({
        message: '[vitest-pool]: Worker forks emitted error.',
        cause: `Worker exited unexpectedly with exit code 1 during started state while running test file ${A}`,
      }),
    ).toBeNull();
    expect(parseWorkerCrash({ message: 'AssertionError: expected 1 to be 2', cause: null })).toBeNull();
    expect(parseWorkerCrash({ message: '[vitest-pool]: Worker forks emitted error.', cause: 'EPIPE' })).toBeNull();
  });

  it('counts the crash signals named in the ticket', () => {
    for (const signal of ['SIGSEGV', 'SIGBUS', 'SIGABRT']) expect(CRASH_SIGNALS).toContain(signal);
    expect(CRASH_SIGNALS).not.toContain('SIGTERM');
    expect(CRASH_SIGNALS).not.toContain('SIGINT');
  });
});

describe('classifyRun', () => {
  it('sorts crashed, failed and unfinished files and other errors', () => {
    const report: RunReport = {
      modules: [crashedModule(A), failedModule(B), { file: C, state: 'queued', failedTests: [], errors: [] }],
      errors: [crashError('SIGSEGV', [A]), { message: 'Error: boom in teardown', cause: null }],
    };
    expect(classifyRun(report)).toEqual({
      crashed: [{ file: A, signal: 'SIGSEGV' }],
      failed: [B],
      unfinished: [C],
      otherErrors: ['Error: boom in teardown'],
    });
  });

  it('never counts a file that failed a test as crashed, even when its worker crashed', () => {
    const report: RunReport = { modules: [failedModule(A)], errors: [crashError('SIGSEGV', [A])] };
    expect(classifyRun(report).crashed).toEqual([]);
    expect(classifyRun(report).failed).toEqual([A]);
  });

  it('treats a stop on a signal that is not a crash as another error', () => {
    const report: RunReport = { modules: [crashedModule(A)], errors: [crashError('SIGTERM', [A])] };
    const result = classifyRun(report);
    expect(result.crashed).toEqual([]);
    expect(result.otherErrors).toHaveLength(1);
    expect(result.unfinished).toEqual([A]);
  });

  it('treats a crash naming a file the run does not know as another error', () => {
    const report: RunReport = { modules: [passed(A)], errors: [crashError('SIGSEGV', ['/elsewhere/x.test.ts'])] };
    expect(classifyRun(report).otherErrors).toHaveLength(1);
  });
});

describe('planAfterFirstRun', () => {
  it('passes a clean run without printing anything', () => {
    expect(planAfterFirstRun(0, { modules: [passed(A)], errors: [] }, ROOT)).toEqual({ action: 'pass', lines: [] });
  });

  it('reruns only the crashed file when nothing else failed', () => {
    const report: RunReport = { modules: [crashedModule(A), passed(B)], errors: [crashError('SIGSEGV', [A])] };
    expect(planAfterFirstRun(1, report, ROOT)).toEqual({
      action: 'rerun',
      files: [{ file: A, signal: 'SIGSEGV' }],
      lines: [
        'worker crashed with SIGSEGV while running test/a.test.ts; no test in it failed',
        'rerunning 1 crashed test file once: test/a.test.ts',
      ],
    });
  });

  it('never reruns an assertion failure', () => {
    expect(planAfterFirstRun(1, { modules: [failedModule(A), passed(B)], errors: [] }, ROOT)).toEqual({
      action: 'fail',
      lines: [],
    });
  });

  it('reruns nothing when a crash comes with a failed file, and says why', () => {
    const report: RunReport = { modules: [crashedModule(A), failedModule(B)], errors: [crashError('SIGABRT', [A])] };
    expect(planAfterFirstRun(1, report, ROOT)).toEqual({
      action: 'fail',
      lines: [
        'worker crashed with SIGABRT while running test/a.test.ts; no test in it failed',
        'not rerunning the crashed files: 1 test file failed; the step fails',
      ],
    });
  });

  it('reruns nothing when the run had another error or a file that did not finish', () => {
    const report: RunReport = {
      modules: [crashedModule(A), { file: B, state: 'pending', failedTests: [], errors: [] }],
      errors: [crashError('SIGSEGV', [A]), { message: 'Error: leaked handle', cause: null }],
    };
    const plan = planAfterFirstRun(1, report, ROOT);
    expect(plan.action).toBe('fail');
    expect(plan.lines.at(-1)).toBe(
      'not rerunning the crashed files: 1 test file did not finish, 1 other error; the step fails',
    );
  });

  it('fails without a report', () => {
    expect(planAfterFirstRun(1, null, ROOT)).toEqual({
      action: 'fail',
      lines: ['vitest exited with code 1 and wrote no run report; nothing is rerun'],
    });
  });
});

describe('judgeRerun', () => {
  const files = [{ file: A, signal: 'SIGSEGV' }];

  it('passes when every rerun file passed', () => {
    expect(judgeRerun(files, 0, { modules: [passed(A)], errors: [] }, ROOT)).toEqual({
      pass: true,
      lines: [
        'rerun passed: test/a.test.ts',
        'the step passes: 1 test file crashed on the first run and passed on the rerun; no test failed',
      ],
    });
  });

  it('fails when the rerun crashes again', () => {
    const verdict = judgeRerun(files, 1, { modules: [crashedModule(A)], errors: [crashError('SIGSEGV', [A])] }, ROOT);
    expect(verdict).toEqual({
      pass: false,
      lines: [
        'rerun failed: test/a.test.ts crashed again with SIGSEGV',
        "the step fails after rerunning 1 test file that crashed (vitest exit code 1); the first run's output is above",
      ],
    });
  });

  it('fails when a test fails on the rerun', () => {
    const verdict = judgeRerun(files, 1, { modules: [failedModule(A)], errors: [] }, ROOT);
    expect(verdict.pass).toBe(false);
    expect(verdict.lines[0]).toBe('rerun failed: test/a.test.ts (failed)');
  });

  it('fails when the file did not run or vitest wrote no report', () => {
    expect(judgeRerun(files, 1, { modules: [], errors: [] }, ROOT).lines[0]).toBe(
      'rerun failed: test/a.test.ts did not run',
    );
    expect(judgeRerun(files, 1, null, ROOT).pass).toBe(false);
  });
});

describe('scripts/test-rerun-crashed.mjs end to end', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'cardea-rerun-crashed-'));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  // A test that kills its own worker: on every run, or only until it has left a marker.
  const killer = (once: boolean) => `import { existsSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
const marker = new URL('../crashed', import.meta.url);
it('runs', () => {
  if (${once ? '!existsSync(marker)' : 'true'}) {
    writeFileSync(marker, '');
    process.kill(process.pid, 'SIGKILL');
  }
  expect(1).toBe(1);
});
`;
  const passing = `import { expect, it } from 'vitest';
it('passes', () => { expect(1).toBe(1); });
`;
  const failing = `import { expect, it } from 'vitest';
it('adds up', () => { expect(1 + 1).toBe(3); });
`;

  function run(name: string, files: Record<string, string>) {
    const root = join(scratch, name);
    mkdirSync(join(root, 'test'), { recursive: true });
    for (const [file, body] of Object.entries(files)) writeFileSync(join(root, 'test', file), body);
    // The nested vitest must not think it is a worker of this one.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('VITEST')));
    // CI=1 colours the output even when it is piped, and the checks below read it as plain text.
    env.NO_COLOR = '1';
    const result = spawnSync(process.execPath, [script, '--root', root], { cwd: root, encoding: 'utf8', env });
    const output = `${result.stdout}${result.stderr}`;
    const lines = output.split('\n').filter((line) => line.startsWith('verify test: '));
    return { status: result.status, output, lines };
  }

  it('reruns a file that crashed once and passes the step', () => {
    const { status, lines, output } = run('crash-once', { 'crash.test.ts': killer(true), 'ok.test.ts': passing });
    expect(output).toContain('Worker exited unexpectedly with signal SIGKILL');
    expect(lines).toEqual([
      'verify test: worker crashed with SIGKILL while running test/crash.test.ts; no test in it failed',
      'verify test: rerunning 1 crashed test file once: test/crash.test.ts',
      'verify test: rerun passed: test/crash.test.ts',
      'verify test: the step passes: 1 test file crashed on the first run and passed on the rerun; no test failed',
    ]);
    expect(status).toBe(0);
  });

  it('fails the step when the rerun crashes again, keeping the first output', () => {
    const { status, lines, output } = run('crash-always', { 'crash.test.ts': killer(false), 'ok.test.ts': passing });
    expect(status).not.toBe(0);
    expect(output.split('Worker exited unexpectedly with signal SIGKILL').length - 1).toBe(2);
    expect(lines).toEqual([
      'verify test: worker crashed with SIGKILL while running test/crash.test.ts; no test in it failed',
      'verify test: rerunning 1 crashed test file once: test/crash.test.ts',
      'verify test: rerun failed: test/crash.test.ts crashed again with SIGKILL',
      "verify test: the step fails after rerunning 1 test file that crashed (vitest exit code 1); the first run's output is above",
    ]);
  });

  it('never reruns an assertion failure', () => {
    const { status, lines, output } = run('assertion', { 'fail.test.ts': failing, 'ok.test.ts': passing });
    expect(status).not.toBe(0);
    expect(output).toContain('AssertionError');
    expect(output.match(/ RUN {2}v/g)).toHaveLength(1);
    expect(lines).toEqual([]);
  });

  it('reruns nothing when a crash comes with an assertion failure', () => {
    const { status, lines, output } = run('crash-and-assertion', {
      'crash.test.ts': killer(true),
      'fail.test.ts': failing,
    });
    expect(status).not.toBe(0);
    expect(output.match(/ RUN {2}v/g)).toHaveLength(1);
    expect(lines).toEqual([
      'verify test: worker crashed with SIGKILL while running test/crash.test.ts; no test in it failed',
      'verify test: not rerunning the crashed files: 1 test file failed; the step fails',
    ]);
  });

  it('passes a clean run once and prints no rerun lines', () => {
    const { status, lines, output } = run('clean', { 'ok.test.ts': passing });
    expect(status).toBe(0);
    expect(output.match(/ RUN {2}v/g)).toHaveLength(1);
    expect(lines).toEqual([]);
  });
});
