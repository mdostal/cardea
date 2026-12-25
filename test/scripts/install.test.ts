// Runs scripts/install (PANT-2745) against a small stand-in source folder: no network, the Node that
// runs the tests, and a fresh HOME. The real build is covered by the install rehearsal, not here.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/install', import.meta.url));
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

function install(env: Record<string, string>, ...args: string[]) {
  return spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: {
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      SHELL: '/bin/zsh',
      ...env,
    },
  });
}

describe('scripts/install', () => {
  it('prints its usage for --help and refuses an unknown option', () => {
    const help = install({ HOME: tmpdir() }, '--help');
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('usage: install');
    // PANT-3320: --browser starts the setup wizard in the browser instead of the terminal.
    expect(help.stdout).toContain('[--browser]');
    expect(help.stdout).toContain('CARDEA_INSTALL_SOURCE');
    const bad = install({ HOME: tmpdir() }, '--nope');
    expect(bad.status).toBe(2);
  });

  it('sends a Windows user to WSL and stops', () => {
    const run = install({ HOME: tmpdir(), CARDEA_INSTALL_UNAME_S: 'MINGW64_NT-10.0' }, '--no-setup');
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('WSL');
  });

  it('opens browser setup from the downloaded folder even when launched elsewhere', () => {
    const { root } = setup();
    const folder = join(root, 'Cardea download');
    mkdirSync(join(folder, 'scripts'), { recursive: true });
    const launcher = join(folder, 'Install Cardea.command');
    writeFileSync(launcher, readFileSync(join(dirname(readme), 'Install Cardea.command')));
    writeFileSync(join(folder, 'scripts/install'), 'echo "$CARDEA_INSTALL_SOURCE|$PWD|$*"');
    const result = spawnSync('bash', [launcher], { cwd: root, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(`${folder}|${folder}|--browser`);
    expect(readFileSync(join(dirname(readme), 'Install Cardea.cmd'), 'utf8')).toContain(
      'wsl.exe -d Ubuntu -- bash "Install Cardea.command"',
    );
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

    // The bin folder is added to PATH once, however often the install runs.
    const second = install({ ...env, CARDEA_INSTALL_SOURCE: fixtureSource(t.root, '1.1.0') }, '--no-setup');
    expect(second.status).toBe(0);
    expect(second.stdout).toContain('installed: 1.1.0');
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
});
