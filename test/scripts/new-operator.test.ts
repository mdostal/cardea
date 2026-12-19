// Runs scripts/new-operator from a scratch git repo with a fake container engine, so no image is pulled
// and the test controls the timeout status (PANT-3052). A stand-in `timeout` comes first on
// PATH, because macOS has no GNU timeout and the README asks only for Node and git.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/new-operator', import.meta.url));

// Drain the archive even on expiry so tar cannot fail with a broken pipe.
const timeoutStandIn = `#!/usr/bin/env bash
echo "$1" > limit.txt
shift
if [[ "$SIMULATE_TIMEOUT" == 1 ]]; then
  cat >/dev/null
  exit 124
fi
exec "$@"
`;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function repoWithEngine() {
  const root = mkdtempSync(join(tmpdir(), 'cardea-new-operator-'));
  roots.push(root);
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
  writeFileSync(engine, `#!/usr/bin/env bash\ncat >/dev/null\n`);
  chmodSync(engine, 0o755);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'timeout'), timeoutStandIn);
  chmodSync(join(bin, 'timeout'), 0o755);
  const path = `${bin}${delimiter}${process.env.PATH ?? ''}`;
  return { root, repo, engine, path };
}

function run(limit: string, expired = false) {
  const { repo, engine, path } = repoWithEngine();
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: path, CARDEA_NEW_OPERATOR_ENGINE: engine };
  env.CARDEA_NEW_OPERATOR_TIMEOUT = limit;
  env.SIMULATE_TIMEOUT = expired ? '1' : '0';
  const result = spawnSync('bash', ['scripts/new-operator'], { cwd: repo, env, encoding: 'utf8' });
  expect(readFileSync(join(repo, 'limit.txt'), 'utf8').trim()).toBe(limit);
  return result;
}

describe('scripts/new-operator container limit', () => {
  it('passes when the container finishes within CARDEA_NEW_OPERATOR_TIMEOUT', () => {
    const result = run('45m');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('NEW OPERATOR OK');
  });

  it('passes the test limit into the container', () => {
    const { repo, engine, path } = repoWithEngine();
    writeFileSync(engine, '#!/usr/bin/env bash\ncat >/dev/null\nprintf "%s\\n" "$@" > args.txt\n');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: path,
      CARDEA_NEW_OPERATOR_ENGINE: engine,
      CARDEA_NEW_OPERATOR_TEST_TIMEOUT_MS: '900000',
    };
    delete env.CARDEA_NEW_OPERATOR_TIMEOUT;
    delete env.SIMULATE_TIMEOUT;
    const result = spawnSync('bash', ['scripts/new-operator'], { cwd: repo, env, encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(readFileSync(join(repo, 'limit.txt'), 'utf8').trim()).toBe('15m');
    expect(readFileSync(join(repo, 'args.txt'), 'utf8')).toContain('CARDEA_NEW_OPERATOR_TEST_TIMEOUT_MS=900000');
  });

  it('names the variable when the container runs past the limit', () => {
    const result = run('1s', true);
    expect(result.status).toBe(124);
    expect(result.stdout).not.toContain('NEW OPERATOR OK');
    expect(result.stderr.trim().split('\n')).toHaveLength(1);
    expect(result.stderr).toContain('did not finish within 1s; set CARDEA_NEW_OPERATOR_TIMEOUT');
    expect(result.stderr).toContain('CARDEA_NEW_OPERATOR_TEST_TIMEOUT_MS');
  });

  it('says so in one line when neither timeout nor gtimeout is installed', () => {
    const { root, repo, engine } = repoWithEngine();
    // Only dirname, which runs before the check; bash is started by its absolute path.
    const [bash, dirname] = spawnSync('sh', ['-c', 'command -v bash; command -v dirname'], {
      encoding: 'utf8',
    }).stdout.split('\n');
    if (!bash || !dirname) throw new Error('Expected bash and dirname on PATH');
    const bin = join(root, 'bare');
    mkdirSync(bin);
    symlinkSync(dirname, join(bin, 'dirname'));
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: bin, CARDEA_NEW_OPERATOR_ENGINE: engine };
    const result = spawnSync(bash, ['scripts/new-operator'], { cwd: repo, env, encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(
      'new-operator requires GNU timeout (on macOS: brew install coreutils, which provides gtimeout)',
    );
  });
});
