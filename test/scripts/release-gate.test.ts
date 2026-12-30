// PANT-2782: the release gate fails a release while a persona finding that blocked personas is open and
// not accepted by the operator, or while release notes promise what no live check proved. Runs
// scripts/release-gate.mjs on the repository and on temp copies of the files it reads.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { loadLedger, recordCheck } from '../../scripts/live-checks.mjs';
import { isReleaseVersion } from '../../scripts/release-gate.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const script = join(repoRoot, 'scripts', 'release-gate.mjs');
const BLOCKERS = 'docs/research/persona-sim/blockers.yaml';

/** Every file the gate reads. */
const READ = [
  'package.json',
  'docs/live-checks.yaml',
  BLOCKERS,
  'docs/research/persona-sim/first/findings.json',
  'apps/receptionist/test/wizard-e2e/key-later.test.ts',
];

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function copy(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-release-gate-'));
  scratch.push(dir);
  for (const path of READ) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    cpSync(join(repoRoot, path), join(dir, path));
  }
  // Control mutable release state in the fixture, including after the release bump.
  edit(dir, 'package.json', () => JSON.stringify({ version: '0.1.0-dev.0' }));
  const ledger = loadLedger(dir);
  if (!ledger) throw new Error('Missing live checks');
  const notRun = { status: 'not_run', date: null, evidence: null, commit: undefined, measurements: undefined };
  for (const check of ledger.checks) Object.assign(check, notRun);
  writeFileSync(join(dir, 'docs/live-checks.yaml'), stringify(ledger));
  edit(dir, BLOCKERS, (text) => {
    const register = parse(text);
    for (const entry of register.findings) {
      if (entry.id !== 'f115') {
        Object.assign(entry, { status: 'open', accepted: null });
        delete entry.fixed_by;
        // A persona run is a file the copy does not have; the tests that need one write their own.
        delete entry.run;
      }
    }
    return stringify(register);
  });
  return dir;
}

function edit(dir: string, path: string, change: (text: string) => string): void {
  const file = join(dir, path);
  writeFileSync(file, change(readFileSync(file, 'utf8')));
}

function gate(root?: string, ...flags: string[]): { status: number | null; stdout: string; stderr: string } {
  const args = [script, ...flags, ...(root === undefined ? [] : [root])];
  const run = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

/** Sets the root version of a copy to a release version. */
function asRelease(dir: string): void {
  edit(dir, 'package.json', () => JSON.stringify({ version: '0.1.0' }));
}

/** Marks every open finding in a copy as accepted by the operator. */
function acceptAll(dir: string): void {
  edit(dir, BLOCKERS, (text) => {
    const register = parse(text);
    for (const entry of register.findings) {
      if (entry.status === 'open') entry.accepted = { by: 'operator', date: '2026-12-16', where: 'PANT-0000 test' };
    }
    return stringify(register);
  });
}

describe('release gate', () => {
  it('a -dev version reports what would block a release and passes', () => {
    const repo = gate(copy());
    expect(repo.stderr).toBe('');
    expect(repo.status).toBe(0);
    expect(repo.stdout).toContain('would block a release: persona finding open and not accepted by the operator: f04');
    expect(repo.stdout).toContain('live check first-receptionist-acceptance: not_run');
  });

  it('a release fails while a finding that blocked personas is open and not accepted', () => {
    const dir = copy();
    asRelease(dir);
    writeFileSync(join(dir, 'CHANGELOG.md'), '## 0.1.0\n\n- First release.\n');
    const open = gate(dir);
    expect(open.status).toBe(1);
    expect(open.stderr).toContain('persona finding open and not accepted by the operator: f04');
    expect(open.stderr).not.toContain('f115');

    // --release is the same on a -dev version.
    expect(gate(copy(), '--release').status).toBe(1);

    // Accepted by the operator, every one: the gate passes.
    acceptAll(dir);
    const accepted = gate(dir);
    expect(accepted.stderr).toBe('');
    expect(accepted.status).toBe(0);
    expect(accepted.stdout).toContain('release-gate: ok for release 0.1.0');
  });

  it('an acceptance not made by the operator, or without a date, is refused', () => {
    const dir = copy();
    acceptAll(dir);
    edit(dir, BLOCKERS, (text) => text.replace('by: operator', 'by: an-agent'));
    const run = gate(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('accepted needs by: operator');
    const blank = copy();
    acceptAll(blank);
    edit(blank, BLOCKERS, (text) => text.replace('where: PANT-0000 test', "where: ''"));
    expect(gate(blank).status).toBe(1);
  });

  it('a release fails on missing release notes and on notes that promise an unproven behaviour', () => {
    const dir = copy();
    asRelease(dir);
    acceptAll(dir);
    const none = gate(dir);
    expect(none.status).toBe(1);
    expect(none.stderr).toContain('release notes: none found');

    writeFileSync(join(dir, 'RELEASE_NOTES.md'), 'Cardea joins Google Meet meetings.\n');
    const claimed = gate(dir);
    expect(claimed.status).toBe(1);
    expect(claimed.stderr).toContain('meeting-live-check');

    writeFileSync(join(dir, 'RELEASE_NOTES.md'), 'Cardea joins Google Meet meetings (not proven live).\n');
    expect(gate(dir).status).toBe(0);
  });

  it('the register must match its source findings, even on a -dev version', () => {
    const missing = copy();
    edit(missing, BLOCKERS, (text) => text.replace('- id: f119', '- id: f999'));
    const run = gate(missing);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('f999: not a finding with a blocked persona');
    expect(run.stderr).toContain('f119 blocked a persona');

    const counts = copy();
    edit(counts, 'docs/research/persona-sim/first/findings.json', (text) => {
      const source = JSON.parse(text) as { findings: Array<{ id: string; blockers: number }> };
      const f14 = source.findings.find((one) => one.id === 'f14');
      if (f14) f14.blockers = 2;
      return JSON.stringify(source);
    });
    expect(gate(counts).stderr).toContain('f14: counts');

    const fixedNoTest = copy();
    rmSync(join(fixedNoTest, 'apps/receptionist/test/wizard-e2e/key-later.test.ts'));
    expect(gate(fixedNoTest).stderr).toContain('does not exist');
  });

  it('shows a finding as the persona run it names found it, and refuses a run that does not back it (PANT-3698)', () => {
    const RUN = 'docs/research/persona-sim/newcomer-check/journey.json';
    const withRun = (dir: string, status: string, stopped: number, accepted: unknown = null) => {
      mkdirSync(join(dir, dirname(RUN)), { recursive: true });
      writeFileSync(
        join(dir, RUN),
        JSON.stringify({ finding: 'f04', date: '2026-12-28', personas: 15, stopped, allowed: 1, simulated: true }),
      );
      edit(dir, BLOCKERS, (text) => {
        const register = parse(text);
        const f04 = register.findings.find((entry: { id: string }) => entry.id === 'f04');
        Object.assign(f04, { status, run: RUN, accepted });
        if (status === 'fixed') {
          f04.fixed_by = { ticket: 'PANT-3698', test: 'apps/receptionist/test/wizard-e2e/key-later.test.ts' };
        }
        return stringify(register);
      });
    };

    const fixed = copy();
    withRun(fixed, 'fixed', 1);
    const passed = gate(fixed);
    expect(passed.stderr).toBe('');
    expect(passed.status).toBe(0);
    expect(passed.stdout).toContain(
      `release-gate: persona finding f04 fixed: 1 of 15 personas stopped before the setup page in ${RUN} (2026-12-28, within the allowed stops; at most 1 allowed)`,
    );
    expect(passed.stdout).not.toContain('not accepted by the operator: f04');

    // Still open: the run is shown and the finding still blocks a release.
    const open = copy();
    withRun(open, 'open', 5);
    const shown = gate(open);
    expect(shown.status).toBe(0);
    expect(shown.stdout).toContain('f04 open: 5 of 15 personas stopped before the setup page');
    expect(shown.stdout).toContain('still stops people');
    expect(shown.stdout).toContain('would block a release: persona finding open and not accepted by the operator: f04');

    // Fixed with more stops than allowed is refused, on a -dev version too.
    const tooMany = copy();
    withRun(tooMany, 'fixed', 2);
    const refused = gate(tooMany);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('fixed, but 2 of 15 personas stopped');

    // A run that is not there, or is about another finding, is refused.
    const missing = copy();
    withRun(missing, 'fixed', 0);
    rmSync(join(missing, RUN));
    expect(gate(missing).stderr).toContain(`run ${RUN} does not exist`);
    const other = copy();
    withRun(other, 'fixed', 0);
    edit(other, RUN, (text) => JSON.stringify({ ...JSON.parse(text), finding: 'f05' }));
    expect(gate(other).stderr).toContain('is not a run of f04');
  });

  it('the register names the persona run f04 was judged on, and the gate reads it (PANT-3698)', () => {
    const register = parse(readFileSync(join(repoRoot, BLOCKERS), 'utf8'));
    const f04 = register.findings.find((entry: { id: string }) => entry.id === 'f04');
    expect(f04.run).toBe('docs/research/persona-sim/newcomer-check/journey.json');
    const run = gate(repoRoot);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(`release-gate: persona finding f04 ${f04.status}:`);
  });

  it('only a version without a pre-release part is a release', () => {
    expect(isReleaseVersion('0.1.0')).toBe(true);
    expect(isReleaseVersion('1.12.3')).toBe(true);
    expect(isReleaseVersion('0.1.0-dev.0')).toBe(false);
    expect(isReleaseVersion('0.1.0-rc.1')).toBe(false);
  });
});

// PANT-3224 (OD4): a meeting claim needs a passing L1 at most seven days old on the release's own history.
describe('meeting claim evidence', () => {
  const git = (dir: string, ...args: string[]): string => {
    const run = spawnSync('git', ['-C', dir, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.invalid',
      },
    });
    if (run.status !== 0) throw new Error(run.stderr);
    return run.stdout.trim();
  };

  /** A release copy in its own git repository, with notes that claim meetings; returns it and its HEAD. */
  function release(notes = 'Cardea joins Google Meet meetings and answers there.\n'): { dir: string; head: string } {
    const dir = copy();
    asRelease(dir);
    acceptAll(dir);
    writeFileSync(join(dir, 'RELEASE_NOTES.md'), notes);
    git(dir, 'init', '-q', '-b', 'release');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'release');
    return { dir, head: git(dir, 'rev-parse', 'HEAD') };
  }

  const L1 = (date: string, overrides: Record<string, unknown> = {}) => ({
    level: 'L1',
    time: `${date}T10:00:00Z`,
    gate: 'strict',
    joined_after_s: 14.2,
    opening: { heard: true, reply_spoken: true },
    receive: { tester: 0.041, receptionist: 0.037 },
    turns: [1, 2, 3].map((n) => ({
      question: `q${n}`,
      heard: true,
      reply_spoken: true,
      first_audio_ms: 2100 + n * 100,
      receive_rms: 0.03,
    })),
    ...overrides,
  });

  function record(dir: string, result: Parameters<typeof recordCheck>[2]): void {
    edit(dir, 'docs/live-checks.yaml', (text) => recordCheck(text, 'meeting-live-check', result));
  }

  it('fresh evidence on the release history lets the notes claim meetings', () => {
    const { dir, head } = release();
    record(dir, {
      status: 'passed',
      date: '2026-12-20',
      evidence: 'PR #1 output',
      commit: head,
      measurements: L1('2026-12-20'),
    });
    const run = gate(dir, '--date', '2026-12-23');
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('meeting claim proven live: L1 passed on 2026-12-20');
  });

  it('stale evidence makes the claim "not proven live"', () => {
    const { dir, head } = release();
    record(dir, {
      status: 'passed',
      date: '2026-12-10',
      evidence: 'PR #1 output',
      commit: head,
      measurements: L1('2026-12-10'),
    });
    const run = gate(dir, '--date', '2026-12-23');
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('meeting claim not proven live: the L1 pass of 2026-12-10 is older than 7 days');
    expect(run.stderr).toContain('meeting-live-check');
    expect(run.stderr).toContain('mark it "not proven live"');
  });

  it('a failed run makes the claim "not proven live"', () => {
    const { dir, head } = release();
    record(dir, {
      status: 'failed',
      date: '2026-12-22',
      evidence: 'PR #1 output',
      commit: head,
      measurements: L1('2026-12-22', { reason: 'inconclusive: zero receive energy at the tester', turns: [] }),
    });
    const run = gate(dir, '--date', '2026-12-23');
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('meeting claim not proven live: the last L1 run is failed');
  });

  it('evidence from a commit outside the release history makes the claim "not proven live"', () => {
    const { dir } = release();
    git(dir, 'checkout', '-q', '-b', 'elsewhere');
    writeFileSync(join(dir, 'elsewhere.txt'), 'x\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'elsewhere');
    const unrelated = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'checkout', '-q', 'release');
    record(dir, {
      status: 'passed',
      date: '2026-12-22',
      evidence: 'PR #1 output',
      commit: unrelated,
      measurements: L1('2026-12-22'),
    });
    const run = gate(dir, '--date', '2026-12-23');
    expect(run.status).toBe(1);
    expect(run.stdout).toContain(`ran on ${unrelated}, which is not in this release's history`);
  });

  it('missing evidence makes the claim "not proven live", and a marked claim passes', () => {
    const { dir } = release();
    const run = gate(dir, '--date', '2026-12-23');
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('meeting claim not proven live: the last L1 run is not_run');
    writeFileSync(join(dir, 'RELEASE_NOTES.md'), 'Cardea joins Google Meet meetings (not proven live).\n');
    expect(gate(dir, '--date', '2026-12-23').status).toBe(0);
  });

  it('a release that claims no meeting is not held back by missing or stale evidence', () => {
    const { dir, head } = release('- Docs fixes.\n');
    expect(gate(dir, '--date', '2026-12-23').status).toBe(0);
    record(dir, {
      status: 'passed',
      date: '2026-11-01',
      evidence: 'PR #1 output',
      commit: head,
      measurements: L1('2026-11-01'),
    });
    const run = gate(dir, '--date', '2026-12-23');
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
  });

  it('a recorded pass that misses a deadline is refused by the ledger', () => {
    const { dir, head } = release();
    const late = L1('2026-12-22');
    const [, second] = late.turns as Array<{ first_audio_ms: number }>;
    if (second) second.first_audio_ms = 3400;
    expect(() =>
      record(dir, { status: 'passed', date: '2026-12-22', evidence: 'PR #1 output', commit: head, measurements: late }),
    ).toThrow('reply audio within 3000 ms');
    expect(() =>
      record(dir, {
        status: 'passed',
        date: '2026-12-22',
        evidence: 'PR #1 output',
        commit: 'main',
        measurements: L1('2026-12-22'),
      }),
    ).toThrow('needs the commit it ran on');
  });
});
