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
import { loadLedger } from '../../scripts/live-checks.mjs';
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
  for (const check of ledger.checks) Object.assign(check, { status: 'not_run', date: null, evidence: null });
  writeFileSync(join(dir, 'docs/live-checks.yaml'), stringify(ledger));
  edit(dir, BLOCKERS, (text) => {
    const register = parse(text);
    for (const entry of register.findings) {
      if (entry.id !== 'f115') Object.assign(entry, { status: 'open', accepted: null });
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

  it('only a version without a pre-release part is a release', () => {
    expect(isReleaseVersion('0.1.0')).toBe(true);
    expect(isReleaseVersion('1.12.3')).toBe(true);
    expect(isReleaseVersion('0.1.0-dev.0')).toBe(false);
    expect(isReleaseVersion('0.1.0-rc.1')).toBe(false);
  });
});
