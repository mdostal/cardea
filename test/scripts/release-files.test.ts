// scripts/release-files (PANT-3694) gathers a release's files and their checksums into a folder and sends nothing.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/release-files', import.meta.url));
const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

function setup(version = '1.4.0') {
  const root = mkdtempSync(join(tmpdir(), 'cardea-release-files-'));
  const source = join(root, 'source');
  mkdirSync(join(source, 'scripts'), { recursive: true });
  writeFileSync(join(source, 'scripts', 'install'), '#!/usr/bin/env bash\necho install of the release\n');
  writeFileSync(join(source, 'scripts', 'install-server'), '#!/usr/bin/env bash\necho server install\n');
  writeFileSync(join(source, 'package.json'), JSON.stringify({ version }));
  const signed = join(root, 'signed');
  mkdirSync(signed);
  const name = `cardea-${version}.tar.gz`;
  // As release-sign.mjs makes it: `git archive` with no folder prefix.
  execFileSync('tar', ['-czf', join(signed, name), '-C', source, 'package.json', 'scripts']);
  const keys = generateKeyPairSync('ed25519');
  const keyDir = join(root, 'keys');
  mkdirSync(keyDir);
  writeFileSync(join(keyDir, 'test.pem'), keys.publicKey.export({ type: 'spki', format: 'pem' }));
  const message = `cardea release ${version} sha256:${sha256(join(signed, name))}\n`;
  writeFileSync(
    join(signed, `${name}.sig`),
    `${sign(null, Buffer.from(message), keys.privateKey).toString('base64')}\n`,
  );
  // Stand-ins that record any call: the script must reach for none of them.
  const fakeBin = join(root, 'fake-bin');
  const calls = join(root, 'calls');
  mkdirSync(fakeBin);
  for (const tool of ['curl', 'gh', 'ssh', 'scp', 'rsync', 'git'])
    writeFileSync(join(fakeBin, tool), `#!/bin/sh\necho ${tool} >>'${calls}'\nexit 1\n`, { mode: 0o755 });
  return { root, signed, keyDir, name, calls, fakeBin, out: join(root, 'out') };
}

function run(t: ReturnType<typeof setup>, ...args: string[]) {
  return spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: { PATH: `${t.fakeBin}:${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: t.root },
  });
}

describe('scripts/release-files', () => {
  it('writes the archive, signature, both installers and the Mac app of that release and their checksums, and sends nothing', () => {
    const t = setup();
    const result = run(t, 'v1.4.0', '--from', t.signed, '--out', t.out, '--keys', t.keyDir);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Nothing was uploaded');
    expect(readdirSync(t.out).sort()).toEqual(
      [
        'Install-Cardea-1.4.0.zip',
        'SHA256SUMS',
        'cardea-1.4.0.tar.gz',
        'cardea-1.4.0.tar.gz.sig',
        'install',
        'install-server',
      ].sort(),
    );
    // Off a Mac the app is built all the same and the run says it is not signed (PANT-3695).
    expect(result.stdout).toContain('NOT SIGNED');
    expect(readFileSync(join(t.out, 'install'), 'utf8')).toContain('install of the release');
    const sums = readFileSync(join(t.out, 'SHA256SUMS'), 'utf8').trim().split('\n');
    expect(sums).toHaveLength(5);
    for (const line of sums) {
      const [hex, file] = line.split(/\s+/);
      expect(hex).toBe(sha256(join(t.out, file as string)));
    }
    expect(existsSync(t.calls)).toBe(false);
  });

  it('refuses a release no trusted key signed, and writes nothing', () => {
    const t = setup();
    const other = join(t.root, 'other-keys');
    mkdirSync(other);
    writeFileSync(
      join(other, 'other.pem'),
      generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }),
    );
    const result = run(t, '1.4.0', '--from', t.signed, '--out', t.out, '--keys', other);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('is not signed by a trusted key');
    expect(existsSync(t.out)).toBe(false);
  });

  it('refuses a folder that is not empty and a missing signature', () => {
    const t = setup();
    mkdirSync(t.out);
    writeFileSync(join(t.out, 'old'), 'x');
    const full = run(t, '1.4.0', '--from', t.signed, '--out', t.out, '--keys', t.keyDir);
    expect(full.status).toBe(2);
    expect(full.stderr).toContain('is not empty');
    const missing = run(t, '1.5.0', '--from', t.signed, '--out', join(t.root, 'out2'), '--keys', t.keyDir);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain('is missing');
  });
});
