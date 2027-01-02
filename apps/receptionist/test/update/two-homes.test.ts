// Two homes on one program folder (PANT-3854): "Add an organisation" gives a company a home and a service of its
// own and leaves the program folder shared. One update brings both onto the new version, each with its own databases
// migrated; when the second does not answer after the start, both are back on the old version with the databases
// they had, and the result says which home failed. Stepped by the same sh scripts a real install runs.
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DOOR_UNIT,
  DOOR_UNIT_FILE,
  doorUnit,
  doorUnitCli,
  doorUnitConfigFolder,
  doorUnitPort,
} from '../../src/door/service.js';
import { systemdUnit, unitFilePath, userServiceLine } from '../../src/service-manager/index.js';
import { applyUpdate } from '../../src/update/engine.js';
import { groupTarget } from '../../src/update/group.js';
import { copiesOf, createUpdateServices, otherHomes } from '../../src/update/services.js';
import { folderSource, releaseFiles } from '../../src/update/source.js';
import { shellTarget } from '../../src/update/target.js';
import { signedMessage } from '../../src/update/verify.js';
import { type HostShell, localShell } from '../../src/where/host.js';
import { DEFAULT_SERVICE_NAMES, serviceNames } from '../../src/where/service.js';
import { hasServiceLine, playServiceLines, UNIT_FOLDER } from '../support/service-words.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

const trusted = generateKeyPairSync('ed25519');

/** Release `version`, whose migration writes schema 2 into the home it is given. */
function publish(folder: string, version: string): void {
  const stage = tmp('cardea-release-');
  writeFileSync(join(stage, 'VERSION'), `${version}\n`);
  writeFileSync(join(stage, 'migrate.sh'), 'echo "schema 2" > "$1/instance.db"\n');
  const files = releaseFiles(version);
  const archivePath = join(folder, files.archive);
  execFileSync('tar', ['-czf', archivePath, '-C', stage, '.']);
  const signature = sign(null, signedMessage(version, readFileSync(archivePath)), trusted.privateKey);
  writeFileSync(join(folder, files.signature), signature.toString('base64'));
}

/** A program folder of 1.0.0 run by two homes, each with its own service and database. */
function twoHomes() {
  const base = tmp('cardea-install-');
  mkdirSync(join(base, 'app'));
  writeFileSync(join(base, 'app', 'VERSION'), '1.0.0\n');
  const first = join(base, 'home');
  const second = join(tmp('cardea-second-'), 'cardea-acme');
  for (const home of [first, second]) {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'instance.db'), 'schema 1\n');
  }
  const version = () => readFileSync(join(base, 'app', 'VERSION'), 'utf8').trim();
  const db = (home: string) => readFileSync(join(home, 'instance.db'), 'utf8').trim();
  const events = () =>
    existsSync(join(base, 'events')) ? readFileSync(join(base, 'events'), 'utf8').trim().split('\n') : [];
  const state = { failSecond: false, failFirst: false };
  /** Whether the second home's service runs; a person may have switched it off. */
  const running = join(base, 'acme-runs');
  writeFileSync(running, '');
  const target = (home: string, tag: string, ownsCode: boolean, healthy: () => boolean) =>
    shellTarget({
      shell: localShell(),
      base,
      home,
      copies: ownsCode ? '' : `-${tag}`,
      ownsCode,
      build: '[ -f app.new/VERSION ]',
      migrate: 'sh app/migrate.sh "$h"',
      stop: `echo "stop ${tag}" >> "$b/events"${ownsCode ? '' : '; rm -f acme-runs'}`,
      start: `echo "start ${tag} $(cat app/VERSION)" >> "$b/events"${ownsCode ? '' : '; : > acme-runs'}`,
      ...(ownsCode ? {} : { runs: '[ -f acme-runs ]' }),
      healthy: async () => healthy(),
    });
  const group = groupTarget(
    { home: first, target: target(first, 'first', true, () => !(state.failFirst && version() !== '1.0.0')) },
    [{ home: second, target: target(second, 'acme', false, () => !(state.failSecond && version() !== '1.0.0')) }],
  );
  return { base, first, second, version, db, events, state, running, group };
}

describe('an update of a program folder two homes run', () => {
  it('stops, copies, migrates and starts both homes on the new version', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0');
    const homes = twoHomes();
    const result = await applyUpdate({
      current: '1.0.0',
      source: folderSource(releases),
      keys: [trusted.publicKey],
      target: homes.group,
      quiet: async () => ({ quiet: true }),
    });
    expect(result.outcome).toBe('updated');
    expect(homes.version()).toBe('1.1.0');
    expect(homes.db(homes.first)).toBe('schema 2');
    expect(homes.db(homes.second)).toBe('schema 2');
    expect(homes.events()).toEqual(['stop first', 'stop acme', 'start first 1.1.0', 'start acme 1.1.0']);
    // Each home's databases were copied into folders of its own.
    expect(existsSync(join(homes.base, 'update-backup', 'data.tar'))).toBe(true);
    expect(existsSync(join(homes.base, 'update-backup-acme', 'data.tar'))).toBe(true);
    expect(result.lines.join('\n')).toContain('every home');
  });

  it('puts both back on the old version and names the home that did not answer', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0');
    const homes = twoHomes();
    homes.state.failSecond = true;
    const result = await applyUpdate({
      current: '1.0.0',
      source: folderSource(releases),
      keys: [trusted.publicKey],
      target: homes.group,
      quiet: async () => ({ quiet: true }),
    });
    expect(result.outcome).toBe('rolled_back');
    expect(result.failed).toBe(homes.second);
    expect(result.reason).toContain(homes.second);
    expect(homes.version()).toBe('1.0.0');
    expect(homes.db(homes.first)).toBe('schema 1');
    expect(homes.db(homes.second)).toBe('schema 1');
    expect(homes.events().slice(-2)).toEqual(['start first 1.0.0', 'start acme 1.0.0']);
  });
});

describe('a home that was switched off before the update (PANT-4304)', () => {
  const run = async (homes: ReturnType<typeof twoHomes>) => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0');
    return applyUpdate({
      current: homes.version(),
      source: folderSource(releases),
      keys: [trusted.publicKey],
      target: homes.group,
      quiet: async () => ({ quiet: true }),
    });
  };

  it('gets its databases migrated and is not started', async () => {
    const homes = twoHomes();
    rmSync(homes.running);
    const result = await run(homes);
    expect(result.outcome).toBe('updated');
    expect(homes.db(homes.second)).toBe('schema 2');
    expect(homes.events()).toEqual(['stop first', 'stop acme', 'start first 1.1.0']);
    expect(existsSync(homes.running)).toBe(false);
    expect(result.lines.join('\n')).toContain(`${homes.second} was switched off before the update`);
    expect(existsSync(join(homes.base, 'update-was-acme'))).toBe(false);
  });

  it('gets its databases back after a rollback and is still not started', async () => {
    const homes = twoHomes();
    rmSync(homes.running);
    homes.state.failFirst = true;
    const result = await run(homes);
    expect(result.outcome).toBe('rolled_back');
    expect(homes.db(homes.second)).toBe('schema 1');
    expect(homes.events().filter((line) => line.startsWith('start acme'))).toEqual([]);
  });

  it('is still known to have run when an update that was cut off is taken up again', async () => {
    for (const ran of [true, false]) {
      const homes = twoHomes();
      if (!ran) rmSync(homes.running);
      // Cut off right after the copy: every service is stopped, the journal says it did not end.
      await homes.group.writeJournal(JSON.stringify({ from: '1.0.0', to: '1.1.0', state: 'running' }));
      await homes.group.stop();
      await homes.group.backupData();
      const result = await run(homes);
      expect(result.outcome).toBe('rolled_back');
      expect(existsSync(homes.running)).toBe(ran);
    }
  });
});

describe('the homes that run one program folder', () => {
  const unit = (home: string, cli: string, port: number) =>
    systemdUnit({ home, node: '/usr/bin/node', cli, env: { CARDEA_PORT: String(port) } });

  it('finds the other homes from the service files and tells which run the same folder', () => {
    const files = [
      {
        path: unitFilePath.service('cardea'),
        text: unit('/data/cardea/a/home', '/data/cardea/a/app/dist/cli.js', 8752),
      },
      {
        path: unitFilePath.service('cardea-acme-1'),
        text: unit('/data/cardea/acme', '/data/cardea/a/app/dist/cli.js', 8762),
      },
      {
        path: unitFilePath.service('cardea-acme-1-update'),
        text: unit('/data/cardea/acme', '/data/cardea/a/app/dist/cli.js', 8762),
      },
      {
        path: unitFilePath.service('cardea-other-2'),
        text: unit('/data/cardea/other', '/data/elsewhere/app/dist/cli.js', 8772),
      },
    ];
    const found = otherHomes(files, '/data/cardea/a/home', DEFAULT_SERVICE_NAMES, '/data/cardea/a');
    expect(found.map((one) => [one.home, one.names.name, one.port, one.sameFolder])).toEqual([
      ['/data/cardea/acme', 'cardea-acme-1', 8762, true],
      ['/data/cardea/other', 'cardea-other-2', 8772, false],
    ]);
  });

  it('keeps the copies of the first home where they were, and those of another in folders of its own', () => {
    expect(copiesOf(DEFAULT_SERVICE_NAMES)).toBe('');
    expect(copiesOf(serviceNames('cardea-acme-1'))).toBe('-acme-1');
  });
});

describe('group update with the shared page (door) on the same program folder (PANT-4911)', () => {
  function twoHomesWithDoor() {
    const base = tmp('cardea-door-install-');
    mkdirSync(join(base, 'app'));
    writeFileSync(join(base, 'app', 'VERSION'), '1.0.0\n');
    const first = join(base, 'home');
    const second = join(tmp('cardea-door-second-'), 'cardea-acme');
    for (const home of [first, second]) {
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'instance.db'), 'schema 1\n');
    }
    const version = () => readFileSync(join(base, 'app', 'VERSION'), 'utf8').trim();
    const db = (home: string) => readFileSync(join(home, 'instance.db'), 'utf8').trim();
    const events = () =>
      existsSync(join(base, 'events')) ? readFileSync(join(base, 'events'), 'utf8').trim().split('\n') : [];
    const state = { failSecond: false, failDoor: false };
    const doorRunning = join(base, 'door-runs');
    writeFileSync(doorRunning, '');
    const companyTarget = (home: string, tag: string, ownsCode: boolean, healthy: () => boolean) =>
      shellTarget({
        shell: localShell(),
        base,
        home,
        copies: ownsCode ? '' : `-${tag}`,
        ownsCode,
        build: '[ -f app.new/VERSION ]',
        migrate: 'sh app/migrate.sh "$h"',
        stop: `echo "stop ${tag}" >> "$b/events"`,
        start: `echo "start ${tag} $(cat app/VERSION)" >> "$b/events"`,
        healthy: async () => healthy(),
      });
    const doorRaw = shellTarget({
      shell: localShell(),
      base,
      home: base,
      copies: '-door',
      ownsCode: false,
      build: 'true',
      migrate: 'true',
      stop: 'echo "stop door" >> "$b/events"; rm -f door-runs',
      start: 'echo "start door $(cat app/VERSION)" >> "$b/events"; : > door-runs',
      runs: '[ -f door-runs ]',
      healthy: async () => !(state.failDoor && version() !== '1.0.0'),
    });
    const group = groupTarget(
      { home: first, target: companyTarget(first, 'first', true, () => true) },
      [
        {
          home: second,
          target: companyTarget(second, 'acme', false, () => !(state.failSecond && version() !== '1.0.0')),
        },
      ],
      { home: DOOR_UNIT, target: { ...doorRaw, leftOff: async () => [] } },
    );
    return { base, first, second, version, db, events, state, doorRunning, group };
  }

  it('stops the door first and starts it last with the new version', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0');
    const setup = twoHomesWithDoor();
    const result = await applyUpdate({
      current: '1.0.0',
      source: folderSource(releases),
      keys: [trusted.publicKey],
      target: setup.group,
      quiet: async () => ({ quiet: true }),
    });
    expect(result.outcome).toBe('updated');
    expect(setup.version()).toBe('1.1.0');
    expect(setup.db(setup.first)).toBe('schema 2');
    expect(setup.db(setup.second)).toBe('schema 2');
    expect(setup.events()).toEqual([
      'stop door',
      'stop first',
      'stop acme',
      'start first 1.1.0',
      'start acme 1.1.0',
      'start door 1.1.0',
    ]);
    // Door has no database backup folder, and its running marker is cleaned up.
    expect(existsSync(join(setup.base, 'update-backup-door'))).toBe(false);
    expect(existsSync(join(setup.base, 'update-was-door'))).toBe(false);
    // Target homes lists only real company homes (so quiet/live checks never open the door as a company).
    expect(setup.group.homes).toEqual([setup.first, setup.second]);
  });

  it('rolls back the door too (stopped first, started last on 1.0.0) when a company or the door fails health', async () => {
    for (const which of ['company', 'door'] as const) {
      const releases = tmp('cardea-releases-');
      publish(releases, '1.1.0');
      const setup = twoHomesWithDoor();
      if (which === 'company') setup.state.failSecond = true;
      else setup.state.failDoor = true;
      const result = await applyUpdate({
        current: '1.0.0',
        source: folderSource(releases),
        keys: [trusted.publicKey],
        target: setup.group,
        quiet: async () => ({ quiet: true }),
      });
      expect(result.outcome).toBe('rolled_back');
      expect(result.failed).toBe(which === 'company' ? setup.second : DOOR_UNIT);
      expect(setup.version()).toBe('1.0.0');
      expect(setup.db(setup.first)).toBe('schema 1');
      expect(setup.db(setup.second)).toBe('schema 1');
      expect(setup.events()).toEqual([
        'stop door',
        'stop first',
        'stop acme',
        'start first 1.1.0',
        'start acme 1.1.0',
        'start door 1.1.0',
        'stop door',
        'stop first',
        'stop acme',
        'start first 1.0.0',
        'start acme 1.0.0',
        'start door 1.0.0',
      ]);
    }
  });

  it('leaves a door that was stopped before the update off after update and after rollback', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0');
    const setup = twoHomesWithDoor();
    rmSync(setup.doorRunning);
    const result = await applyUpdate({
      current: '1.0.0',
      source: folderSource(releases),
      keys: [trusted.publicKey],
      target: setup.group,
      quiet: async () => ({ quiet: true }),
    });
    expect(result.outcome).toBe('updated');
    expect(setup.events()).toEqual(['stop door', 'stop first', 'stop acme', 'start first 1.1.0', 'start acme 1.1.0']);
    expect(existsSync(setup.doorRunning)).toBe(false);
  });

  it('parses the door unit file and wires one-cardea.service into createUpdateServices when it runs <base>/app', async () => {
    const text = doorUnit({
      node: '/usr/bin/node',
      cli: '/opt/cardea/app/apps/receptionist/dist/cli/main.js',
      configFolder: '/tmp/cfg',
      port: 8744,
    });
    expect(doorUnitCli(text)).toBe('/opt/cardea/app/apps/receptionist/dist/cli/main.js');
    expect(doorUnitPort(text)).toBe(8744);
    expect(doorUnitConfigFolder(text)).toBe('/tmp/cfg');

    // Verify realTarget discovers one-cardea.service pointing at <base>/app and stops it first, starts it last.
    const base = tmp('cardea-wired-');
    const appDir = join(base, 'app');
    const home = join(base, 'home');
    const config = tmp('cardea-wired-cfg-');
    const releases = tmp('cardea-wired-rel-');
    mkdirSync(join(appDir, 'release-keys'), { recursive: true });
    mkdirSync(home, { recursive: true });
    mkdirSync(join(config, UNIT_FOLDER), { recursive: true });
    writeFileSync(join(appDir, 'release-keys', 'test.pem'), trusted.publicKey.export({ type: 'spki', format: 'pem' }));
    const cliPath = join(appDir, 'apps/receptionist/dist/cli/main.js');
    writeFileSync(
      join(config, unitFilePath.service('cardea')),
      systemdUnit({ home, node: '/usr/bin/node', cli: cliPath, env: { CARDEA_PORT: '8752' } }),
    );
    writeFileSync(
      join(config, DOOR_UNIT_FILE),
      doorUnit({ node: '/usr/bin/node', cli: cliPath, configFolder: config, port: 8744 }),
    );
    const { openSystemStore } = await import('../../src/store/system-store.js');
    const sys = await openSystemStore(home as never);
    await sys.close();
    const { storeUpdateSetting } = await import('../../src/settings/update.js');
    await storeUpdateSetting(home as never, 'update.source', `folder:${releases}`, 'cli');
    const { writeRunFile } = await import('../../src/home/run-file.js');
    writeRunFile(home as never, { pid: process.pid, operatorUrl: 'http://127.0.0.1:8752' });
    publish(releases, '1.1.0');

    const systemdOps: string[] = [];
    const real = localShell({ PATH: process.env.PATH, HOME: process.env.HOME, XDG_CONFIG_HOME: config });
    const fakeShell: HostShell = {
      where: 'this machine',
      async run(argv, opts) {
        const script = argv[2] ?? '';
        // Intercept build/migrate commands (our minimal test tarball has no package.json/cli).
        if (script.includes('npm ci')) {
          return real.run(
            [
              'sh',
              '-c',
              'set -e; cd -- "$1"; rm -rf app.new update.tar.gz; cat > update.tar.gz; mkdir app.new; tar -xzf update.tar.gz -C app.new; rm -f update.tar.gz',
              'sh',
              base,
            ],
            opts,
          );
        }
        if (script.includes('update migrate --json')) return { code: 0, stdout: '{}', stderr: '' };
        if (hasServiceLine(script)) {
          // Play the service lines to record their order while letting shellTarget's update-was-door logic run.
          const rewritten = playServiceLines(script, (op, unit) => {
            systemdOps.push(`${op} ${unit}`);
          });
          const [cmd = 'sh', flag = '-c'] = argv;
          return real.run([cmd, flag, rewritten, ...argv.slice(3)], opts);
        }
        return real.run(argv, opts);
      },
    };
    const services = createUpdateServices({
      version: '1.0.0',
      // This fixture represents a host service, even when the gate itself runs in a container.
      inContainer: false,
      env: { XDG_CONFIG_HOME: config },
      local: fakeShell,
      root: appDir,
      cli: cliPath,
      liveCalls: async () => 0,
      fetchImpl: (async () => new Response('{"ok":true}', { status: 200 })) as typeof fetch,
    });
    // Simulate new company PID written right when cardea.service starts so localHealth sees the new process.
    const origRun = fakeShell.run;
    fakeShell.run = async (argv, opts) => {
      const res = await origRun(argv, opts);
      if ((argv[2] ?? '').includes(userServiceLine.start('cardea.service'))) {
        writeRunFile(home as never, { pid: process.ppid, operatorUrl: 'http://127.0.0.1:8752' });
      }
      return res;
    };
    const result = await services.apply(home as never, {});
    expect(result.outcome).toBe('updated');
    expect(systemdOps).toEqual([
      `stop ${DOOR_UNIT}`,
      'stop cardea.service',
      'start cardea.service',
      `start ${DOOR_UNIT}`,
    ]);
  });
});
