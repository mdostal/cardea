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
import { applyUpdate } from '../../src/update/engine.js';
import { groupTarget } from '../../src/update/group.js';
import { copiesOf, otherHomes } from '../../src/update/services.js';
import { folderSource, releaseFiles } from '../../src/update/source.js';
import { shellTarget } from '../../src/update/target.js';
import { signedMessage } from '../../src/update/verify.js';
import { localShell } from '../../src/where/host.js';
import { DEFAULT_SERVICE_NAMES, serviceNames } from '../../src/where/service.js';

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
    [
      '[Service]',
      `Environment=CARDEA_HOME=${home}`,
      `Environment=CARDEA_PORT=${port}`,
      `ExecStart=/usr/bin/node ${cli} start`,
    ].join('\n');

  it('finds the other homes from the service files and tells which run the same folder', () => {
    const files = [
      {
        path: 'systemd/user/cardea.service',
        text: unit('/data/cardea/a/home', '/data/cardea/a/app/dist/cli.js', 8752),
      },
      {
        path: 'systemd/user/cardea-acme-1.service',
        text: unit('/data/cardea/acme', '/data/cardea/a/app/dist/cli.js', 8762),
      },
      {
        path: 'systemd/user/cardea-acme-1-update.service',
        text: unit('/data/cardea/acme', '/data/cardea/a/app/dist/cli.js', 8762),
      },
      {
        path: 'systemd/user/cardea-other-2.service',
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
