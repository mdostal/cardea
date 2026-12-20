// S11.01, S11.02, S11.03 (PANT-2697): scripted install rehearsal e2e test.
// Runs the built `cardea` CLI against a fresh home outside the repository using the same
// commands as README.md "Install in five minutes" and verifies docs-check sync.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { checkInstallRehearsalSync } from '../../../../scripts/docs-check.mjs';
import { version } from '../../src/core/version.js';
import { freePort } from '../support/free-port.js';

const repoRoot = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
const cliEntry = join(repoRoot, 'apps/receptionist/dist/cli/main.js');
const answersExample = join(repoRoot, 'answers.example.yaml');
const conversationFixture = join(
  repoRoot,
  'apps/receptionist/test/fixtures/conversations/example-studio-forward.convo.yaml',
);

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runCli(args: string[], env: NodeJS.ProcessEnv): string {
  return execFileSync(process.execPath, [cliEntry, ...args], {
    cwd: repoRoot,
    env: { ...process.env, CARDEA_TEST: '1', ...env },
    encoding: 'utf8',
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('install rehearsal (S11.01, S11.02, S11.03)', () => {
  it('runs --version, setup --answers, doctor, and scripted console talk on a clean home', async () => {
    const home = makeTempDir('cardea-rehearsal-e2e-');
    // A port this test chose, so `doctor` passes while a real Cardea holds the default.
    const env = { CARDEA_HOME: join(home, 'cardea-home'), CARDEA_PORT: String(await freePort()) };

    const versionOut = runCli(['--version'], env).trim();
    expect(versionOut).toBe(version);

    const setupOut = runCli(['setup', '--answers', answersExample], env);
    expect(setupOut).toContain('receptionist: example-studio');
    expect(setupOut).toContain('problems: none');

    const doctorOut = runCli(['doctor'], env);
    expect(doctorOut).toContain('ok');
    expect(doctorOut).not.toMatch(/^fail\s/m);

    const talkOut = runCli(['talk', 'example-studio', '--script', conversationFixture], env);
    expect(talkOut).toContain('receptionist:');
    expect(talkOut).toContain('Example Studio');
    // The demo ends with the caller put through (PANT-3049), not with a message taken.
    expect(talkOut).toContain('would forward to the owner');
    expect(talkOut).not.toContain('message taken');
  });

  it('keeps README "Install in five minutes" in lockstep with scripts/install-rehearsal', () => {
    expect(checkInstallRehearsalSync(repoRoot)).toEqual([]);

    const driftRoot = makeTempDir('cardea-rehearsal-drift-');
    mkdirSync(join(driftRoot, 'scripts'), { recursive: true });
    writeFileSync(
      join(driftRoot, 'README.md'),
      '# Cardea\n\n## Install in five minutes\n\n```sh\ncardea --version\n```\n',
    );
    writeFileSync(
      join(driftRoot, 'scripts/install-rehearsal'),
      '#!/usr/bin/env bash\n# BEGIN-INSTALL-COMMANDS\ncardea version\n# END-INSTALL-COMMANDS\n',
    );

    const problems = checkInstallRehearsalSync(driftRoot);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('does not match scripts/install-rehearsal');
  });
});
