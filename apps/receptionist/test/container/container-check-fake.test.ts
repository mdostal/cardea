// PANT-4779: scripts/container-check runs dostal-tools' shared container-check with Cardea's
// inputs and scripts/container-probe. Driven by the fake engine dostal-tools ships
// (repo-checks/test/fake-engine), a good image passes and a broken one fails, with no docker.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const script = join(repo, 'scripts/container-check');
const tools = process.env.DOSTAL_TOOLS_DIR ?? join(repo, 'node_modules/dostal-tools');
const fake = join(tools, 'repo-checks/test/fake-engine');

// Answers the probe's calls: `cardea token show --header-file` and the `node -e` call that prints
// the status codes for a request without and with the token.
const hook = `#!/usr/bin/env bash
case "$*" in
*"token show --header-file"*) exit "\${HOOK_TOKEN_EXIT:-0}" ;;
*/api/v1/status*) echo "\${HOOK_CODES:-401 200}" ;;
*) exit 0 ;;
esac
`;

function run(env: Record<string, string> = {}) {
  const top = mkdtempSync(join(tmpdir(), 'cardea-cc-fake-'));
  const state = join(top, 'state');
  const tmp = join(top, 'tmp');
  mkdirSync(state);
  mkdirSync(tmp);
  const hookFile = join(top, 'hook');
  writeFileSync(hookFile, hook);
  chmodSync(hookFile, 0o755);
  return spawnSync('bash', [script], {
    encoding: 'utf8',
    env: {
      ...process.env,
      TMPDIR: tmp,
      CARDEA_CONTAINER_ENGINE: fake,
      FAKE_STATE: state,
      FAKE_EXEC_HOOK: hookFile,
      FAKE_SECRET_VAR: 'CARDEA_OPERATOR_TOKEN',
      FAKE_SECRET: `cardea-op-${'0123456789abcdef'.repeat(2)}`,
      ...env,
    },
  });
}

describe('scripts/container-check (shared tool, fake engine)', () => {
  it('a good image passes every check and never prints the token', () => {
    const result = run();
    expect(result.stderr).not.toMatch(/FAIL/);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/401 without the token and 200 with it/);
    expect(result.stdout).toMatch(/CONTAINER CHECK OK/);
    expect(result.stdout + result.stderr).not.toMatch(/cardea-op-0123/);
  });

  it.each([
    ['the operator token in a layer', { FAKE_LEAK: '1' }, /appears in/],
    ['the service running as root', { FAKE_UID: '0' }, /uid/],
    ['a capability kept', { FAKE_CAPEFF: '00000000a80425fb' }, /CapEff/],
    ['a published port', { FAKE_BINDINGS: '{"8752/tcp":[{"HostPort":"8752"}]}' }, /port/],
    ['a writable root', { FAKE_RW: '1' }, /writable/],
    ['.git in the image', { FAKE_LEAKED: '/app/.git' }, /\.git/],
    ['a data file that is not 0600', { FAKE_BAD_FILES: '/data/secrets.env' }, /0600/],
    ['status open without the token', { HOOK_CODES: '200 200' }, /expected '401 200'/],
    ['no operator token from `cardea token show`', { HOOK_TOKEN_EXIT: '1' }, /token show --header-file failed/],
  ])('a broken image fails: %s', (_name, env, message) => {
    const result = run(env);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(message);
    expect(result.stdout).not.toMatch(/CONTAINER CHECK OK/);
  });
});

describe('scripts/dostal-tool', () => {
  it('fails, not skips, when the shared tool is missing', () => {
    const result = run({ DOSTAL_TOOLS_DIR: join(tmpdir(), 'no-such-dostal-tools') });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/shared tool .* is missing; run npm ci/);
  });
});
