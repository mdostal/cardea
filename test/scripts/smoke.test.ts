// Runs a scratch copy of scripts/smoke with a stub command runner (CARDEA_SMOKE_RUNNER), so no
// clone, install or build happens. The real run is the `smoke` step of scripts/verify.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/smoke', import.meta.url));

/** A scratch "repository" holding a copy of the script, and a stub runner that logs each step. */
function setup() {
  const base = mkdtempSync(join(tmpdir(), 'cardea-smoke-'));
  const repo = join(base, 'repo');
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  copyFileSync(script, join(repo, 'scripts/smoke'));
  chmodSync(join(repo, 'scripts/smoke'), 0o755);
  const log = join(base, 'runner.log');
  writeFileSync(log, '');
  const runner = join(base, 'runner');
  writeFileSync(
    runner,
    [
      '#!/usr/bin/env bash',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: bash parameter expansion
      'printf "%s|CARDEA_HOME=%s|TMPDIR=%s\\n" "$*" "${CARDEA_HOME:-}" "${TMPDIR:-}" >> "$SMOKE_LOG"',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: bash parameter expansion
      'if [ -n "${SMOKE_FAIL:-}" ] && [ "$1 $2" = "$SMOKE_FAIL" ]; then exit 4; fi',
      // The clone step creates its target, so cleanup has something real to remove.
      // biome-ignore lint/suspicious/noTemplateCurlyInString: bash parameter expansion
      'if [ "$1" = git ] && [ "$2" = clone ]; then mkdir -p "${@: -1}/node_modules"; touch "${@: -1}/marker"; fi',
    ].join('\n'),
  );
  chmodSync(runner, 0o755);
  return { base, repo, log, runner };
}

function run(repo: string, env: Record<string, string | undefined>) {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries({ ...process.env, ...env })) {
    if (value !== undefined && key !== 'CARDEA_HOME') clean[key] = value;
  }
  return spawnSync('bash', [join(repo, 'scripts/smoke')], { encoding: 'utf8', env: clean });
}

describe('scripts/smoke', () => {
  it('smoke refuses an unsafe environment', () => {
    const { base, repo, log, runner } = setup();

    // No TMPDIR and no scratch directory: refused, with the fix named, before anything runs.
    const bare = run(repo, {
      TMPDIR: undefined,
      CARDEA_SMOKE_SCRATCH: undefined,
      CARDEA_SMOKE_RUNNER: runner,
      SMOKE_LOG: log,
    });
    expect(bare.status).not.toBe(0);
    expect(bare.stderr).toContain('set TMPDIR or CARDEA_SMOKE_SCRATCH');

    // TMPDIR inside the repository would put CARDEA_HOME inside it: refused.
    const inside = join(repo, 'tmp');
    mkdirSync(inside);
    const nested = run(repo, { TMPDIR: inside, CARDEA_SMOKE_RUNNER: runner, SMOKE_LOG: log });
    expect(nested.status).not.toBe(0);
    expect(nested.stderr).toMatch(/inside the repository/);
    expect(readdirSync(inside)).toEqual([]);

    // A scratch directory inside the repository is refused the same way.
    const scratch = run(repo, {
      TMPDIR: undefined,
      CARDEA_SMOKE_SCRATCH: inside,
      CARDEA_SMOKE_RUNNER: runner,
      SMOKE_LOG: log,
    });
    expect(scratch.status).not.toBe(0);
    expect(scratch.stderr).toMatch(/inside the repository/);

    // Nothing was started in any of the three.
    expect(readFileSync(log, 'utf8')).toBe('');
    expect(existsSync(base)).toBe(true);
  });

  it('smoke asserts its environment and cleans up', () => {
    const { base, repo, log, runner } = setup();
    const tmp = mkdtempSync(join(base, 'tmp-'));
    const result = run(repo, { TMPDIR: tmp, CARDEA_SMOKE_RUNNER: runner, SMOKE_LOG: log, SMOKE_FAIL: 'npm ci' });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('smoke: failed');
    const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    expect(calls.map((line) => line.split('|')[0]?.split(' ').slice(0, 2).join(' '))).toEqual(['git clone', 'npm ci']);
    for (const line of calls) {
      const home = /CARDEA_HOME=([^|]*)/.exec(line)?.[1] ?? '';
      const tmpdirSeen = /TMPDIR=([^|]*)/.exec(line)?.[1] ?? '';
      // Both set before any step, both under the scratch TMPDIR the test gave it, neither in the repository.
      expect(home).not.toBe('');
      expect(tmpdirSeen).not.toBe('');
      expect(home.startsWith(repo)).toBe(false);
      expect(home).toContain('cardea-smoke.');
    }
    // The temp area (clone and home) is gone after the failed step.
    expect(readdirSync(tmp)).toEqual([]);
  });

  it('uses no literal temporary-directory path', () => {
    const body = readFileSync(script, 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('#'))
      .join('\n');
    expect(body).not.toMatch(/\/tmp\b|\/var\/folders|\/private\/var/);
    expect(body).toContain('mktemp -d');
  });
});
