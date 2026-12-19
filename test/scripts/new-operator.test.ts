// Runs scripts/new-operator from a scratch git repo with a fake container engine, so no image is pulled
// and the container's run time is chosen by the test (PANT-3052).
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/new-operator', import.meta.url));

function repoWithEngine(seconds: number) {
  const root = mkdtempSync(join(tmpdir(), 'cardea-new-operator-'));
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  copyFileSync(script, join(repo, 'scripts', 'new-operator'));
  writeFileSync(join(repo, 'README.md'), 'scratch\n');
  const git = (...args: string[]) =>
    spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: repo });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'scratch');
  const engine = join(root, 'engine');
  writeFileSync(engine, `#!/usr/bin/env bash\ncat >/dev/null\nsleep ${seconds}\n`);
  chmodSync(engine, 0o755);
  return { repo, engine };
}

function run(seconds: number, limit?: string) {
  const { repo, engine } = repoWithEngine(seconds);
  const env: NodeJS.ProcessEnv = { ...process.env, CARDEA_NEW_OPERATOR_ENGINE: engine };
  delete env.CARDEA_NEW_OPERATOR_TIMEOUT;
  if (limit !== undefined) env.CARDEA_NEW_OPERATOR_TIMEOUT = limit;
  return spawnSync('bash', ['scripts/new-operator'], { cwd: repo, env, encoding: 'utf8' });
}

describe('scripts/new-operator container limit', () => {
  it('passes when the container finishes within CARDEA_NEW_OPERATOR_TIMEOUT', () => {
    const result = run(0, '20s');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('NEW OPERATOR OK');
  });

  it('passes the test limit into the container', () => {
    const { repo, engine } = repoWithEngine(0);
    writeFileSync(engine, '#!/usr/bin/env bash\ncat >/dev/null\nprintf "%s\\n" "$@" > args.txt\n');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      CARDEA_NEW_OPERATOR_ENGINE: engine,
      CARDEA_NEW_OPERATOR_TEST_TIMEOUT_MS: '900000',
    };
    const result = spawnSync('bash', ['scripts/new-operator'], { cwd: repo, env, encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(readFileSync(join(repo, 'args.txt'), 'utf8')).toContain('CARDEA_NEW_OPERATOR_TEST_TIMEOUT_MS=900000');
  });

  it('names the variable when the container runs past the limit', () => {
    const result = run(5, '1s');
    expect(result.status).toBe(124);
    expect(result.stdout).not.toContain('NEW OPERATOR OK');
    expect(result.stderr).toContain('did not finish within 1s; set CARDEA_NEW_OPERATOR_TIMEOUT');
    expect(result.stderr).toContain('CARDEA_NEW_OPERATOR_TEST_TIMEOUT_MS');
  });
});
