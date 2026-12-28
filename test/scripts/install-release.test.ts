// scripts/install takes the newest signed release (PANT-3694). A local server stands in for GitHub's releases,
// a key made here signs them (passed with --release-key), and an `openssl` that always fails sits first on PATH,
// so the signature is checked with Node alone, as on a Mac whose LibreSSL cannot verify Ed25519 raw input.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/install', import.meta.url));
const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/** A source folder whose build writes a `cardea` that prints its version and the arguments it got. */
function fixtureSource(root: string, version: string) {
  const source = join(root, `source-${version}`);
  mkdirSync(source, { recursive: true });
  const pkg = { name: 'cardea-fixture', version, private: true, scripts: { build: 'node build.mjs' } };
  writeFileSync(join(source, 'package.json'), JSON.stringify(pkg));
  writeFileSync(
    join(source, 'package-lock.json'),
    JSON.stringify({ name: pkg.name, version, lockfileVersion: 3, requires: true, packages: { '': pkg } }),
  );
  writeFileSync(
    join(source, 'build.mjs'),
    [
      "import { mkdirSync, writeFileSync } from 'node:fs';",
      "mkdirSync('apps/receptionist/dist/cli', { recursive: true });",
      `writeFileSync('apps/receptionist/dist/cli/main.js', "console.log(process.argv[2] === '--version' ? '${version}' : 'ran ' + process.argv.slice(2).join(' '));\\n");`,
    ].join('\n'),
  );
  return source;
}

type Release = { archive: Buffer; sig: string };

/** The two files of a release as release-sign.mjs makes them: an archive with no folder prefix and its signature. */
function release(root: string, version: string, privateKey: ReturnType<typeof generateKeyPairSync>['privateKey']) {
  const source = fixtureSource(root, version);
  const file = join(root, `cardea-${version}.tar.gz`);
  execFileSync('tar', ['-czf', file, '-C', source, '.']);
  const archive = readFileSync(file);
  const digest = createHash('sha256').update(archive).digest('hex');
  const sig = sign(null, Buffer.from(`cardea release ${version} sha256:${digest}\n`), privateKey).toString('base64');
  return { archive, sig: `${sig}\n` };
}

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((done) => s.close(done))));
});

/** GitHub's releases in miniature: /latest redirects to the newest tag, /download/v<x>/<file> serves the files. */
async function releasesServer(published: Record<string, Release>, newest?: string) {
  const server = createServer((req, res) => {
    const url = req.url ?? '';
    if (url === '/latest') {
      if (!newest) return res.writeHead(404).end('Not Found');
      return res.writeHead(302, { location: `/tag/v${newest}` }).end();
    }
    if (url.startsWith('/tag/')) return res.writeHead(200).end('release page');
    const m = /^\/download\/v([^/]+)\/cardea-([^/]+)\.tar\.gz(\.sig)?$/.exec(url);
    const files = m?.[1] && m[1] === m[2] ? published[m[1]] : undefined;
    if (!files || !m) return res.writeHead(404).end('Not Found');
    res.writeHead(200).end(m[3] ? files.sig : files.archive);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'cardea-install-release-'));
  const home = join(root, 'home');
  mkdirSync(home);
  // An openssl that fails: the check must not need it.
  const fakeBin = join(root, 'fake-bin');
  mkdirSync(fakeBin);
  writeFileSync(join(fakeBin, 'openssl'), '#!/bin/sh\necho "openssl was called" >&2\nexit 1\n', { mode: 0o755 });
  const keys = generateKeyPairSync('ed25519');
  const keyFile = join(root, 'release-key.pem');
  writeFileSync(keyFile, keys.publicKey.export({ type: 'spki', format: 'pem' }));
  return { root, home, fakeBin, keys, keyFile, dir: join(home, 'app-dir'), bin: join(home, 'bin') };
}

type T = ReturnType<typeof setup>;

function install(t: T, env: Record<string, string>, ...args: string[]) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
    const child = spawn('bash', [script, '--no-setup', '--no-path', ...args], {
      env: {
        PATH: `${t.fakeBin}:${dirname(process.execPath)}:/usr/bin:/bin`,
        SHELL: '/bin/zsh',
        HOME: t.home,
        CARDEA_INSTALL_DIR: t.dir,
        CARDEA_INSTALL_BIN: t.bin,
        CARDEA_INSTALL_UNAME_S: 'Linux',
        CARDEA_INSTALL_LAUNCHCTL: 'true',
        ...env,
      },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    child.on('close', (status) => done({ status, stdout, stderr }));
  });
}

const installedVersion = (t: T) => JSON.parse(readFileSync(join(t.dir, 'app', 'package.json'), 'utf8')).version;

describe('scripts/install, signed releases', () => {
  it('trusts the release key this repository trusts, as install-server does', () => {
    expect(read('scripts/install')).toContain(read('release-keys/cardea-1.pem').trim());
  });

  it('installs the newest published release and names it', async () => {
    const t = setup();
    const base = await releasesServer(
      { '1.1.0': release(t.root, '1.1.0', t.keys.privateKey), '1.2.0': release(t.root, '1.2.0', t.keys.privateKey) },
      '1.2.0',
    );
    const run = await install(t, { CARDEA_INSTALL_RELEASES: base }, '--release-key', t.keyFile);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain('Cardea 1.2.0 is signed by a trusted release key');
    expect(run.stdout).toContain('installed: 1.2.0 (signed release 1.2.0)');
    expect(run.stderr).not.toContain('openssl was called');
    expect(installedVersion(t)).toBe('1.2.0');
    expect(readFileSync(join(t.dir, 'app', '.cardea-install'), 'utf8')).toContain(' v1.2.0 ');

    // --release takes that version instead of the newest.
    const older = await install(t, { CARDEA_INSTALL_RELEASES: base }, '--release-key', t.keyFile, '--release', '1.1.0');
    expect(older.status, older.stderr).toBe(0);
    expect(installedVersion(t)).toBe('1.1.0');
  });

  it('refuses a release signed by no trusted key', async () => {
    const t = setup();
    // Signed with a key of its own, which nobody trusts: the built-in key is the only one without --release-key.
    const base = await releasesServer({ '1.2.0': release(t.root, '1.2.0', t.keys.privateKey) }, '1.2.0');
    const run = await install(t, { CARDEA_INSTALL_RELEASES: base });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('Cardea 1.2.0 does not match its signature, so it was not installed');
    expect(existsSync(join(t.dir, 'app'))).toBe(false);
    expect(existsSync(join(t.bin, 'cardea'))).toBe(false);
  });

  describe('over an install already there', () => {
    async function installedOnce(t: T, published: Record<string, Release>, newest: string) {
      const good = release(t.root, '1.0.0', t.keys.privateKey);
      const base = await releasesServer({ '1.0.0': good, ...published }, newest);
      const first = await install(
        t,
        { CARDEA_INSTALL_RELEASES: base },
        '--release-key',
        t.keyFile,
        '--release',
        '1.0.0',
      );
      expect(first.status, first.stderr).toBe(0);
      return base;
    }

    function expectUntouched(t: T) {
      expect(installedVersion(t)).toBe('1.0.0');
      expect(execFileSync(join(t.bin, 'cardea'), ['--version'], { encoding: 'utf8' }).trim()).toBe('1.0.0');
      expect(existsSync(join(t.dir, 'app.old'))).toBe(false);
    }

    it('installs nothing when the archive was changed, and the install there keeps running', async () => {
      const t = setup();
      const signed = release(t.root, '1.1.0', t.keys.privateKey);
      const changed = Buffer.from(signed.archive);
      changed.writeUInt8((changed.at(-1) ?? 0) ^ 0xff, changed.length - 1);
      const base = await installedOnce(t, { '1.1.0': { archive: changed, sig: signed.sig } }, '1.1.0');
      const run = await install(t, { CARDEA_INSTALL_RELEASES: base }, '--release-key', t.keyFile);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain('does not match its signature, so it was not installed');
      expect(run.stderr).toContain('is unchanged and keeps running');
      expect(run.stdout).not.toContain('building');
      expectUntouched(t);
    });

    it('installs nothing when the signature was changed', async () => {
      const t = setup();
      const signed = release(t.root, '1.1.0', t.keys.privateKey);
      // The signature of another release does not pass for this one, nor does text that is not a signature.
      const other = release(t.root, '1.0.1', t.keys.privateKey);
      const base = await installedOnce(t, { '1.1.0': { archive: signed.archive, sig: other.sig } }, '1.1.0');
      const run = await install(t, { CARDEA_INSTALL_RELEASES: base }, '--release-key', t.keyFile);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain('Cardea 1.1.0 does not match its signature');
      expectUntouched(t);
    });

    it('keeps the assistants and keys of the install from before', async () => {
      const t = setup();
      const base = await installedOnce(t, { '1.1.0': release(t.root, '1.1.0', t.keys.privateKey) }, '1.1.0');
      const home = join(t.home, '.local', 'share', 'cardea');
      mkdirSync(join(home, 'receptionists', 'front-desk'), { recursive: true });
      writeFileSync(join(home, 'secrets.env'), 'CARDEA_OPERATOR_TOKEN=kept\n');
      writeFileSync(join(home, 'receptionists', 'front-desk', 'secrets.env'), 'MODEL_KEY=kept\n');
      writeFileSync(join(home, 'instance.db'), 'db');
      const run = await install(t, { CARDEA_INSTALL_RELEASES: base }, '--release-key', t.keyFile);
      expect(run.status, run.stderr).toBe(0);
      expect(installedVersion(t)).toBe('1.1.0');
      expect(readFileSync(join(home, 'secrets.env'), 'utf8')).toBe('CARDEA_OPERATOR_TOKEN=kept\n');
      expect(readFileSync(join(home, 'receptionists', 'front-desk', 'secrets.env'), 'utf8')).toBe('MODEL_KEY=kept\n');
      expect(readFileSync(join(home, 'instance.db'), 'utf8')).toBe('db');
    });
  });

  it('says in one sentence that no release is published, and changes nothing', async () => {
    const t = setup();
    const base = await releasesServer({});
    const run = await install(t, { CARDEA_INSTALL_RELEASES: base });
    expect(run.status).toBe(1);
    expect(run.stderr.trim()).toBe(
      'cardea install: no Cardea release is published yet, so nothing was installed or changed.',
    );
    expect(existsSync(t.dir)).toBe(false);
    expect(existsSync(t.bin)).toBe(false);
  });

  it('says so when the releases cannot be reached, and changes nothing', async () => {
    const t = setup();
    const base = await releasesServer({});
    servers.pop()?.close();
    const run = await install(t, { CARDEA_INSTALL_RELEASES: base });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('could not reach');
    expect(existsSync(t.dir)).toBe(false);
  });

  it('installs a branch with --ref and says it is not a checked release', async () => {
    const t = setup();
    const run = await install(t, { CARDEA_INSTALL_SOURCE: fixtureSource(t.root, '1.3.0-dev') }, '--ref', 'dev');
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain('installing dev: this is not a checked release');
    expect(run.stdout).toContain('installed: 1.3.0-dev (from dev, not a checked release)');
  });

  it('refuses --release and --ref together, and a release that is not a version', async () => {
    const t = setup();
    const both = await install(t, {}, '--release', '1.0.0', '--ref', 'dev');
    expect(both.status).toBe(1);
    expect(both.stderr).toContain('not both');
    const bad = await install(t, {}, '--release', '1.0.0;x');
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('is not a release version');
    expect(existsSync(t.dir)).toBe(false);
  });
});
