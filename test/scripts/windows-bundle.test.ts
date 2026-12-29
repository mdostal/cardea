// scripts/windows-bundle.mjs (PANT-3726) builds the Windows x64 bundle of one signed release. These tests run on
// Linux without network: npm is a stand-in that writes the files a real build and a win32 install would, and the
// Node zip is a stand-in under a test pin. What only Windows can prove is docs/live-checks.yaml windows-bundle-runs.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  binaryKind,
  bundleMessage,
  main,
  PATH_BUDGET,
  readZip,
  windowsPathProblems,
} from '../../scripts/windows-bundle.mjs';
import { zipFolder } from '../../scripts/zip-folder.mjs';

const script = fileURLToPath(new URL('../../scripts/windows-bundle.mjs', import.meta.url));
const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

/**
 * Whether the temp folder tells `a` from `A`. A Mac (APFS) does not by default: there the stand-in npm cannot write two
 * names that differ only in case, so that case is left to the windowsPathProblems test below.
 */
function caseSensitiveTmp(): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-case-'));
  try {
    writeFileSync(join(dir, 'a'), '');
    return !existsSync(join(dir, 'A'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The first bytes of a PE program for `machine` (0x8664 x64, 0xaa64 arm64). */
function pe(machine = 0x8664) {
  const b = Buffer.alloc(0x80);
  b.write('MZ', 0, 'latin1');
  b.writeUInt32LE(0x40, 0x3c);
  b.writeUInt32BE(0x50450000, 0x40);
  b.writeUInt16LE(machine, 0x44);
  return b;
}
const elf = () => Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0, ...Array(56).fill(0)]);

// The stand-in npm: `ci` leaves a host install, `run -s build` writes the built app, and the win32 install writes
// node_modules as npm would for Windows x64, links and source maps included. FAKE_NPM_EXTRA adds one more file.
const FAKE_NPM = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_NPM_LOG, args.join(' ') + '\\n');
const w = (rel, data) => { fs.mkdirSync(path.dirname(rel), { recursive: true }); fs.writeFileSync(rel, data); };
const pe = Buffer.from(process.env.FAKE_PE, 'base64'), elf = Buffer.from(process.env.FAKE_ELF, 'base64');
if (args[0] === 'run') {
  w('apps/receptionist/dist/cli/main.js', 'console.log("cardea")\\n');
  w('apps/operator-ui/dist/index.html', '<!doctype html>\\n');
} else if (args.includes('--os=win32')) {
  fs.rmSync('node_modules', { recursive: true, force: true });
  w('node_modules/onnxruntime-node/package.json', '{}');
  w('node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime_binding.node', pe);
  w('node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll', pe);
  w('node_modules/onnxruntime-node/bin/napi-v6/win32/arm64/onnxruntime_binding.node', pe);
  w('node_modules/onnxruntime-node/bin/napi-v6/linux/x64/onnxruntime_binding.node', elf);
  w('node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/onnxruntime_binding.node', Buffer.from('cffaedfe00000000', 'hex'));
  w('node_modules/@livekit/rtc-ffi-bindings-win32-x64-msvc/rtc-node.win32-x64-msvc.node', pe);
  w('node_modules/@img/sharp-win32-x64/lib/sharp-win32-x64.node', pe);
  w('node_modules/left-pad/index.js', 'module.exports = 1;\\n');
  w('node_modules/left-pad/index.js.map', '{}');
  w('node_modules/left-pad/README.md', 'text\\n');
  fs.mkdirSync('node_modules/.bin', { recursive: true });
  fs.symlinkSync('../left-pad/index.js', 'node_modules/.bin/left-pad');
  fs.mkdirSync('node_modules/@cardea', { recursive: true });
  fs.symlinkSync('../../packages/conversation', 'node_modules/@cardea/conversation');
  fs.symlinkSync('../../apps/operator-ui', 'node_modules/@cardea/operator-ui');
  if (process.env.FAKE_NPM_EXTRA) {
    const [rel, kind] = process.env.FAKE_NPM_EXTRA.split('=');
    w(rel, kind === 'elf' ? elf : kind === 'arm64' ? Buffer.from(process.env.FAKE_PE_ARM, 'base64') : 'x');
  }
} else {
  fs.mkdirSync('node_modules', { recursive: true });
}
`;

function setup(version = '2.3.0') {
  const root = mkdtempSync(join(tmpdir(), 'cardea-windows-bundle-test-'));
  // The release: a tiny tree as `git archive` makes it, with no folder prefix.
  const source = join(root, 'source');
  const write = (rel: string, data: string) => {
    mkdirSync(dirname(join(source, rel)), { recursive: true });
    writeFileSync(join(source, rel), data);
  };
  write('package.json', JSON.stringify({ name: 'cardea', version, workspaces: ['apps/*', 'packages/*'] }));
  write('apps/receptionist/package.json', JSON.stringify({ dependencies: { '@cardea/conversation': '*' } }));
  write('apps/operator-ui/package.json', JSON.stringify({ name: '@cardea/operator-ui' }));
  write('packages/conversation/package.json', JSON.stringify({ name: '@cardea/conversation' }));
  write('packages/conversation/dist/index.js', 'export {};\n');
  const keys = generateKeyPairSync('ed25519');
  const publicPem = keys.publicKey.export({ type: 'spki', format: 'pem' }) as string;
  write('release-keys/test.pem', publicPem);
  const from = join(root, 'release');
  mkdirSync(from);
  const archive = join(from, `cardea-${version}.tar.gz`);
  execFileSync('tar', ['-czf', archive, '-C', source, '.']);
  const releaseMessage = `cardea release ${version} sha256:${sha256(archive)}\n`;
  writeFileSync(`${archive}.sig`, `${sign(null, Buffer.from(releaseMessage), keys.privateKey).toString('base64')}\n`);
  const keyDir = join(root, 'keys');
  mkdirSync(keyDir);
  writeFileSync(join(keyDir, 'test.pem'), publicPem);
  const privateKey = join(root, 'private.pem');
  writeFileSync(privateKey, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }));

  // The stand-in Node zip, with its top folder as nodejs.org ships it, and a pin naming its sha256.
  const nodeTree = join(root, 'node-src');
  mkdirSync(join(nodeTree, 'node-v24.99.0-win-x64', 'node_modules', 'npm'), { recursive: true });
  writeFileSync(join(nodeTree, 'node-v24.99.0-win-x64', 'node.exe'), pe());
  writeFileSync(join(nodeTree, 'node-v24.99.0-win-x64', 'node_modules', 'npm', 'package.json'), '{}');
  const nodeZip = join(root, 'node-v24.99.0-win-x64.zip');
  zipFolder(nodeTree, 'node-v24.99.0-win-x64', nodeZip);
  const pin = join(root, 'pin.json');
  writeFileSync(
    pin,
    JSON.stringify({
      version: '24.99.0',
      file: 'node-v24.99.0-win-x64.zip',
      url: 'http://127.0.0.1:9/none',
      sha256: sha256(nodeZip),
    }),
  );

  const fakeBin = join(root, 'fake-bin');
  mkdirSync(fakeBin);
  writeFileSync(join(fakeBin, 'npm'), FAKE_NPM, { mode: 0o755 });
  for (const tool of ['curl', 'wget', 'gh', 'ssh', 'git'])
    writeFileSync(join(fakeBin, tool), `#!/bin/sh\necho ${tool} >>'${join(root, 'calls')}'\nexit 1\n`, { mode: 0o755 });
  return {
    root,
    version,
    from,
    keyDir,
    privateKey,
    nodeZip,
    pin,
    fakeBin,
    npmLog: join(root, 'npm.log'),
    out: join(root, 'out'),
  };
}

type T = ReturnType<typeof setup>;

function run(t: T, args: string[], extra: Record<string, string> = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: {
      PATH: `${t.fakeBin}:${dirname(process.execPath)}:/usr/bin:/bin`,
      TMPDIR: t.root,
      CARDEA_WINDOWS_NODE_PIN: t.pin,
      CARDEA_BUNDLE_NPM: join(t.fakeBin, 'npm'),
      FAKE_NPM_LOG: t.npmLog,
      FAKE_PE: pe().toString('base64'),
      FAKE_PE_ARM: pe(0xaa64).toString('base64'),
      FAKE_ELF: elf().toString('base64'),
      ...extra,
    },
  });
}

const build = (t: T, extra: Record<string, string> = {}, more: string[] = []) =>
  run(
    t,
    [
      t.version,
      '--from',
      t.from,
      '--out',
      t.out,
      '--key',
      t.privateKey,
      '--keys',
      t.keyDir,
      '--node',
      t.nodeZip,
      ...more,
    ],
    extra,
  );

const names = (zip: string) => readZip(zip, (entries) => entries.map((e) => e.name));
const leftovers = (t: T) => readdirSync(t.root).filter((n) => n.startsWith('cardea-windows-bundle-'));

describe('scripts/windows-bundle.mjs', () => {
  it('builds the release, installs it for Windows x64, adds Node and cardea.cmd, zips, checks and signs it', () => {
    const t = setup();
    const result = build(t);
    expect(result.status, result.stderr).toBe(0);
    const zip = join(t.out, `cardea-${t.version}-win-x64.zip`);
    expect(readdirSync(t.out).sort()).toEqual([
      `cardea-${t.version}-win-x64.zip`,
      `cardea-${t.version}-win-x64.zip.sig`,
    ]);
    expect(readFileSync(t.npmLog, 'utf8').trim().split('\n')).toEqual([
      'ci --ignore-scripts --no-audit --no-fund --loglevel=error',
      'run -s build',
      'ci --omit=dev --os=win32 --cpu=x64 --ignore-scripts --no-audit --no-fund --loglevel=error',
    ]);
    const list = names(zip);
    for (const name of [
      'Cardea/cardea.cmd',
      'Cardea/bundle.json',
      'Cardea/node/node.exe',
      'Cardea/node/node_modules/npm/package.json',
      'Cardea/app/package.json',
      'Cardea/app/release-keys/test.pem',
      'Cardea/app/apps/receptionist/dist/cli/main.js',
      'Cardea/app/apps/operator-ui/dist/index.html',
      'Cardea/app/node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime_binding.node',
      'Cardea/app/node_modules/@cardea/conversation/dist/index.js',
      'Cardea/app/node_modules/left-pad/index.js',
    ])
      expect(list).toContain(name);
    // onnxruntime keeps win32/x64 only; links, .bin, an unused workspace link and source maps are gone.
    expect(
      list.filter(
        (n) =>
          n.includes('/napi-v6/') && !n.includes('/win32/x64/') && !n.endsWith('/napi-v6/') && !n.endsWith('/win32/'),
      ),
    ).toEqual([]);
    expect(list.some((n) => n.includes('/.bin/'))).toBe(false);
    expect(list.some((n) => n.includes('@cardea/operator-ui'))).toBe(false);
    expect(list.some((n) => n.endsWith('.js.map'))).toBe(false);
    readZip(zip, (entries) => {
      expect(entries.some((e) => e.isLink)).toBe(false);
      const meta = JSON.parse(
        entries
          .find((e) => e.name === 'Cardea/bundle.json')
          ?.data()
          .toString() ?? 'null',
      );
      expect(meta).toMatchObject({ version: t.version, platform: 'win32', arch: 'x64', node: '24.99.0' });
      expect(meta.release_sha256).toBe(sha256(join(t.from, `cardea-${t.version}.tar.gz`)));
      const cmd =
        entries
          .find((e) => e.name === 'Cardea/cardea.cmd')
          ?.data()
          .toString() ?? '';
      expect(cmd).toContain('"%~dp0node\\node.exe" "%~dp0app\\apps\\receptionist\\dist\\cli\\main.js" %*');
      expect(cmd.split('\r\n').length).toBeGreaterThan(3);
      expect(cmd.replace(/\r\n/g, '')).not.toContain('\n');
    });
    // Signed over its own message, which a release archive's signature never matches.
    const sig = readFileSync(`${zip}.sig`, 'utf8');
    expect(sig.trim()).toMatch(/^[A-Za-z0-9+/=]+$/);
    expect(bundleMessage(t.version, sha256(zip))).toBe(
      `cardea windows bundle ${t.version} win32-x64 sha256:${sha256(zip)}\n`,
    );
    expect(result.stdout).toContain('using the Node pin of');
    expect(result.stdout).toContain('signed and checked');
    expect(result.stdout).toContain('NOT CHECKED HERE: node.exe was not started');
    expect(result.stdout).toContain('NOT CHECKED HERE: the native modules');
    expect(result.stdout).toContain('NOT CHECKED HERE: cardea.cmd was not run');
    expect(leftovers(t)).toEqual([]);
    expect(existsSync(join(t.root, 'calls'))).toBe(false);

    // --check passes the bundle as built, and refuses it once a byte changed or its signature is gone.
    const check = run(t, ['--check', zip, '--keys', t.keyDir]);
    expect(check.status, check.stderr).toBe(0);
    expect(check.stdout).toContain('signed and checked');
    const bytes = readFileSync(zip);
    bytes[200] = (bytes[200] as number) ^ 0xff;
    writeFileSync(zip, bytes);
    const changed = run(t, ['--check', zip, '--keys', t.keyDir]);
    expect(changed.status).toBe(2);
    expect(changed.stderr).toContain('changed after it was signed');
  });

  it.each([
    ['a Linux binary', 'node_modules/evil/lib/x.so=elf', 'is a Linux binary'],
    ['an arm64 Windows module', 'node_modules/evil/x.node=arm64', 'not x64 (pe-arm64)'],
    ['a name Windows reserves', 'node_modules/evil/aux.js=x', 'is a name Windows reserves'],
    ['a name with a colon', 'node_modules/evil/a:b.js=x', 'has a character Windows refuses'],
    ...(caseSensitiveTmp()
      ? [['two names that differ only in case', 'node_modules/Left-pad/index.js=x', 'differ only in case']]
      : []),
    ['a path past the budget', `node_modules/${'d/'.repeat(PATH_BUDGET / 2)}x.js=x`, 'characters, more than'],
  ])('refuses a bundle that holds %s, and writes nothing', (_what, extra, message) => {
    const t = setup();
    const result = build(t, { FAKE_NPM_EXTRA: extra });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(message);
    expect(result.stderr).toContain('Nothing was written');
    expect(existsSync(t.out)).toBe(false);
    expect(leftovers(t)).toEqual([]);
  });

  it('refuses a release no trusted key signed', () => {
    const t = setup();
    const other = join(t.root, 'other-keys');
    mkdirSync(other);
    writeFileSync(
      join(other, 'k.pem'),
      generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }),
    );
    const result = run(t, [
      t.version,
      '--from',
      t.from,
      '--out',
      t.out,
      '--key',
      t.privateKey,
      '--keys',
      other,
      '--node',
      t.nodeZip,
    ]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('is not signed by a trusted key');
    expect(existsSync(t.npmLog)).toBe(false);
    expect(existsSync(t.out)).toBe(false);
  });

  it('refuses a Node zip that is not the pinned one', () => {
    const t2 = setup();
    writeFileSync(t2.nodeZip, Buffer.concat([readFileSync(t2.nodeZip), Buffer.from('x')]));
    const refused = build(t2);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('is not node-v24.99.0-win-x64.zip as pinned');
    expect(existsSync(t2.npmLog)).toBe(false);
    expect(existsSync(t2.out)).toBe(false);
  });

  it('refuses to replace a bundle that is there already', () => {
    const t = setup();
    mkdirSync(t.out);
    writeFileSync(join(t.out, `cardea-${t.version}-win-x64.zip`), 'old');
    const result = build(t);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('is there already; nothing was replaced');
    expect(readFileSync(join(t.out, `cardea-${t.version}-win-x64.zip`), 'utf8')).toBe('old');
  });

  it('refuses a signing key whose public half is not trusted, and writes nothing', () => {
    const t = setup();
    const stranger = join(t.root, 'stranger.pem');
    writeFileSync(stranger, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const result = run(t, [
      t.version,
      '--from',
      t.from,
      '--out',
      t.out,
      '--key',
      stranger,
      '--keys',
      t.keyDir,
      '--node',
      t.nodeZip,
    ]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('is not signed by a trusted key');
    expect(existsSync(t.out)).toBe(false);
  });

  it('refuses on Windows with a plain message, before reading anything', async () => {
    const t = setup();
    const errors: string[] = [];
    const write = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string) => {
      errors.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    let code: number;
    try {
      code = await main(
        [t.version, '--from', t.from, '--out', t.out, '--key', t.privateKey, '--keys', t.keyDir],
        'win32',
      );
    } finally {
      process.stderr.write = write;
    }
    expect(code).toBe(2);
    expect(errors.join('')).toContain('is built on Linux or macOS, not on Windows');
    expect(errors.join('')).toContain('Nothing was written');
    expect(existsSync(t.out)).toBe(false);
  });

  it('tells Windows x64 programs from the rest by their first bytes', () => {
    expect(binaryKind(pe())).toBe('pe-x64');
    expect(binaryKind(pe(0xaa64))).toBe('pe-arm64');
    expect(binaryKind(pe(0x14c))).toBe('pe-x86');
    expect(binaryKind(elf())).toBe('elf');
    expect(binaryKind(Buffer.from('cffaedfe00000000', 'hex'))).toBe('mach-o');
    expect(binaryKind(Buffer.from('cafebabe00000000', 'hex'))).toBe('mach-o');
    expect(binaryKind(Buffer.from('#!/usr/bin/env node\n'))).toBeUndefined();
  });

  it('names what Windows cannot hold', () => {
    expect(windowsPathProblems(['Cardea/app/a.js', 'Cardea/app/b/'])).toEqual([]);
    expect(windowsPathProblems(['Cardea/CON'])[0]).toContain('reserves');
    expect(windowsPathProblems(['Cardea/com1.txt'])[0]).toContain('reserves');
    expect(windowsPathProblems(['Cardea/console.js'])).toEqual([]);
    expect(windowsPathProblems(['Cardea/a?b'])[0]).toContain('character');
    expect(windowsPathProblems(['Cardea/dir./x'])[0]).toContain('dot or a space');
    expect(windowsPathProblems(['Cardea/A.js', 'Cardea/a.js'])[0]).toContain('differ only in case');
    expect(windowsPathProblems([`Cardea/${'x'.repeat(PATH_BUDGET)}`])[0]).toContain('more than');
  });
});
