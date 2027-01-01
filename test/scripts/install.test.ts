// Runs scripts/install (PANT-2745) against a small stand-in source folder: no network, the Node that
// runs the tests, and a fresh HOME. The real build is covered by the install rehearsal, not here.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/install', import.meta.url));
const serverScript = fileURLToPath(new URL('../../scripts/install-server', import.meta.url));
const testServerImage = fileURLToPath(new URL('../../scripts/live-acceptance-server/Containerfile', import.meta.url));
const readme = fileURLToPath(new URL('../../README.md', import.meta.url));

/** A source folder whose build writes a `cardea` that prints its version and the arguments it got. */
function fixtureSource(root: string, version: string) {
  const source = join(root, `source-${version}`);
  mkdirSync(source, { recursive: true });
  const pkg = { name: 'cardea-fixture', version, private: true, scripts: { build: 'node build.mjs' } };
  writeFileSync(join(source, 'package.json'), JSON.stringify(pkg));
  writeFileSync(
    join(source, 'package-lock.json'),
    JSON.stringify({
      name: pkg.name,
      version,
      lockfileVersion: 3,
      requires: true,
      packages: { '': { name: pkg.name, version } },
    }),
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

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'cardea-install-'));
  const home = join(root, 'home');
  mkdirSync(home);
  return { root, home, dir: join(home, 'app-dir'), bin: join(home, 'bin') };
}

/** A launchctl that does nothing, so no test ever loads a real agent. */
const NO_LAUNCHCTL = 'true';

function install(env: Record<string, string>, ...args: string[]) {
  return spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: {
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      SHELL: '/bin/zsh',
      CARDEA_INSTALL_LAUNCHCTL: NO_LAUNCHCTL,
      ...env,
    },
  });
}

/** The instance home the installer finds in a test's HOME (no CARDEA_HOME, no unit). */
const instanceHome = (home: string) => join(home, '.local', 'share', 'cardea');

describe('scripts/install', () => {
  it('prints its usage for --help and refuses an unknown option', () => {
    const help = install({ HOME: tmpdir() }, '--help');
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('usage: install');
    // PANT-3603: the setup opens in the browser unless the terminal is asked for.
    expect(help.stdout).toContain('[--terminal | --window]');
    // PANT-3605: on macOS a launchd agent, unless --no-service.
    expect(help.stdout).toContain('[--no-service]');
    expect(help.stdout).toContain('CARDEA_INSTALL_SOURCE');
    const bad = install({ HOME: tmpdir() }, '--nope');
    expect(bad.status).toBe(2);
  });

  it('sends a Windows user to WSL and stops', () => {
    const run = install({ HOME: tmpdir(), CARDEA_INSTALL_UNAME_S: 'MINGW64_NT-10.0' }, '--no-setup');
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('WSL');
  });

  it('is what the README gives operators who are not developers: download, read, run, then the one line', () => {
    const steps = 'curl -fsSLO https://raw.githubusercontent.com/mdostal/cardea/main/scripts/install\nbash install';
    const line = 'curl -fsSL https://raw.githubusercontent.com/mdostal/cardea/main/scripts/install | bash';
    const text = readFileSync(readme, 'utf8');
    expect(text.indexOf(steps)).toBeGreaterThan(-1);
    expect(text.indexOf(line)).toBeGreaterThan(text.indexOf(steps));
    const own = readFileSync(script, 'utf8');
    expect(own).toContain('#   curl -fsSLO https://raw.githubusercontent.com/mdostal/cardea/main/scripts/install\n');
    expect(own).toContain(line);
  });

  // PANT-4968: what a person reading the file looks for first.
  it('says at its top what it changes on the machine and how to undo it', () => {
    const help = install({ HOME: tmpdir() }, '--help');
    expect(help.stdout).toContain('What this changes on your machine');
    expect(help.stdout).toContain('$HOME/.local/share/cardea-app');
    expect(help.stdout).toContain('$HOME/.local/bin/cardea');
    expect(help.stdout).toContain('$HOME/Library/LaunchAgents/local.cardea.plist');
    expect(help.stdout).toContain('Only with --add-to-path');
    expect(help.stdout).toContain('To undo it');
    expect(help.stdout).toContain('[--add-to-path]');
  });

  // PANT-4968: the checksum is in the script, not fetched from where the download comes from.
  it('pins the Node it downloads with a checksum for each system, the same as install-server', () => {
    const own = readFileSync(script, 'utf8');
    const server = readFileSync(serverScript, 'utf8');
    const pin = (text: string, name: string) => new RegExp(`^${name}=(.+)$`, 'm').exec(text)?.[1];
    expect(pin(own, 'NODE_VERSION')).toMatch(/^24\.\d+\.\d+$/);
    expect(pin(own, 'NODE_VERSION')).toBe(pin(server, 'NODE_VERSION'));
    for (const system of ['linux_x64', 'linux_arm64', 'darwin_x64', 'darwin_arm64']) {
      expect(pin(own, `NODE_SHA256_${system}`)).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(pin(own, 'NODE_SHA256_linux_x64')).toBe(pin(server, 'NODE_SHA256_x64'));
    expect(pin(own, 'NODE_SHA256_linux_arm64')).toBe(pin(server, 'NODE_SHA256_arm64'));
    expect(own).not.toMatch(/curl[^\n]*SHASUMS/);
    expect(own).not.toContain('latest-v');

    // The test server of the live acceptance run: the same Node, checked before it is unpacked, on a base
    // image named by its digest.
    const image = readFileSync(testServerImage, 'utf8');
    const arg = (name: string) => new RegExp(`^ARG ${name}=(.+)$`, 'm').exec(image)?.[1];
    expect(arg('NODE_VERSION')).toBe(pin(server, 'NODE_VERSION'));
    expect(arg('NODE_SHA256_x64')).toBe(pin(server, 'NODE_SHA256_x64'));
    expect(arg('NODE_SHA256_arm64')).toBe(pin(server, 'NODE_SHA256_arm64'));
    expect(image).toMatch(/^FROM \S+@sha256:[0-9a-f]{64}$/m);
    expect(image.indexOf('sha256sum -c')).toBeGreaterThan(-1);
    expect(image.indexOf('tar -xzf')).toBeGreaterThan(image.indexOf('sha256sum -c'));
  });

  it('installs nothing when the Node download does not match the pinned checksum', () => {
    const t = setup();
    // A node that is too old to use, first on PATH, so the installer goes and downloads one.
    const oldNode = join(t.root, 'old-node');
    mkdirSync(oldNode);
    writeFileSync(join(oldNode, 'node'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    // A mirror, as a folder, whose archive is not the one nodejs.org published.
    const version = /^NODE_VERSION=(.+)$/m.exec(readFileSync(script, 'utf8'))?.[1] ?? '';
    const mirror = join(t.root, 'mirror');
    mkdirSync(join(mirror, `v${version}`), { recursive: true });
    writeFileSync(join(mirror, `v${version}`, `node-v${version}-linux-x64.tar.gz`), 'not the Node archive');
    const run = install(
      {
        HOME: t.home,
        PATH: `${oldNode}:/usr/bin:/bin`,
        CARDEA_INSTALL_DIR: t.dir,
        CARDEA_INSTALL_BIN: t.bin,
        CARDEA_INSTALL_UNAME_S: 'Linux',
        CARDEA_INSTALL_UNAME_M: 'x86_64',
        CARDEA_INSTALL_NODE_DIST: `file://${mirror}`,
        CARDEA_INSTALL_SOURCE: fixtureSource(t.root, '1.0.0'),
      },
      '--no-setup',
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('does not match the checksum in this installer');
    expect(existsSync(join(t.dir, 'node'))).toBe(false);
    expect(existsSync(join(t.dir, 'app'))).toBe(false);
    expect(existsSync(join(t.bin, 'cardea'))).toBe(false);
  });

  it('builds the source, writes a cardea command, and replaces the program on a second run', () => {
    const t = setup();
    const env = { HOME: t.home, CARDEA_INSTALL_DIR: t.dir, CARDEA_INSTALL_BIN: t.bin };
    const first = install({ ...env, CARDEA_INSTALL_SOURCE: fixtureSource(t.root, '1.0.0') }, '--no-setup');
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain('installed: 1.0.0');
    expect(first.stdout).toContain('cardea setup');
    const run = spawnSync(join(t.bin, 'cardea'), ['status'], { encoding: 'utf8' });
    expect(run.stdout.trim()).toBe('ran status');
    // PANT-4968: none of the person's own files is edited; the line to add is printed instead.
    for (const file of ['.zshrc', '.bashrc', '.profile']) expect(existsSync(join(t.home, file))).toBe(false);
    expect(first.stdout).toContain(`export PATH="${t.bin}:$PATH"  # cardea`);
    expect(first.stdout).toContain(`add this line to ${join(t.home, '.zshrc')}`);
    expect(first.stdout).toContain('--add-to-path');

    // With --add-to-path the bin folder is added to PATH once, however often the install runs.
    const newer = { ...env, CARDEA_INSTALL_SOURCE: fixtureSource(t.root, '1.1.0') };
    const second = install(newer, '--no-setup', '--add-to-path');
    expect(second.status).toBe(0);
    expect(second.stdout).toContain('installed: 1.1.0');
    expect(second.stdout).toContain(`added ${t.bin} to PATH in ${join(t.home, '.zshrc')}`);
    expect(install(newer, '--no-setup', '--add-to-path').status).toBe(0);
    const rc = readFileSync(join(t.home, '.zshrc'), 'utf8');
    expect(rc.split('\n').filter((line) => line.includes(t.bin))).toHaveLength(1);
    expect(existsSync(join(t.dir, 'app.old'))).toBe(false);
    expect(readFileSync(join(t.dir, 'app', 'package.json'), 'utf8')).toContain('1.1.0');
  });

  it('leaves alone a cardea command it did not write', () => {
    const t = setup();
    mkdirSync(t.bin);
    writeFileSync(join(t.bin, 'cardea'), '#!/bin/sh\necho mine\n');
    const run = install(
      {
        HOME: t.home,
        CARDEA_INSTALL_DIR: t.dir,
        CARDEA_INSTALL_BIN: t.bin,
        CARDEA_INSTALL_SOURCE: fixtureSource(t.root, '1.0.0'),
      },
      '--no-setup',
      '--no-path',
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('was not written by this installer');
    expect(readFileSync(join(t.bin, 'cardea'), 'utf8')).toContain('mine');
  });
  // PANT-3605: pasting the install line again restarts a running Cardea on the new version.
  describe('with Cardea running', () => {
    it('stamps every program it builds, so a running Cardea sees the new one', () => {
      const t = setup();
      const env = {
        HOME: t.home,
        CARDEA_INSTALL_DIR: t.dir,
        CARDEA_INSTALL_BIN: t.bin,
        CARDEA_INSTALL_UNAME_S: 'Linux',
      };
      install({ ...env, CARDEA_INSTALL_SOURCE: fixtureSource(t.root, '1.0.0') }, '--no-setup', '--no-path');
      const first = readFileSync(join(t.dir, 'app', '.cardea-install'), 'utf8');
      install({ ...env, CARDEA_INSTALL_SOURCE: fixtureSource(t.root, '1.1.0') }, '--no-setup', '--no-path');
      expect(readFileSync(join(t.dir, 'app', '.cardea-install'), 'utf8')).not.toBe(first);
    });

    it('says what a Cardea that restarts by itself waits for', () => {
      const t = setup();
      const home = instanceHome(t.home);
      mkdirSync(home, { recursive: true });
      // This test's own process stands in for the running service: its pid is alive.
      const run = { pid: process.pid, operator_url: 'http://127.0.0.1:1' };
      writeFileSync(join(home, 'service.json'), JSON.stringify(run));
      const extra = { pid: process.pid, restarts_on_install: true };
      writeFileSync(join(home, 'service-extra.json'), JSON.stringify(extra));
      const pending = {
        pid: process.pid,
        running: '1.0.0',
        installed: '1.1.0',
        since: 'now',
        reason: '1 call is live',
      };
      writeFileSync(join(home, 'restart-pending.json'), JSON.stringify(pending));
      const result = install(
        {
          HOME: t.home,
          CARDEA_INSTALL_DIR: t.dir,
          CARDEA_INSTALL_BIN: t.bin,
          CARDEA_INSTALL_UNAME_S: 'Linux',
          CARDEA_INSTALL_SOURCE: fixtureSource(t.root, '1.1.0'),
        },
        '--no-path',
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('Cardea keeps the old version for now: 1 call is live');
      expect(result.stdout).toContain('restarts by itself');
      // It neither sets up again nor starts a second Cardea.
      expect(result.stdout).not.toContain('setup');
    });

    it('leaves an older Cardea running when what is live cannot be read', () => {
      const t = setup();
      const home = instanceHome(t.home);
      mkdirSync(home, { recursive: true });
      writeFileSync(
        join(home, 'service.json'),
        JSON.stringify({ pid: process.pid, operator_url: 'http://127.0.0.1:1' }),
      );
      const result = install(
        {
          HOME: t.home,
          CARDEA_INSTALL_DIR: t.dir,
          CARDEA_INSTALL_BIN: t.bin,
          CARDEA_INSTALL_UNAME_S: 'Linux',
          CARDEA_INSTALL_SOURCE: fixtureSource(t.root, '1.1.0'),
        },
        '--no-path',
      );
      expect(result.status, result.stderr).toBe(0);
      // The stand-in cardea answers no JSON to `update quiet --json`: nothing is stopped.
      expect(result.stdout).toContain('Cardea keeps the old version for now: what is live could not be read');
      expect(result.stdout).toContain('Run this install line again');
    });
  });

  describe('on macOS', () => {
    it('writes a launchd agent that keeps Cardea running, unless --no-service', () => {
      const t = setup();
      const env = {
        HOME: t.home,
        CARDEA_INSTALL_DIR: t.dir,
        CARDEA_INSTALL_BIN: t.bin,
        CARDEA_INSTALL_UNAME_S: 'Darwin',
        CARDEA_INSTALL_SOURCE: fixtureSource(t.root, '1.0.0'),
      };
      const agent = join(t.home, 'Library', 'LaunchAgents', 'local.cardea.plist');
      expect(install(env, '--no-setup', '--no-path', '--no-service').status).toBe(0);
      expect(existsSync(agent)).toBe(false);
      expect(install(env, '--no-setup', '--no-path').status).toBe(0);
      const plist = readFileSync(agent, 'utf8');
      expect(plist).toContain('<string>local.cardea</string>');
      expect(plist).toContain(`<string>${join(t.bin, 'cardea')}</string>`);
      expect(plist).toContain('<string>start</string>');
      expect(plist).toContain('<key>CARDEA_SUPERVISOR</key><string>launchd</string>');
      // Restarted on a failed exit, which is how it restarts on a new install; a clean stop stays stopped.
      expect(plist).toContain('<key>SuccessfulExit</key><false/>');
      expect(plist).not.toContain('LimitLoadToSessionType');
    });

    it('starts the agent once the home is set up and no Cardea runs', () => {
      const t = setup();
      const home = instanceHome(t.home);
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'instance.db'), '');
      // The stand-in launchctl records its call; on bootstrap it writes the run file of the installer's
      // own shell, which is alive while it waits, as the started service would.
      const calls = join(t.root, 'launchctl.calls');
      const launchctl = join(t.root, 'launchctl');
      writeFileSync(
        launchctl,
        `#!/bin/sh\necho "$*" >>'${calls}'\nif [ "$1" = bootstrap ]; then printf '{"pid":%s,"operator_url":"http://127.0.0.1:1"}' "$PPID" >'${join(home, 'service.json')}'; fi\n`,
        { mode: 0o755 },
      );
      const result = install(
        {
          HOME: t.home,
          CARDEA_INSTALL_DIR: t.dir,
          CARDEA_INSTALL_BIN: t.bin,
          CARDEA_INSTALL_UNAME_S: 'Darwin',
          CARDEA_INSTALL_LAUNCHCTL: launchctl,
          CARDEA_INSTALL_SOURCE: fixtureSource(t.root, '1.0.0'),
        },
        '--no-setup',
        '--no-path',
      );
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(calls, 'utf8')).toMatch(/^bootstrap gui\/\d+ .*local\.cardea\.plist$/m);
      expect(result.stdout).toContain('keeps running after this window closes');
    });
    // PANT-3695: Install Cardea.app runs the install with --window: no terminal, so the setup opens in the
    // browser on the Cardea the launchd agent started.
    describe('with --window, from Install Cardea.app', () => {
      function standInLaunchctl(t: ReturnType<typeof setup>) {
        const home = instanceHome(t.home);
        mkdirSync(home, { recursive: true });
        const calls = join(t.root, 'launchctl.calls');
        const launchctl = join(t.root, 'launchctl');
        writeFileSync(
          launchctl,
          `#!/bin/sh\necho "$*" >>'${calls}'\nif [ "$1" = bootstrap ]; then printf '{"pid":%s,"operator_url":"http://127.0.0.1:1"}' "$PPID" >'${join(home, 'service.json')}'; fi\n`,
          { mode: 0o755 },
        );
        return { home, calls, launchctl };
      }

      it('prepares the home, starts the agent and opens the setup without a terminal', () => {
        const t = setup();
        const l = standInLaunchctl(t);
        const result = install(
          {
            HOME: t.home,
            CARDEA_INSTALL_DIR: t.dir,
            CARDEA_INSTALL_BIN: t.bin,
            CARDEA_INSTALL_UNAME_S: 'Darwin',
            CARDEA_INSTALL_LAUNCHCTL: l.launchctl,
            CARDEA_INSTALL_SOURCE: fixtureSource(t.root, '1.0.0'),
          },
          '--window',
          '--no-path',
        );
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain('starting Cardea and opening it in your browser');
        expect(readFileSync(l.calls, 'utf8')).toMatch(/^bootstrap gui\/\d+ .*local\.cardea\.plist$/m);
        // The stand-in cardea prints what it ran: the page is opened, with no terminal behind it.
        expect(result.stdout).toContain('ran setup browser --open');
      });

      it('PANT-3711: runs in the background session on a Mac with nobody signed in at the screen', () => {
        const t = setup();
        const l = standInLaunchctl(t);
        const strict = join(t.root, 'launchctl-no-screen');
        // macOS over SSH: there is no gui session to print or to start an agent in.
        writeFileSync(strict, `#!/bin/sh\ncase "$2" in gui/*) exit 125 ;; esac\nexec '${l.launchctl}' "$@"\n`, {
          mode: 0o755,
        });
        const result = install(
          {
            HOME: t.home,
            CARDEA_INSTALL_DIR: t.dir,
            CARDEA_INSTALL_BIN: t.bin,
            CARDEA_INSTALL_UNAME_S: 'Darwin',
            CARDEA_INSTALL_LAUNCHCTL: strict,
            CARDEA_INSTALL_SOURCE: fixtureSource(t.root, '1.0.0'),
          },
          '--window',
          '--no-path',
        );
        expect(result.status, result.stderr).toBe(0);
        expect(readFileSync(l.calls, 'utf8')).toMatch(/^bootstrap user\/\d+ .*local\.cardea\.plist$/m);
        const plist = readFileSync(join(t.home, 'Library', 'LaunchAgents', 'local.cardea.plist'), 'utf8');
        expect(plist).toContain('<key>LimitLoadToSessionType</key><string>Background</string>');
      });

      it('fails when the agent does not start, so nothing half-installed answers in the window', () => {
        const t = setup();
        const result = install(
          {
            HOME: t.home,
            CARDEA_INSTALL_DIR: t.dir,
            CARDEA_INSTALL_BIN: t.bin,
            CARDEA_INSTALL_UNAME_S: 'Darwin',
            CARDEA_INSTALL_LAUNCHCTL: 'false',
            CARDEA_INSTALL_SOURCE: fixtureSource(t.root, '1.0.0'),
          },
          '--window',
          '--no-path',
        );
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('Cardea is installed but did not start in the background');
        expect(result.stdout).not.toContain('ran setup browser');
      });

      it('updates a running Cardea, keeps its home and opens its page', () => {
        const t = setup();
        const home = instanceHome(t.home);
        mkdirSync(home, { recursive: true });
        writeFileSync(join(home, 'instance.db'), 'kept');
        writeFileSync(
          join(home, 'service.json'),
          JSON.stringify({ pid: process.pid, operator_url: 'http://127.0.0.1:1' }),
        );
        writeFileSync(
          join(home, 'service-extra.json'),
          JSON.stringify({ pid: process.pid, restarts_on_install: true }),
        );
        writeFileSync(
          join(home, 'restart-pending.json'),
          JSON.stringify({
            pid: process.pid,
            running: '1.0.0',
            installed: '1.1.0',
            since: 'now',
            reason: '1 call is live',
          }),
        );
        const result = install(
          {
            HOME: t.home,
            CARDEA_INSTALL_DIR: t.dir,
            CARDEA_INSTALL_BIN: t.bin,
            CARDEA_INSTALL_UNAME_S: 'Darwin',
            CARDEA_INSTALL_SOURCE: fixtureSource(t.root, '1.1.0'),
          },
          '--window',
          '--no-path',
        );
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain('installed: 1.1.0');
        expect(result.stdout).toContain('ran setup browser --open');
        expect(result.stdout).not.toContain('ran setup prepare');
        expect(readFileSync(join(home, 'instance.db'), 'utf8')).toBe('kept');
      });

      it('is refused off macOS and with --no-service', () => {
        const t = setup();
        const env = {
          HOME: t.home,
          CARDEA_INSTALL_DIR: t.dir,
          CARDEA_INSTALL_BIN: t.bin,
          CARDEA_INSTALL_SOURCE: fixtureSource(t.root, '1.0.0'),
        };
        const linux = install({ ...env, CARDEA_INSTALL_UNAME_S: 'Linux' }, '--window');
        expect(linux.status).toBe(1);
        expect(linux.stderr).toContain('--window is for Install Cardea.app on macOS');
        const noService = install({ ...env, CARDEA_INSTALL_UNAME_S: 'Darwin' }, '--window', '--no-service');
        expect(noService.status).toBe(1);
        expect(existsSync(join(t.dir, 'app'))).toBe(false);
      });
    });
  });
});
