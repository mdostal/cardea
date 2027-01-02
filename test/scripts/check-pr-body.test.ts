// Runs scripts/check-pr-body inside a scratch git repository (under TMPDIR, with a
// bare origin whose dev is the gate base) against PR body files built around that
// repository's HEAD. The check itself is dostal-tools' shared check-pr-body (PANT-4779).
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/check-pr-body', import.meta.url));

const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' }).trim();
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'cardea-prbody-'));
  const repo = join(root, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'feature', repo], { env: gitEnv });
  writeFileSync(join(repo, 'file.txt'), 'content\n');
  git(repo, 'add', 'file.txt');
  git(repo, 'commit', '-q', '-m', 'one');
  const origin = join(root, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', origin], { env: gitEnv });
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/dev');
  git(repo, 'fetch', '-q', 'origin');
  const base = git(repo, 'rev-parse', 'origin/dev');
  writeFileSync(join(repo, 'file.txt'), 'two\n');
  git(repo, 'commit', '-q', '-am', 'two');
  return { root, repo, base, head: git(repo, 'rev-parse', 'HEAD') };
}

function block(line: string, verifyResult = 'pass') {
  return [
    '<!-- pantheon-gate -->',
    line,
    '| step | result |',
    '|---|---|',
    `| verify | ${verifyResult} |`,
    '<!-- /pantheon-gate -->',
  ].join('\n');
}

function check(body: string, upper = false) {
  const { root, repo, base, head } = setup();
  const file = join(root, 'body with space.md');
  const filled = body.replaceAll('HEAD_SHA', head).replaceAll('BASE_SHA', base);
  writeFileSync(file, upper ? filled.replace(/[0-9a-f]{40}/g, (sha) => sha.toUpperCase()) : filled);
  return spawnSync('bash', [script, file], { cwd: repo, encoding: 'utf8', env: gitEnv });
}

const ticket = 'Closes PANT-2204.\n\nVERIFY OK 0123456789ab\n';

describe('scripts/check-pr-body', () => {
  it('passes a body with a ticket and a current GATE-PASS block', () => {
    const result = check(`${ticket}\n${block(`GATE-PASS base=BASE_SHA head=HEAD_SHA`)}\n`);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  it('fails when the body names no ticket', () => {
    const result = check(`No ticket here.\n\n${block(`GATE-PASS base=BASE_SHA head=HEAD_SHA`)}\n`);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/ticket/);
  });

  it('fails when the body has no gate block', () => {
    const result = check(ticket);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/pantheon-gate/);
  });

  it('fails on a GATE-FAIL line', () => {
    const result = check(`${ticket}\n${block(`GATE-FAIL base=BASE_SHA head=HEAD_SHA`, 'fail')}\n`);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/GATE-FAIL/);
  });

  it('fails when the block head is another sha', () => {
    const result = check(`${ticket}\n${block(`GATE-PASS base=BASE_SHA head=${'b'.repeat(40)}`)}\n`);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/head/);
  });

  it('fails when the block base is not origin/dev', () => {
    const result = check(`${ticket}\n${block(`GATE-PASS base=${'a'.repeat(40)} head=HEAD_SHA`)}\n`);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/base .* is not origin\/dev/);
  });

  it('accepts the verify row and the shas in any case', () => {
    const result = check(`${ticket}\n${block('GATE-PASS base=BASE_SHA head=HEAD_SHA', 'PASS')}\n`, true);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  it('fails on two GATE-PASS lines', () => {
    const line = 'GATE-PASS base=BASE_SHA head=HEAD_SHA';
    const result = check(`${ticket}\n${block(`${line}\n${line}`)}\n`);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/more than one GATE-PASS/);
  });

  it('fails when the verify row is not pass', () => {
    const result = check(`${ticket}\n${block(`GATE-PASS base=BASE_SHA head=HEAD_SHA`, 'fail')}\n`);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/verify/);
  });

  it('fails when the gate lines sit outside the markers', () => {
    const outside = [
      `GATE-PASS base=BASE_SHA head=HEAD_SHA`,
      '| step | result |',
      '|---|---|',
      '| verify | pass |',
      '<!-- pantheon-gate -->',
      '<!-- /pantheon-gate -->',
    ].join('\n');
    const result = check(`${ticket}\n${outside}\n`);
    expect(result.status).not.toBe(0);
  });

  it('fails when the body file does not exist', () => {
    const { repo } = setup();
    const result = spawnSync('bash', [script, join(repo, 'missing.md')], { cwd: repo, encoding: 'utf8', env: gitEnv });
    expect(result.status).not.toBe(0);
  });
});
