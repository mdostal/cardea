// scripts/mac-app and the work behind the window of Install Cardea.app (PANT-3695), on any system: the Mac's own
// commands (security, codesign, xcrun, spctl) are stand-ins, and the install the app runs is replaced by one that
// stops at a chosen step. The window itself (window.js) and a real signed walk need a Mac.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const macApp = join(repo, 'scripts', 'mac-app');
const runInstall = join(repo, 'packaging', 'mac', 'run-install');
const repoVersion = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version as string;

type Entry = { mode: number; data: Buffer };

/** Reads a zip as the Mac's Archive Utility does: names, Unix modes and contents (checked against their CRC). */
function readZip(file: string): Map<string, Entry> {
  const zip = readFileSync(file);
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(end).toBeGreaterThan(-1);
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const entries = new Map<string, Entry>();
  for (let i = 0; i < count; i++) {
    expect(zip.readUInt32LE(at)).toBe(0x02014b50);
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const extra = zip.readUInt16LE(at + 30);
    const comment = zip.readUInt16LE(at + 32);
    const mode = zip.readUInt32LE(at + 38) >>> 16;
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + size);
    entries.set(name, { mode, data: method === 8 ? inflateRawSync(raw) : Buffer.from(raw) });
    at += 46 + nameLength + extra + comment;
  }
  return entries;
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'cardea-mac-app-'));
  const fakeBin = join(root, 'fake-bin');
  mkdirSync(fakeBin);
  return { root, fakeBin, out: join(root, 'out'), calls: join(root, 'calls') };
}

function build(t: ReturnType<typeof setup>, env: Record<string, string>, ...args: string[]) {
  return spawnSync('bash', [macApp, ...args], {
    encoding: 'utf8',
    env: {
      PATH: `${t.fakeBin}:${dirname(process.execPath)}:/usr/bin:/bin`,
      TMPDIR: t.root,
      HOME: t.root,
      CARDEA_MAC_APP_UNAME_S: 'Linux',
      ...env,
    },
  });
}

/** A release folder as scripts/release-files writes it, for `--from`. */
function releaseFolder(t: ReturnType<typeof setup>, version: string, install = '#!/usr/bin/env bash\necho r\n') {
  const source = join(t.root, `source-${version}`);
  mkdirSync(join(source, 'scripts'), { recursive: true });
  writeFileSync(join(source, 'scripts', 'install'), install);
  writeFileSync(join(source, 'package.json'), JSON.stringify({ version }));
  const from = join(t.root, `release-${version}`);
  mkdirSync(from);
  execFileSync('tar', ['-czf', join(from, `cardea-${version}.tar.gz`), '-C', source, 'package.json', 'scripts']);
  writeFileSync(join(from, 'install'), install, { mode: 0o755 });
  return from;
}

/** Stand-ins for the Mac's signing commands; each records its arguments. */
function macTools(t: ReturnType<typeof setup>, notary: 'Accepted' | 'Invalid' | 'fails', identity = true) {
  const tool = (name: string, body: string) =>
    writeFileSync(join(t.fakeBin, name), `#!/bin/sh\necho "${name} $*" >>'${t.calls}'\n${body}\n`, { mode: 0o755 });
  tool(
    'security',
    identity
      ? `echo '  1) 0123456789ABCDEF "Developer ID Application: Example Studio (TEAM123456)"'\necho '     1 valid identities found'`
      : `echo '     0 valid identities found'`,
  );
  tool('codesign', 'exit 0');
  tool('spctl', 'exit 0');
  const submit =
    notary === 'fails'
      ? `echo 'Error: No Keychain password item found for profile: cardea-notary'; exit 69`
      : `echo 'id: 11111111-2222-3333-4444-555555555555'; echo '  status: ${notary}'; exit 0`;
  tool('xcrun', `if [ "$1" = notarytool ]; then ${submit}; fi\nexit 0`);
}

describe('scripts/mac-app', () => {
  it('builds Install Cardea.app of this version from plain files and says it is not signed', () => {
    const t = setup();
    const result = build(t, {}, repoVersion, '--out', t.out);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('NOT SIGNED');
    expect(readdirSync(t.out)).toEqual([`Install-Cardea-${repoVersion}.zip`]);
    const zip = readZip(join(t.out, `Install-Cardea-${repoVersion}.zip`));
    const app = 'Install Cardea.app/Contents';
    for (const [name, mode] of [
      [`${app}/MacOS/Install Cardea`, 0o755],
      [`${app}/Resources/install`, 0o755],
      [`${app}/Resources/run-install`, 0o755],
      [`${app}/Resources/window.js`, 0o644],
      [`${app}/Resources/intro.txt`, 0o644],
      [`${app}/Resources/version`, 0o644],
      [`${app}/Info.plist`, 0o644],
      [`${app}/PkgInfo`, 0o644],
    ] as const) {
      const entry = zip.get(name);
      expect(entry, name).toBeDefined();
      // A regular file with that mode, so the launcher and scripts stay executable on the Mac.
      expect((entry as Entry).mode, name).toBe(0o100000 | mode);
    }
    // The install it carries is the one of this checkout, and app and program are one version.
    expect(zip.get(`${app}/Resources/install`)?.data.toString()).toBe(
      readFileSync(join(repo, 'scripts', 'install'), 'utf8'),
    );
    expect(zip.get(`${app}/Resources/version`)?.data.toString()).toBe(`${repoVersion}\n`);
    const plist = zip.get(`${app}/Info.plist`)?.data.toString() ?? '';
    expect(plist).toContain(`<key>CardeaVersion</key><string>${repoVersion}</string>`);
    expect(plist).toContain('<key>CFBundleIdentifier</key><string>io.github.mdostal.cardea.install</string>');
    expect(plist).toContain(`<key>CFBundleShortVersionString</key><string>${repoVersion.split('-')[0]}</string>`);
    expect(plist).toContain('<key>CFBundleExecutable</key><string>Install Cardea</string>');
    expect(plist).not.toContain('@');
    // What the window shows before anything starts: what it does, how long, that it buys nothing.
    const intro = zip.get(`${app}/Resources/intro.txt`)?.data.toString() ?? '';
    expect(intro).toContain(`Cardea ${repoVersion}`);
    expect(intro).toContain('when you press Install');
    expect(intro).toContain('5 to 10 minutes');
    expect(intro).toContain('it buys nothing');
    expect(intro).toContain('keeps your receptionists, keys and messages');
    // The window runs the install with the app's own version, from run-install.
    const launcher = zip.get(`${app}/MacOS/Install Cardea`)?.data.toString() ?? '';
    expect(launcher).toContain('osascript -l JavaScript');
    const window = zip.get(`${app}/Resources/window.js`)?.data.toString() ?? '';
    expect(window).toContain('run-install');
  });

  it('builds the same zip from the same files', () => {
    const t = setup();
    build(t, {}, repoVersion, '--out', join(t.out, 'a'));
    build(t, {}, repoVersion, '--out', join(t.out, 'b'));
    const name = `Install-Cardea-${repoVersion}.zip`;
    expect(readFileSync(join(t.out, 'a', name)).equals(readFileSync(join(t.out, 'b', name)))).toBe(true);
  });

  it('gives every file one date before ditto zips it, so builds seconds apart give the same zip on a Mac', () => {
    const t = setup();
    // A stand-in ditto writes, in place of the zip, each file it was given with its modification time.
    const list = join(t.root, 'list-times.mjs');
    writeFileSync(
      list,
      `import { lstatSync, readdirSync, writeFileSync } from 'node:fs';
const [, , dir, out] = process.argv;
const lines = [];
const walk = (p) => { const s = lstatSync(p); lines.push(\`\${Math.floor(s.mtimeMs / 1000)} \${p}\`); if (s.isDirectory()) for (const n of readdirSync(p)) walk(\`\${p}/\${n}\`); };
walk(dir);
writeFileSync(out, lines.join('\\n'));
`,
    );
    writeFileSync(join(t.fakeBin, 'ditto'), `#!/bin/sh\nexec node '${list}' "$5" "$6"\n`, { mode: 0o755 });
    const result = build(t, {}, repoVersion, '--out', t.out);
    expect(result.status, result.stderr).toBe(0);
    const lines = readFileSync(join(t.out, `Install-Cardea-${repoVersion}.zip`), 'utf8').split('\n');
    expect(lines.length).toBeGreaterThan(8);
    const stamp = String(new Date(2026, 0, 1, 0, 0).getTime() / 1000);
    for (const line of lines) expect(line.split(' ')[0], line).toBe(stamp);
  });

  it('refuses a version the program does not have, so app and program cannot differ', () => {
    const t = setup();
    const result = build(t, {}, '9.9.9', '--out', t.out);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('app and program must be the same version');
    expect(existsSync(join(t.out, 'Install-Cardea-9.9.9.zip'))).toBe(false);
  });

  it('carries the install of the release folder, and refuses one that is not that release', () => {
    const t = setup();
    const from = releaseFolder(t, '2.0.0', '#!/usr/bin/env bash\necho install of 2.0.0\n');
    const ok = build(t, {}, '2.0.0', '--from', from, '--out', t.out);
    expect(ok.status, ok.stderr).toBe(0);
    const zip = readZip(join(t.out, 'Install-Cardea-2.0.0.zip'));
    expect(zip.get('Install Cardea.app/Contents/Resources/install')?.data.toString()).toContain('install of 2.0.0');
    expect(zip.get('Install Cardea.app/Contents/Resources/version')?.data.toString()).toBe('2.0.0\n');

    writeFileSync(join(from, 'install'), '#!/usr/bin/env bash\necho something else\n');
    const other = build(t, {}, '2.0.0', '--from', from, '--out', join(t.root, 'out2'));
    expect(other.status).toBe(2);
    expect(other.stderr).toContain('is not the install of release 2.0.0');
    const wrong = build(t, {}, '2.0.1', '--from', from, '--out', join(t.root, 'out3'));
    expect(wrong.status).toBe(2);
    expect(wrong.stderr).toContain('is missing');
  });

  describe('on a Mac', () => {
    const mac = { CARDEA_MAC_APP_UNAME_S: 'Darwin' };

    it('without a certificate, builds the app all the same and says it is not signed', () => {
      const t = setup();
      macTools(t, 'Accepted', false);
      const result = build(t, mac, repoVersion, '--out', t.out);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('NOT SIGNED: no Developer ID certificate');
      expect(existsSync(join(t.out, `Install-Cardea-${repoVersion}.zip`))).toBe(true);
      expect(readFileSync(t.calls, 'utf8')).not.toMatch(/^codesign/m);
    });

    it('signs with the certificate in the keychain and has Apple check it, passing only names', () => {
      const t = setup();
      macTools(t, 'Accepted');
      const result = build(t, mac, repoVersion, '--out', t.out);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('checked by Apple');
      expect(result.stdout).not.toContain('NOT SIGNED');
      const calls = readFileSync(t.calls, 'utf8');
      expect(calls).toMatch(
        /^codesign --force --timestamp --options runtime --sign Developer ID Application: Example Studio \(TEAM123456\) .*Install Cardea\.app$/m,
      );
      expect(calls).toMatch(/^xcrun notarytool submit .*notarize\.zip --keychain-profile cardea-notary --wait$/m);
      expect(calls).toMatch(/^xcrun stapler staple /m);
      expect(calls).toMatch(/^xcrun stapler validate /m);
      expect(calls).toMatch(/^spctl --assess --type execute /m);
      expect(existsSync(join(t.out, `Install-Cardea-${repoVersion}.zip`))).toBe(true);
    });

    it('takes the certificate and profile names it is given', () => {
      const t = setup();
      macTools(t, 'Accepted');
      const result = build(
        t,
        { ...mac, CARDEA_NOTARY_PROFILE: 'studio-notary' },
        repoVersion,
        '--out',
        t.out,
        '--sign',
        'Developer ID Application: Other (TEAM000000)',
      );
      expect(result.status, result.stderr).toBe(0);
      const calls = readFileSync(t.calls, 'utf8');
      expect(calls).toContain('--sign Developer ID Application: Other (TEAM000000)');
      expect(calls).toContain('--keychain-profile studio-notary');
      expect(calls).not.toContain('security');
    });

    it('fails when Apple rejects the app, and writes no zip', () => {
      const t = setup();
      macTools(t, 'Invalid');
      const result = build(t, mac, repoVersion, '--out', t.out);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('Apple did not accept the app; nothing was written');
      expect(readdirSync(t.out)).toEqual([]);
    });

    it("fails when Apple's check cannot be done, and writes no zip", () => {
      const t = setup();
      macTools(t, 'fails');
      const result = build(t, mac, repoVersion, '--out', t.out);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("Apple's check could not be done or did not pass; nothing was written");
      expect(result.stderr).toContain('xcrun notarytool store-credentials cardea-notary');
      expect(readdirSync(t.out)).toEqual([]);
    });
  });
});

describe('Install Cardea.app run-install', () => {
  /** The Resources folder of an app whose install prints `lines` and exits with `code`. */
  function app(lines: string[], code: number, version = '1.2.3') {
    const root = mkdtempSync(join(tmpdir(), 'cardea-run-install-'));
    const res = join(root, 'Resources');
    const home = join(root, 'home');
    mkdirSync(res);
    mkdirSync(home);
    copyFileSync(runInstall, join(res, 'run-install'));
    writeFileSync(join(res, 'version'), `${version}\n`);
    const got = join(root, 'install-got');
    const body = lines.map((line) => `printf '%s\\n' '${line.replace(/'/g, `'\\''`)}' >&2`).join('\n');
    writeFileSync(
      join(res, 'install'),
      `#!/usr/bin/env bash\nprintf '%s\\n%s\\n' "$*" "$PWD" >'${got}'\n${body}\nexit ${code}\n`,
      { mode: 0o755 },
    );
    return { root, res, home, got, status: join(root, 'status') };
  }

  function run(a: ReturnType<typeof app>, env: Record<string, string> = {}) {
    const result = spawnSync('bash', [join(a.res, 'run-install'), a.res, a.status], {
      encoding: 'utf8',
      env: {
        PATH: '/usr/bin:/bin',
        HOME: a.home,
        TMPDIR: a.root,
        CARDEA_APP_MIN_FREE_KB: '1',
        ...env,
      },
    });
    const status = Object.fromEntries(
      readFileSync(a.status, 'utf8')
        .trim()
        .split('\n')
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    );
    return { result, status };
  }

  it('runs the install of its own version with --window from a temporary folder, and ends done', () => {
    const a = app(
      [
        'cardea install: downloading Cardea 1.2.3',
        'cardea install: Cardea 1.2.3 is signed by a trusted release key',
        'cardea install: building Cardea (a few minutes the first time)',
        'cardea install: installed: 1.2.3 (signed release 1.2.3)',
        'cardea install: starting Cardea and opening it in your browser',
      ],
      0,
    );
    const { result, status } = run(a);
    expect(result.status, result.stderr).toBe(0);
    expect(status.state).toBe('done');
    expect(status.message).toContain('The setup is open in your browser');
    const [args, cwd] = readFileSync(a.got, 'utf8').trim().split('\n');
    expect(args).toBe('--release 1.2.3 --window');
    // Not the app's own (read-only, on a Mac) folder; and the temporary folder is gone afterwards.
    expect(cwd).not.toBe(a.res);
    expect(cwd?.startsWith(join(a.root, 'cardea-app.'))).toBe(true);
    expect(existsSync(cwd as string)).toBe(false);
    const log = readFileSync(join(a.home, 'Library', 'Logs', 'Cardea', 'install.log'), 'utf8');
    expect(log).toContain('== Install Cardea 1.2.3');
    expect(log).toContain('building Cardea');
    expect(status.log).toBe(join(a.home, 'Library', 'Logs', 'Cardea', 'install.log'));
  });

  it.each([
    [
      'no internet',
      'cardea install: could not reach https://example.invalid/releases; check the internet connection and run the command again. Nothing was changed.',
      'could not reach the internet',
    ],
    [
      'a failed download',
      'cardea install: could not download Cardea 1.2.3 from https://example.invalid; check the internet connection and run the command again. Nothing was changed.',
      'could not reach the internet',
    ],
    [
      'a full disk',
      'tar: apps/receptionist/dist/cli/main.js: Cannot write: No space left on device',
      'ran out of disk space',
    ],
    [
      'a failed signature check',
      'cardea install: Cardea 1.2.3 does not match its signature, so it was not installed; the Cardea already here, if any, is unchanged and keeps running.',
      'did not pass the safety check',
    ],
    [
      'a failed checksum',
      'cardea install: the Node download does not match its checksum; nothing was installed, run the command again',
      'did not pass the safety check',
    ],
    ['an unpublished version', 'curl: (22) The requested URL returned error: 404', 'could not be found'],
    [
      'a service that did not start',
      'cardea install: Cardea is installed but did not start in the background',
      'Cardea is installed, but it did not start',
    ],
    [
      'a command it did not write',
      'cardea install: /opt/x/bin/cardea exists and was not written by this installer; move it aside and run the command again',
      'was not written by this installer',
    ],
    [
      'a failed build',
      'cardea install: the build failed; the previous install, if any, is unchanged',
      'The install stopped: the build failed',
    ],
  ])('says what to do after %s', (_what, line, words) => {
    const a = app(['cardea install: downloading Cardea 1.2.3', line], 1);
    const { result, status } = run(a);
    expect(result.status).toBe(1);
    expect(status.state).toBe('failed');
    expect(status.message).toContain(words);
    expect(status.message).not.toContain('\n');
    expect(status.detail).toBe(line.replace(/^cardea install: /, ''));
  });

  it('stops before the install with too little free disk space', () => {
    const a = app(['should not run'], 0);
    const { result, status } = run(a, { CARDEA_APP_MIN_FREE_KB: '999999999999' });
    expect(result.status).toBe(1);
    expect(status.state).toBe('failed');
    expect(status.message).toContain('MB of free disk space');
    expect(status.message).toContain('Try again');
    expect(existsSync(a.got)).toBe(false);
  });

  it('says a copy without its install is damaged', () => {
    const a = app([], 0);
    writeFileSync(join(a.res, 'version'), '');
    const { result, status } = run(a);
    expect(result.status).toBe(1);
    expect(status.message).toContain('damaged');
    expect(existsSync(a.got)).toBe(false);
  });

  it('stops the installer and its child before allowing another attempt', async () => {
    const a = app([], 0);
    writeFileSync(
      join(a.res, 'install'),
      `
      echo 'cardea install: building Cardea'
      sleep 8 &
      child=$!
      trap 'wait "$child"; exit 143' TERM
      echo "$$ $child" > "$HOME/pids"
      wait "$child"
    `,
    );
    const runner = spawn('bash', [runInstall, a.res, a.status], {
      env: { PATH: '/usr/bin:/bin', HOME: a.home, TMPDIR: a.root, CARDEA_APP_MIN_FREE_KB: '1' },
      stdio: 'ignore',
    });
    const exited = once(runner, 'exit', { signal: AbortSignal.timeout(5000) });
    const file = join(a.home, 'pids');
    await vi.waitFor(() => expect(readFileSync(file, 'utf8')).toMatch(/^\d+ \d+/), { timeout: 3000 });
    runner.kill('SIGTERM');
    await exited;
    for (const pid of readFileSync(file, 'utf8').trim().split(' ')) {
      expect(() => process.kill(Number(pid), 0)).toThrow(/ESRCH/);
    }
    expect(readFileSync(a.status, 'utf8')).toContain('state=stopped');
    expect(readdirSync(a.root).some((name) => name.startsWith('cardea-app.'))).toBe(false);
  });

  it('lets a swap already in progress finish on Stop', async () => {
    const a = app([], 0);
    writeFileSync(
      join(a.res, 'install'),
      `
      mkdir "$CARDEA_WINDOW_DECISION" || exit 1
      touch "$HOME/swapping"
      sleep 0.5
      echo installed > "$HOME/result"
    `,
    );
    const runner = spawn('bash', [runInstall, a.res, a.status], {
      env: { PATH: '/usr/bin:/bin', HOME: a.home, TMPDIR: a.root, CARDEA_APP_MIN_FREE_KB: '1' },
      stdio: 'ignore',
    });
    const exited = once(runner, 'exit', { signal: AbortSignal.timeout(5000) });
    await vi.waitFor(() => expect(existsSync(join(a.home, 'swapping'))).toBe(true), { timeout: 3000 });
    runner.kill('SIGTERM');
    expect((await exited)[0]).toBe(0);
    expect(readFileSync(join(a.home, 'result'), 'utf8')).toContain('installed');
    expect(readFileSync(a.status, 'utf8')).toContain('state=done');
  });

  it('moves the step on with the lines of the install', () => {
    const a = app(
      ['cardea install: building Cardea (a few minutes the first time)', 'cardea install: something odd'],
      1,
    );
    const { status } = run(a);
    // On failure the step says it stopped; the message carries the last line of the install.
    expect(status.step).toBe('Stopped');
    expect(status.message).toContain('The install stopped: something odd');
  });
});
