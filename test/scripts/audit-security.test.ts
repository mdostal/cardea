// Runs scripts/audit-security as scripts/verify does (the first four steps have run as verify steps of their
// own), on a PATH that holds what the script itself needs and none of the four outside tools. The tools are
// then added as stand-ins that record how they were called.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
const script = join(root, 'scripts', 'audit-security');
const found = (name: string) => execFileSync('bash', ['-c', `command -v ${name}`], { encoding: 'utf8' }).trim();
const bash = found('bash');
const NEEDED = ['bash', 'git', 'grep', 'dirname', 'tar', 'mktemp', 'rm', 'ls'].map(
  (name) => [name, found(name)] as const,
);

type Tool = 'shellcheck' | 'hadolint' | 'gitleaks' | 'semgrep';
const work = mkdtempSync(join(tmpdir(), 'cardea-audit-security-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function audit(options: { stubs?: Partial<Record<Tool, number>>; require?: string } = {}) {
  const dir = mkdtempSync(join(work, 'run-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  for (const [name, path] of NEEDED) symlinkSync(path, join(bin, name));
  symlinkSync(process.execPath, join(bin, 'node'));
  for (const [tool, exit] of Object.entries(options.stubs ?? {})) {
    const copy = tool === 'gitleaks' ? `ls -A "$2" >"${dir}/gitleaks.copy"\n` : '';
    writeFileSync(join(bin, tool), `#!${bash}\nprintf '%s\\n' "$@" >"${dir}/${tool}.args"\n${copy}exit ${exit}\n`);
    chmodSync(join(bin, tool), 0o755);
  }
  const result = spawnSync(bash, [script], {
    cwd: root,
    encoding: 'utf8',
    env: {
      PATH: bin,
      HOME: dir,
      TMPDIR: dir,
      CARDEA_VERIFY_STEP: 'audit-security',
      ...(options.require === undefined ? {} : { CARDEA_REQUIRE_SECURITY_TOOLS: options.require }),
    },
  });
  const lines = result.stdout.split('\n');
  // A step that fails for a reason of the host (git refusing the folder, tar) says why in the assertion message.
  const summary = lines.slice(lines.indexOf('== audit-security: summary ==') + 1).filter(Boolean);
  const args = (tool: Tool) =>
    readFileSync(join(dir, `${tool}.args`), 'utf8')
      .split('\n')
      .filter(Boolean);
  return { status: result.status, stderr: result.stderr, summary, args, dir };
}

describe('scripts/audit-security, the outside tools', () => {
  it('reports a tool that is not installed as skipped, and passes', () => {
    const run = audit();
    expect(run.summary).toEqual([
      'lockfile PASS',
      'shell-scripts SKIP (shellcheck is not installed)',
      'container-files SKIP (hadolint is not installed)',
      'secrets SKIP (gitleaks is not installed)',
      'rule-packs SKIP (semgrep is not installed)',
      'audit-security: ok; a skipped step needs its tool (see the head of scripts/audit-security)',
    ]);
    expect(run.status).toBe(0);
  }, 60_000);

  it('fails on a missing tool that CARDEA_REQUIRE_SECURITY_TOOLS names', () => {
    const all = audit({ require: 'all' });
    expect(all.status).toBe(1);
    expect(all.summary.filter((line) => line.includes('FAIL'))).toEqual([
      'shell-scripts FAIL (required, and shellcheck is not installed)',
      'container-files FAIL (required, and hadolint is not installed)',
      'secrets FAIL (required, and gitleaks is not installed)',
      'rule-packs FAIL (required, and semgrep is not installed)',
    ]);
    expect(all.stderr).toContain('audit-security: FAILED');

    const two = audit({ require: 'gitleaks,hadolint' });
    expect(two.status).toBe(1);
    expect(two.summary.slice(1, 5)).toEqual([
      'shell-scripts SKIP (shellcheck is not installed)',
      'container-files FAIL (required, and hadolint is not installed)',
      'secrets FAIL (required, and gitleaks is not installed)',
      'rule-packs SKIP (semgrep is not installed)',
    ]);
  }, 60_000);

  it('runs each installed tool over the tracked files of its kind', () => {
    const run = audit({ stubs: { shellcheck: 0, hadolint: 0, gitleaks: 0, semgrep: 0 }, require: 'all' });
    expect(run.summary, run.stderr).toEqual([
      'lockfile PASS',
      'shell-scripts PASS',
      'container-files PASS',
      'secrets PASS',
      'rule-packs PASS',
      'audit-security: ok',
    ]);
    expect(run.status).toBe(0);

    const shell = run.args('shellcheck');
    expect(shell.slice(0, 3)).toEqual(['-x', '-S', 'warning']);
    // Scripts with no file ending are found by their first line; other kinds of file are not handed over.
    expect(shell).toEqual(
      expect.arrayContaining(['scripts/live-acceptance', 'scripts/verify', 'scripts/hooks/pre-commit']),
    );
    expect(shell.slice(3).filter((path) => /\.(?:mjs|ts|json|md)$/.test(path))).toEqual([]);

    expect(run.args('hadolint').sort()).toEqual(['Dockerfile']);

    // gitleaks reads a copy of the tracked files, so nothing untracked or built is read, and the copy is removed.
    const [mode, copy, ...rest] = run.args('gitleaks');
    expect(mode).toBe('dir');
    expect(rest).toEqual(['--redact', '--no-banner', '--config', '.gitleaks.toml']);
    const copied = readFileSync(join(run.dir, 'gitleaks.copy'), 'utf8').split('\n');
    expect(copied).toEqual(expect.arrayContaining(['package.json', 'scripts', 'apps']));
    expect(copied).not.toContain('node_modules');
    expect(copied).not.toContain('.git');
    expect(copy?.startsWith(run.dir)).toBe(true);
    expect(readdirSync(run.dir).filter((name) => name.startsWith('cardea-gitleaks'))).toEqual([]);

    expect(run.args('semgrep')).toEqual(expect.arrayContaining(['scan', '--error', '--metrics=off']));
  }, 60_000);

  it('fails when a tool finds something, and still runs the others', () => {
    const run = audit({ stubs: { shellcheck: 0, hadolint: 1, gitleaks: 0, semgrep: 0 } });
    expect(run.status).toBe(1);
    expect(run.summary.slice(0, 5), run.stderr).toEqual([
      'lockfile PASS',
      'shell-scripts PASS',
      'container-files FAIL',
      'secrets PASS',
      'rule-packs PASS',
    ]);
  }, 60_000);
});
