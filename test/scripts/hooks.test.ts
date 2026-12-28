// Runs scripts/hooks/pre-push as git would: pushed refs on stdin, inside a
// scratch git repository under TMPDIR, with verify stubbed through PRE_PUSH_VERIFY.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const hook = fileURLToPath(new URL('../../scripts/hooks/pre-push', import.meta.url));

const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'cardea-hooks-'));
  const repo = join(root, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'feature', repo], { env: gitEnv });
  writeFileSync(join(repo, 'file.txt'), 'content\n');
  execFileSync('git', ['add', 'file.txt'], { cwd: repo, env: gitEnv });
  execFileSync('git', ['commit', '-q', '-m', 'one'], { cwd: repo, env: gitEnv });
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, env: gitEnv, encoding: 'utf8' }).trim();
  const verify = join(root, 'verify');
  writeFileSync(
    verify,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: bash parameter expansion
    '#!/usr/bin/env bash\necho verify-ran >> "$(dirname "$0")/verify.log"\nexit "${VERIFY_EXIT:-0}"\n',
  );
  chmodSync(verify, 0o755);
  return { root, repo, sha, verify };
}

function prePush(remoteRefs: string[], verifyExit = 0) {
  const { root, repo, sha, verify } = setup();
  const zero = '0'.repeat(40);
  const stdin = remoteRefs.map((ref) => `refs/heads/feature ${sha} ${ref} ${zero}\n`).join('');
  const result = spawnSync('bash', [hook, 'origin', 'https://example.test/repo.git'], {
    cwd: repo,
    input: stdin,
    encoding: 'utf8',
    env: { ...gitEnv, PRE_PUSH_VERIFY: verify, VERIFY_EXIT: String(verifyExit) },
  });
  return { ...result, verifyRuns: verifyRuns(root) };
}

function verifyRuns(root: string) {
  try {
    return readFileSync(join(root, 'verify.log'), 'utf8').split('\n').filter(Boolean).length;
  } catch {
    return 0;
  }
}

describe('scripts/hooks/pre-push', () => {
  it('pre-push hook script exits non-zero for dev and main', () => {
    for (const ref of ['refs/heads/dev', 'refs/heads/main']) {
      const result = prePush([ref]);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(/refused/);
      expect(result.stderr).toMatch(/bypassable/);
      expect(result.verifyRuns).toBe(0);
    }
    // One protected ref among several still refuses the whole push.
    const mixed = prePush(['refs/heads/feature', 'refs/heads/main']);
    expect(mixed.status).not.toBe(0);
    expect(mixed.verifyRuns).toBe(0);
  });

  it('exits zero for a feature branch with a passing verify', () => {
    const result = prePush(['refs/heads/feature']);
    expect(result.status).toBe(0);
    expect(result.verifyRuns).toBe(1);
  });

  it('pre-push hook runs verify and refuses on failure', () => {
    const failing = prePush(['refs/heads/feature'], 1);
    expect(failing.status).not.toBe(0);
    expect(failing.verifyRuns).toBe(1);
    const passing = prePush(['refs/heads/feature'], 0);
    expect(passing.status).toBe(0);
    expect(passing.verifyRuns).toBe(1);
  });

  it('does not treat a branch merely containing dev or main as protected', () => {
    const result = prePush(['refs/heads/dev-notes', 'refs/heads/feature/main']);
    expect(result.status).toBe(0);
    expect(result.verifyRuns).toBe(1);
  });
});
