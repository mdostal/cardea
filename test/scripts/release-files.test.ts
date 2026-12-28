// scripts/release-files (PANT-3694) gathers a release's files and their checksums into a folder and sends nothing.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { zipFolder } from '../../scripts/zip-folder.mjs';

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
  return { root, signed, keyDir, name, calls, fakeBin, out: join(root, 'out'), privateKey: keys.privateKey };
}

function run(t: ReturnType<typeof setup>, ...args: string[]) {
  return spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: { PATH: `${t.fakeBin}:${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: t.root },
  });
}

/** Puts a Windows bundle of `version` (PANT-3726) next to the release, as scripts/windows-bundle.mjs writes it. */
function addWindowsBundle(t: ReturnType<typeof setup>, version = '1.4.0', signWith = t.privateKey) {
  const tree = join(t.root, 'bundle-src');
  const pe = Buffer.alloc(0x80);
  pe.write('MZ', 0, 'latin1');
  pe.writeUInt32LE(0x40, 0x3c);
  pe.writeUInt32BE(0x50450000, 0x40);
  pe.writeUInt16LE(0x8664, 0x44);
  const files: Record<string, string | Buffer> = {
    'cardea.cmd': '@echo off\r\n',
    'bundle.json': JSON.stringify({ version, platform: 'win32', arch: 'x64' }),
    'node/node.exe': pe,
    'app/package.json': JSON.stringify({ version }),
    'app/release-keys/test.pem': readFileSync(join(t.keyDir, 'test.pem')),
    'app/apps/receptionist/dist/cli/main.js': '',
    'app/apps/operator-ui/dist/index.html': '<!doctype html>',
    'app/node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime_binding.node': pe,
    'app/node_modules/@livekit/rtc-ffi-bindings-win32-x64-msvc/rtc-node.win32-x64-msvc.node': pe,
    'app/node_modules/@img/sharp-win32-x64/lib/sharp-win32-x64.node': pe,
  };
  for (const [rel, data] of Object.entries(files)) {
    mkdirSync(dirname(join(tree, 'Cardea', rel)), { recursive: true });
    writeFileSync(join(tree, 'Cardea', rel), data);
  }
  const zip = join(t.signed, `cardea-${version}-win-x64.zip`);
  zipFolder(tree, 'Cardea', zip);
  const message = `cardea windows bundle ${version} win32-x64 sha256:${sha256(zip)}\n`;
  writeFileSync(`${zip}.sig`, `${sign(null, Buffer.from(message), signWith).toString('base64')}\n`);
  return zip;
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
    expect(result.stdout).toContain('No Windows bundle');
  });

  it('adds the Windows bundle and its signature when the release folder holds them, checked first', () => {
    const t = setup();
    addWindowsBundle(t);
    const result = run(t, 'v1.4.0', '--from', t.signed, '--out', t.out, '--keys', t.keyDir);
    expect(result.status, result.stderr).toBe(0);
    expect(readdirSync(t.out)).toEqual(
      expect.arrayContaining(['cardea-1.4.0-win-x64.zip', 'cardea-1.4.0-win-x64.zip.sig', 'SHA256SUMS']),
    );
    expect(readdirSync(t.out)).toHaveLength(8);
    const sums = readFileSync(join(t.out, 'SHA256SUMS'), 'utf8').trim().split('\n');
    expect(sums).toHaveLength(7);
    expect(sums.map((l) => l.split(/\s+/)[1])).toContain('cardea-1.4.0-win-x64.zip.sig');
    for (const line of sums) {
      const [hex, file] = line.split(/\s+/);
      expect(hex).toBe(sha256(join(t.out, file as string)));
    }
    expect(result.stdout).toContain('Attach these 8 files');
    expect(result.stdout).not.toContain('No Windows bundle');
  });

  it('refuses a Windows bundle no trusted key signed, or one without its signature, and writes nothing', () => {
    const t = setup();
    const zip = addWindowsBundle(t, '1.4.0', generateKeyPairSync('ed25519').privateKey);
    const bad = run(t, '1.4.0', '--from', t.signed, '--out', t.out, '--keys', t.keyDir);
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain('cardea-1.4.0-win-x64.zip did not pass its check');
    expect(existsSync(t.out)).toBe(false);
    rmSync(`${zip}.sig`);
    const half = run(t, '1.4.0', '--from', t.signed, '--out', t.out, '--keys', t.keyDir);
    expect(half.status).toBe(2);
    expect(half.stderr).toContain('holds only one of');
    expect(existsSync(t.out)).toBe(false);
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
