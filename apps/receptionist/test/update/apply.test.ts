// `cardea update apply` against a local fake release source (PANT-3318): a folder of signed release
// archives and a real install laid out in a temporary folder, stepped by the same sh scripts a real
// install runs. Proves the update applies, that a failed migration or health check puts back both the
// code and the databases, that nothing restarts while a call is live or a meeting is near, and that an
// unverified release is refused before anything is staged.
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyUpdate } from '../../src/update/engine.js';
import { judgeQuiet, type Quiet } from '../../src/update/quiet.js';
import { folderSource, releaseFiles } from '../../src/update/source.js';
import { shellTarget } from '../../src/update/target.js';
import { signedMessage } from '../../src/update/verify.js';
import { localShell } from '../../src/where/host.js';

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
const stranger = generateKeyPairSync('ed25519');

/** The migration a release ships: what it does to the home decides how the update goes. */
const MIGRATE_OK = 'echo "schema 2" > "$1/instance.db"\n';
const MIGRATE_FAILS = 'echo "schema 2" > "$1/instance.db"\necho "new" > "$1/memory.db"\nexit 1\n';

/** Writes release `version` into the folder source, signed by `key` (or unsigned). */
function publish(
  folder: string,
  version: string,
  opts: { migrate?: string; key?: KeyObject | null; tamper?: boolean } = {},
): void {
  const stage = tmp('cardea-release-');
  writeFileSync(join(stage, 'VERSION'), `${version}\n`);
  writeFileSync(join(stage, 'migrate.sh'), opts.migrate ?? MIGRATE_OK);
  const files = releaseFiles(version);
  const archivePath = join(folder, files.archive);
  execFileSync('tar', ['-czf', archivePath, '-C', stage, '.']);
  const archive = readFileSync(archivePath);
  if (opts.key !== null) {
    const signature = sign(null, signedMessage(version, archive), opts.key ?? trusted.privateKey);
    writeFileSync(join(folder, files.signature), signature.toString('base64'));
  }
  if (opts.tamper === true) writeFileSync(archivePath, Buffer.concat([archive, Buffer.from('extra')]));
}

interface Install {
  base: string;
  version(): string;
  db(name: string): string | undefined;
  events(): string[];
  failHealth: boolean;
}

/** An install of 1.0.0 with one database, and a target that steps it with sh. */
function install() {
  const base = tmp('cardea-install-');
  mkdirSync(join(base, 'app'));
  mkdirSync(join(base, 'home'));
  writeFileSync(join(base, 'app', 'VERSION'), '1.0.0\n');
  writeFileSync(join(base, 'home', 'instance.db'), 'schema 1\n');
  const state: Install = {
    base,
    version: () => readFileSync(join(base, 'app', 'VERSION'), 'utf8').trim(),
    db: (name) =>
      existsSync(join(base, 'home', name)) ? readFileSync(join(base, 'home', name), 'utf8').trim() : undefined,
    events: () =>
      existsSync(join(base, 'events')) ? readFileSync(join(base, 'events'), 'utf8').trim().split('\n') : [],
    failHealth: false,
  };
  const target = shellTarget({
    shell: localShell(),
    base,
    home: 'home',
    build: '[ -f app.new/VERSION ]',
    migrate: 'sh app/migrate.sh "$h"',
    stop: 'echo stop >> "$b/events"',
    start: 'echo "start $(cat app/VERSION)" >> "$b/events"',
    healthy: async () => !(state.failHealth && state.version() !== '1.0.0'),
  });
  return { state, target };
}

const quietNow = async (): Promise<Quiet> => ({ quiet: true });

describe('update apply', () => {
  it('builds beside the old version, migrates and restarts on the new one', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0');
    const { state, target } = install();
    const result = await applyUpdate({
      current: '1.0.0',
      source: folderSource(releases),
      keys: [trusted.publicKey],
      target,
      quiet: quietNow,
    });
    expect(result.outcome).toBe('updated');
    expect(result.to).toBe('1.1.0');
    expect(state.version()).toBe('1.1.0');
    expect(state.db('instance.db')).toBe('schema 2');
    expect(state.events()).toEqual(['stop', 'start 1.1.0']);
    // The old version stays beside it until the next update; the backup of the databases too.
    expect(readFileSync(join(state.base, 'app.old', 'VERSION'), 'utf8').trim()).toBe('1.0.0');
    expect(existsSync(join(state.base, 'update-backup', 'data.tar'))).toBe(true);
  });

  it('reports current when the running version is the newest', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.0.0');
    const { state, target } = install();
    const result = await applyUpdate({
      current: '1.0.0',
      source: folderSource(releases),
      keys: [trusted.publicKey],
      target,
    });
    expect(result.outcome).toBe('current');
    expect(state.events()).toEqual([]);
  });

  it('puts back the old code and the old databases when a migration fails', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0', { migrate: MIGRATE_FAILS });
    const { state, target } = install();
    const result = await applyUpdate({
      current: '1.0.0',
      source: folderSource(releases),
      keys: [trusted.publicKey],
      target,
    });
    expect(result.outcome).toBe('rolled_back');
    expect(result.reason).toContain('migrating the databases failed');
    expect(state.version()).toBe('1.0.0');
    // The half-migrated database is the old one again, and the database the migration made is gone.
    expect(state.db('instance.db')).toBe('schema 1');
    expect(state.db('memory.db')).toBeUndefined();
    expect(state.events()).toEqual(['stop', 'stop', 'start 1.0.0']);
  });

  it('puts back the old code and the old databases when the health check fails', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0');
    const { state, target } = install();
    state.failHealth = true;
    const result = await applyUpdate({
      current: '1.0.0',
      source: folderSource(releases),
      keys: [trusted.publicKey],
      target,
    });
    expect(result.outcome).toBe('rolled_back');
    expect(result.reason).toContain('did not answer its health check');
    expect(state.version()).toBe('1.0.0');
    expect(state.db('instance.db')).toBe('schema 1');
    expect(state.events()).toEqual(['stop', 'start 1.1.0', 'stop', 'start 1.0.0']);
  });

  it('never stops the service when the new version does not build', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0');
    const { state } = install();
    const target = shellTarget({
      shell: localShell(),
      base: state.base,
      home: 'home',
      build: 'exit 3',
      migrate: 'true',
      stop: 'echo stop >> "$b/events"',
      start: 'echo start >> "$b/events"',
      healthy: async () => true,
    });
    const result = await applyUpdate({
      current: '1.0.0',
      source: folderSource(releases),
      keys: [trusted.publicKey],
      target,
    });
    expect(result.outcome).toBe('build_failed');
    expect(state.events()).toEqual([]);
    expect(state.version()).toBe('1.0.0');
    expect(existsSync(join(state.base, 'app.new'))).toBe(false);
  });

  const NOW = Date.parse('2026-12-22T10:00:00Z');
  for (const [name, facts] of [
    ['a call is live', { liveCalls: 1, meetingsInProgress: 0 }],
    [
      'a meeting starts inside the window',
      { liveCalls: 0, meetingsInProgress: 0, nextMeetingAt: '2026-12-22T10:45:00Z' },
    ],
  ] as const) {
    it(`does not restart while ${name}`, async () => {
      const releases = tmp('cardea-releases-');
      publish(releases, '1.1.0');
      const { state, target } = install();
      const result = await applyUpdate({
        current: '1.0.0',
        source: folderSource(releases),
        keys: [trusted.publicKey],
        target,
        quiet: async () => judgeQuiet(facts, { now: NOW, windowMinutes: 60 }),
      });
      expect(result.outcome).toBe('waiting');
      expect(state.events()).toEqual([]);
      expect(state.version()).toBe('1.0.0');
      expect(state.db('instance.db')).toBe('schema 1');
      expect(existsSync(join(state.base, 'app.new'))).toBe(false);
    });
  }

  for (const [name, opts, keys, reason] of [
    [
      'signed by an untrusted key',
      { key: stranger.privateKey },
      () => [trusted.publicKey],
      'not signed by a trusted key',
    ],
    ['tampered with after signing', { tamper: true }, () => [trusted.publicKey], 'not signed by a trusted key'],
    ['unsigned', { key: null }, () => [trusted.publicKey], 'is not signed'],
    ['signed, with no trusted key', {}, () => [], 'no release signing key is trusted'],
  ] as const) {
    it(`refuses a release ${name} and stages nothing`, async () => {
      const releases = tmp('cardea-releases-');
      publish(releases, '1.1.0', opts);
      const { state, target } = install();
      const result = await applyUpdate({
        current: '1.0.0',
        source: folderSource(releases),
        keys: keys(),
        target,
        quiet: quietNow,
      });
      expect(result.outcome).toBe('refused');
      expect(result.reason).toContain(reason);
      expect(state.events()).toEqual([]);
      expect(state.version()).toBe('1.0.0');
      expect(existsSync(join(state.base, 'app.new'))).toBe(false);
    });
  }
});

describe('the quiet judgement', () => {
  const now = Date.parse('2026-12-22T10:00:00Z');
  const quiet = (facts: Parameters<typeof judgeQuiet>[0], windowMinutes = 60) =>
    judgeQuiet(facts, { now, windowMinutes });

  it('is quiet with no call and no meeting', () => {
    expect(quiet({ liveCalls: 0, meetingsInProgress: 0 })).toEqual({ quiet: true });
  });

  it('is not quiet during a call or a meeting', () => {
    expect(quiet({ liveCalls: 2, meetingsInProgress: 0 })).toEqual({ quiet: false, reason: '2 calls are live' });
    expect(quiet({ liveCalls: 0, meetingsInProgress: 1 }).quiet).toBe(false);
  });

  it('keeps the configured window before a meeting', () => {
    const at = '2026-12-22T11:30:00Z';
    expect(quiet({ liveCalls: 0, meetingsInProgress: 0, nextMeetingAt: at }).quiet).toBe(true);
    expect(quiet({ liveCalls: 0, meetingsInProgress: 0, nextMeetingAt: at }, 90).quiet).toBe(false);
    expect(quiet({ liveCalls: 0, meetingsInProgress: 0, nextMeetingAt: '2026-12-22T11:00:00Z' }).quiet).toBe(false);
  });
});
