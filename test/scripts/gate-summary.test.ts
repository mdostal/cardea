// Runs scripts/gate-summary inside a scratch git repository whose origin `dev`
// has moved ahead, with a stand-in verify script chosen through GATE_VERIFY.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/gate-summary', import.meta.url));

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

function commit(cwd: string, file: string, content: string, message: string) {
  writeFileSync(join(cwd, file), content);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', message);
}

// origin has `dev` with a base commit; work is a clone on a feature branch with
// one commit of its own; then origin's dev moves ahead with `devChange`.
function setup(devChange: { file: string; content: string }) {
  const root = mkdtempSync(join(tmpdir(), 'cardea-gate-'));
  const origin = join(root, 'origin');
  const work = join(root, 'work');
  execFileSync('git', ['init', '-q', '-b', 'dev', origin], { env: gitEnv });
  commit(origin, 'shared.txt', 'base\n', 'base');
  execFileSync('git', ['clone', '-q', origin, work], { env: gitEnv });
  git(work, 'checkout', '-q', '-b', 'feature');
  commit(work, 'shared.txt', 'feature\n', 'feature change');
  commit(origin, devChange.file, devChange.content, 'dev moves ahead');
  const verify = join(root, 'verify');
  writeFileSync(
    verify,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: bash parameter expansion
    '#!/usr/bin/env bash\necho verify-ran >> "$(dirname "$0")/verify.log"\nexit "${VERIFY_EXIT:-0}"\n',
  );
  chmodSync(verify, 0o755);
  return { root, origin, work, verify };
}

function runGate(work: string, verify: string, verifyExit = 0) {
  return spawnSync('bash', [script], {
    cwd: work,
    encoding: 'utf8',
    env: { ...gitEnv, GATE_VERIFY: verify, VERIFY_EXIT: String(verifyExit) },
  });
}

function verifyRuns(root: string) {
  try {
    return readFileSync(join(root, 'verify.log'), 'utf8').split('\n').filter(Boolean).length;
  } catch {
    return 0;
  }
}

describe('scripts/gate-summary', () => {
  it('prints the block with real shas after merging origin/dev', () => {
    const { root, origin, work, verify } = setup({ file: 'dev.txt', content: 'from dev\n' });
    const devSha = git(origin, 'rev-parse', 'dev');
    const result = runGate(work, verify);
    expect(result.status).toBe(0);
    const head = git(work, 'rev-parse', 'HEAD');
    expect(head).toMatch(/^[0-9a-f]{40}$/);
    expect(devSha).toMatch(/^[0-9a-f]{40}$/);
    // The merge happened: origin/dev is an ancestor of HEAD and HEAD is a merge commit.
    git(work, 'merge-base', '--is-ancestor', devSha, head);
    expect(git(work, 'rev-list', '--parents', '-n', '1', head).split(' ')).toHaveLength(3);
    expect(verifyRuns(root)).toBe(1);
    expect(result.stdout).toBe(
      [
        '<!-- pantheon-gate -->',
        `GATE-PASS base=${devSha} head=${head}`,
        '| step | result |',
        '|---|---|',
        '| verify | pass |',
        '<!-- /pantheon-gate -->',
        '',
      ].join('\n'),
    );
  });

  it('prints no pass block when verify fails', () => {
    const { root, work, verify } = setup({ file: 'dev.txt', content: 'from dev\n' });
    const result = runGate(work, verify, 1);
    expect(result.status).not.toBe(0);
    expect(verifyRuns(root)).toBe(1);
    expect(result.stdout).not.toContain('GATE-PASS');
    expect(result.stdout).not.toContain('pantheon-gate');
  });

  it('stops on a merge conflict', () => {
    const { root, work, verify } = setup({ file: 'shared.txt', content: 'dev\n' });
    const before = git(work, 'rev-parse', 'HEAD');
    const result = runGate(work, verify);
    expect(result.status).not.toBe(0);
    expect(verifyRuns(root)).toBe(0);
    expect(result.stdout).not.toContain('GATE-PASS');
    expect(git(work, 'rev-parse', 'HEAD')).toBe(before);
    expect(git(work, 'status', '--porcelain')).toBe('');
  });
});

describe('browser and container prerequisites', () => {
  it.each([
    ['ui:e2e', '0', false],
    ['container-check', '0', true],
    ['container-check', '1', false],
  ] as const)('reports skipped %s with CARDEA_REQUIRE_CONTAINER=%s', (missing, required, passes) => {
    const { root, work } = setup({ file: 'dev.txt', content: 'from dev\n' });
    // Exercise both shell scripts, replacing only npm so verify cannot recursively run this test.
    const npm = join(root, 'npm');
    writeFileSync(npm, '#!/bin/sh\nif [ "$CARDEA_VERIFY_STEP" = "$MISSING" ]; then exit 77; fi\n');
    chmodSync(npm, 0o755);
    const result = spawnSync('bash', [script], {
      cwd: work,
      encoding: 'utf8',
      env: {
        ...gitEnv,
        PATH: `${root}:${process.env.PATH}`,
        GATE_VERIFY: fileURLToPath(new URL('../../scripts/verify', import.meta.url)),
        MISSING: missing,
        CARDEA_REQUIRE_CONTAINER: required,
      },
    });
    expect(result.status, result.stderr).toBe(passes ? 0 : 1);
    expect(result.stderr).toContain(`verify: ${missing} SKIP`);
    expect(result.stdout).toContain(`| ${missing} (${passes ? 'optional' : 'required'}) | SKIP |`);
    expect(result.stdout.includes('GATE-PASS')).toBe(passes);
    expect(result.stderr.includes('VERIFY OK')).toBe(passes);
    if (missing === 'ui:e2e') expect(result.stdout).toContain('| ui:e2e:service (required) | SKIP |');
  });
});
