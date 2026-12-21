// Runs a scratch copy of scripts/verify with fake npm and git on PATH, so no
// real install or build happens and a chosen step can be made to fail.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/verify', import.meta.url));

const STEPS = [
  'ci --ignore-scripts',
  'run lint',
  'run typecheck',
  'run build',
  'run acceptance:personas',
  'run test:verify',
  'run test:hidden-chrome',
  'run scan',
  'run docs-check',
  'run smoke',
  'run smoke:service',
  'run acceptance:memory',
  'run acceptance:new-operator',
  'run acceptance:callers',
  'run acceptance:inbound',
  'run acceptance:live',
  'run ui:e2e -w @cardea/operator-ui',
  'run ui:e2e:service -w @cardea/operator-ui',
  'run container:check',
  'run audit:check',
  'run release:dry-run',
];

function runVerify(failOn?: string, strictMeet = false) {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-verify-'));
  mkdirSync(join(dir, 'scripts'));
  mkdirSync(join(dir, 'bin'));
  copyFileSync(script, join(dir, 'scripts/verify'));
  if (strictMeet) {
    writeFileSync(
      join(dir, 'scripts/meet-fixtures.mjs'),
      "console.log(process.argv.slice(2).join(' ')); if (process.argv[2] === 'status') process.exit(1);",
    );
  }
  const log = join(dir, 'npm.log');
  writeFileSync(log, '');
  const fake = (name: string, body: string) => {
    writeFileSync(join(dir, 'bin', name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(dir, 'bin', name), 0o755);
  };
  // biome-ignore lint/suspicious/noTemplateCurlyInString: bash parameter expansion
  fake('npm', 'echo "$*" >> "$VERIFY_LOG"\nif [ -n "${VERIFY_FAIL:-}" ] && [ "$*" = "$VERIFY_FAIL" ]; then exit 3; fi');
  fake('git', 'echo 0123456789ab');
  const result = spawnSync('bash', [join(dir, 'scripts/verify')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      CARDEA_MEET_REQUIRE_RECORDED: strictMeet ? '1' : '0',
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      VERIFY_LOG: log,
      VERIFY_FAIL: failOn ?? '',
    },
  });
  const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
  return { status: result.status, stdout: result.stdout, calls };
}

describe('scripts/verify', () => {
  it('checks privacy and stops before install when required recordings are missing', () => {
    const { status, stdout, calls } = runVerify(undefined, true);
    expect(status).toBe(1);
    expect(stdout).toContain('check\nstatus --require-recorded');
    expect(calls).toEqual([]);
  });

  it('runs every step in order and ends with VERIFY OK <commit> <date>', () => {
    const { status, stdout, calls } = runVerify();
    expect(status).toBe(0);
    expect(calls).toEqual(STEPS);
    const last = stdout.trim().split('\n').at(-1);
    expect(last).toMatch(/^VERIFY OK 0123456789ab \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  it.each(STEPS.map((step, index) => [step, index] as const))('stops at a failing "npm %s"', (step, index) => {
    const { status, stdout, calls } = runVerify(step);
    expect(status).toBe(3);
    expect(calls).toEqual(STEPS.slice(0, index + 1));
    expect(stdout).not.toContain('VERIFY OK');
  });
});
