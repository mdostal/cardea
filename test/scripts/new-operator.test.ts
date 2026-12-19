// Runs scripts/new-operator from a scratch git repo with a fake container engine, so no image is pulled
// and the container's run time is chosen by the test (PANT-3052). A stand-in `timeout` comes first on
// PATH, because macOS has no GNU timeout and the README asks only for Node and git.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/new-operator', import.meta.url));

// Enough of GNU timeout for these tests: an `Ns` or `Nm` limit, the command's own status, 124 when killed.
const timeoutStandIn = `#!/usr/bin/env bash
limit=$1; shift
case $limit in *m) seconds=$(( \${limit%m} * 60 )) ;; *) seconds=\${limit%s} ;; esac
"$@" <&0 &
child=$!
( sleep "$seconds"; kill "$child" 2>/dev/null && : > "$0.fired" ) &
watcher=$!
status=0
wait "$child" || status=$?
kill "$watcher" 2>/dev/null || true
if [[ -e "$0.fired" ]]; then rm -f "$0.fired"; exit 124; fi
exit "$status"
`;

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
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'timeout'), timeoutStandIn);
  chmodSync(join(bin, 'timeout'), 0o755);
  const path = `${bin}${delimiter}${process.env.PATH ?? ''}`;
  return { root, repo, engine, path };
}

function run(seconds: number, limit?: string) {
  const { repo, engine, path } = repoWithEngine(seconds);
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: path, CARDEA_NEW_OPERATOR_ENGINE: engine };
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
    const { repo, engine, path } = repoWithEngine(0);
    writeFileSync(engine, '#!/usr/bin/env bash\ncat >/dev/null\nprintf "%s\\n" "$@" > args.txt\n');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: path,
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

  it('says so in one line when neither timeout nor gtimeout is installed', () => {
    const { root, repo, engine } = repoWithEngine(0);
    // Only dirname, which runs before the check; bash is started by its absolute path.
    const tools = spawnSync('sh', ['-c', 'command -v bash; command -v dirname'], { encoding: 'utf8' }).stdout.split('\n');
    const bin = join(root, 'bare');
    mkdirSync(bin);
    symlinkSync(tools[1], join(bin, 'dirname'));
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: bin, CARDEA_NEW_OPERATOR_ENGINE: engine };
    const result = spawnSync(tools[0], ['scripts/new-operator'], { cwd: repo, env, encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(
      'new-operator requires GNU timeout (on macOS: brew install coreutils, which provides gtimeout)',
    );
  });
});
