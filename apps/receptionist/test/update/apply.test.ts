// `cardea update apply` against a local fake release source (PANT-3318): a folder of signed release
// archives and a real install laid out in a temporary folder, stepped by the same sh scripts a real
// install runs. Proves the update applies, that a failed migration or health check puts back both the
// code and the databases, that nothing restarts while a call is live or a meeting is near, and that an
// unverified release is refused before anything is staged. An update killed at any step is finished
// by the next run: forward once the new version answers, else back, never restoring the databases twice
// and setting newer ones aside; recovery waits for a live call like an update does.
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyUpdate, bootId, discardUpdateCopies, pruneUpdateCopies } from '../../src/update/engine.js';
import { judgeQuiet, type Quiet } from '../../src/update/quiet.js';
import { sharedSource } from '../../src/update/shared.js';
import { folderSource, releaseFiles } from '../../src/update/source.js';
import { HEAL_APP, shellTarget, UpdateStepError } from '../../src/update/target.js';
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
    // A start fails while the file fail-start exists: how a rollback that cannot finish looks.
    start: 'if [ -f "$b/fail-start" ]; then exit 1; fi\necho "start $(cat app/VERSION)" >> "$b/events"',
    healthy: async () => !(state.failHealth && state.version() !== '1.0.0'),
    // The service answers once started, and while it is not stopped again.
    answers: async () =>
      (state.events().at(-1) ?? '').startsWith('start') && !(state.failHealth && state.version() !== '1.0.0'),
  });
  return { state, target };
}

/** A process id that no longer runs. */
const deadPid = () => Number(execFileSync('sh', ['-c', 'echo $$'], { encoding: 'utf8' }).trim());

/** The databases a rollback set aside, by file: what each held. */
function setAside(base: string): Record<string, string>[] {
  const aside = join(base, 'update-aside');
  if (!existsSync(aside)) return [];
  return readdirSync(aside).map((dir) =>
    Object.fromEntries(
      readdirSync(join(aside, dir)).map((file) => [file, readFileSync(join(aside, dir, file), 'utf8').trim()]),
    ),
  );
}

/** The steps of an update in the order the engine runs them; a kill can come after any of them. */
const STEPS = ['stage', 'journal', 'stop', 'backup', 'half-swap', 'swap', 'migrate', 'started', 'start'] as const;
type Step = (typeof STEPS)[number];

/** Runs an update of `target` to 1.1.0 step by step as the engine does, and stops dead after `last`. */
async function killedAfter(last: Step, releases: string, base: string, target: ReturnType<typeof install>['target']) {
  const steps: Record<Step, () => Promise<unknown>> = {
    stage: async () => {
      expect((await target.lock(`${hostname()} ${deadPid()} ${bootId()}`)).taken).toBe(true);
      await target.stage(readFileSync(join(releases, releaseFiles('1.1.0').archive)), '1.1.0');
    },
    journal: () => target.writeJournal(JSON.stringify({ from: '1.0.0', to: '1.1.0', state: 'running' })),
    stop: () => target.stop(),
    backup: () => target.backupData(),
    // The first of the two folder moves: app.old and app.new, no app.
    'half-swap': async () => {
      execFileSync('sh', ['-c', ': > update-backup/swapped && mv app app.old'], { cwd: base });
    },
    swap: async () => {
      execFileSync('sh', ['-c', 'mv app.old app && rm -f update-backup/swapped'], { cwd: base });
      await target.swap('1.1.0');
    },
    migrate: () => target.migrate('1.1.0'),
    started: () => target.writeJournal(JSON.stringify({ from: '1.0.0', to: '1.1.0', state: 'running', started: true })),
    start: () => target.start(),
  };
  for (const step of STEPS) {
    await steps[step]();
    if (step === last) return;
  }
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

describe('an update that fails or is interrupted part way', () => {
  const apply = (releases: string, target: ReturnType<typeof install>['target'], current = '1.0.0') =>
    applyUpdate({ current, source: folderSource(releases), keys: [trusted.publicKey], target, quiet: quietNow });

  it('keeps the only backup when the rollback fails, and a rerun puts it back', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0', { migrate: MIGRATE_FAILS });
    const { state, target } = install();
    writeFileSync(join(state.base, 'fail-start'), '');
    const failed = await apply(releases, target);
    expect(failed.outcome).toBe('rollback_failed');
    // The old databases are back already; the copy stays until the service runs on them again.
    expect(state.db('instance.db')).toBe('schema 1');
    expect(existsSync(join(state.base, 'update-backup', 'data.tar'))).toBe(true);
    expect(existsSync(join(state.base, 'update-backup', 'pending'))).toBe(true);

    // A rerun never backs up again over that copy, and never puts it back twice: it starts 1.0.0 on
    // the databases as they are now.
    writeFileSync(join(state.base, 'home', 'instance.db'), 'schema 1 and later\n');
    rmSync(join(state.base, 'fail-start'));
    const rerun = await apply(releases, target);
    expect(rerun.outcome).toBe('rolled_back');
    expect(rerun.lines[0]).toContain('Trying again to put 1.0.0 back');
    expect(state.version()).toBe('1.0.0');
    expect(state.db('instance.db')).toBe('schema 1 and later');
    expect(state.events().at(-1)).toBe('start 1.0.0');
    expect(existsSync(join(state.base, 'update-journal'))).toBe(false);
    expect(existsSync(join(state.base, 'update-backup', 'pending'))).toBe(false);
  });

  it('refuses to back up over a copy that was not put back', async () => {
    const { state, target } = install();
    mkdirSync(join(state.base, 'update-backup'));
    writeFileSync(join(state.base, 'update-backup', 'data.tar'), 'the only copy');
    writeFileSync(join(state.base, 'update-backup', 'pending'), '');
    await expect(target.backupData()).rejects.toThrow('has not put back');
    expect(readFileSync(join(state.base, 'update-backup', 'data.tar'), 'utf8')).toBe('the only copy');
  });

  it('checks the extracted copy before it touches a live database', async () => {
    const { state, target } = install();
    await target.backupData();
    // A copy that lacks a database it lists is refused: the live ones stay as they are.
    execFileSync('tar', ['-cf', join(state.base, 'update-backup', 'data.tar'), '-T', '/dev/null']);
    writeFileSync(join(state.base, 'home', 'instance.db'), 'schema 2\n');
    await expect(target.restoreData()).rejects.toThrow('the backup lacks ./instance.db');
    expect(state.db('instance.db')).toBe('schema 2');
  });

  it('puts the old code back when a step of the swap after the move fails', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0');
    const { state, target } = install();
    const result = await apply(releases, {
      ...target,
      async swap(version) {
        await target.swap(version);
        throw new UpdateStepError('systemctl --user daemon-reload failed');
      },
    });
    expect(result.outcome).toBe('rolled_back');
    expect(state.version()).toBe('1.0.0');
    expect(existsSync(join(state.base, 'app.new'))).toBe(false);
    expect(state.events()).toEqual(['stop', 'stop', 'start 1.0.0']);
  });

  it('finishes an update killed after the swap before it reports the newest release', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0', { migrate: MIGRATE_FAILS });
    const { state, target } = install();
    // What a process killed during the migration leaves: its lock, its journal, the swapped code.
    const dead = Number(execFileSync('sh', ['-c', 'echo $$'], { encoding: 'utf8' }).trim());
    expect((await target.lock(`${hostname()} ${dead}`)).taken).toBe(true);
    await target.writeJournal(JSON.stringify({ from: '1.0.0', to: '1.1.0', state: 'running' }));
    await target.stage(readFileSync(join(releases, releaseFiles('1.1.0').archive)), '1.1.0');
    await target.stop();
    await target.backupData();
    await target.swap('1.1.0');
    await target.migrate('1.1.0').catch(() => undefined);
    expect(state.version()).toBe('1.1.0');

    // The rerun reads 1.1.0 as installed, yet does not say "newest": it puts 1.0.0 back and starts it.
    const rerun = await apply(releases, target, '1.1.0');
    expect(rerun.outcome).toBe('rolled_back');
    expect(rerun.lines[0]).toContain('did not end');
    expect(state.version()).toBe('1.0.0');
    expect(state.db('instance.db')).toBe('schema 1');
    expect(state.db('memory.db')).toBeUndefined();
    expect(state.events().at(-1)).toBe('start 1.0.0');
    expect(existsSync(join(state.base, 'update.lock'))).toBe(false);
  });

  it('runs one update at a time: a held lock leaves everything as it is', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0');
    const { state, target } = install();
    // Held by this very process: a live holder, as the timer is while a person runs apply.
    expect((await target.lock(`${hostname()} ${process.pid}`)).taken).toBe(true);
    const result = await apply(releases, target);
    expect(result.outcome).toBe('busy');
    expect(state.events()).toEqual([]);
    expect(state.version()).toBe('1.0.0');
    expect(existsSync(join(state.base, 'app.new'))).toBe(false);

    // A lock older than three hours is stale, whoever left it.
    const old = new Date(Date.now() - 4 * 3600_000);
    utimesSync(join(state.base, 'update.lock'), old, old);
    expect((await apply(releases, target)).outcome).toBe('updated');
  });
});

describe('an update killed at any step (review A to D)', () => {
  const apply = (
    releases: string,
    target: ReturnType<typeof install>['target'],
    current: string,
    extra: Partial<Parameters<typeof applyUpdate>[0]> = {},
  ) =>
    applyUpdate({
      current,
      source: folderSource(releases),
      keys: [trusted.publicKey],
      target,
      quiet: quietNow,
      ...extra,
    });

  for (const step of STEPS.filter((s) => s !== 'start')) {
    it(`killed after ${step}: the next run ends with 1.0.0 on its own databases`, async () => {
      const releases = tmp('cardea-releases-');
      publish(releases, '1.1.0');
      const { state, target } = install();
      await killedAfter(step, releases, state.base, target);
      // With no app the cardea command cannot run: the launcher and the timer put app.old back first.
      if (step === 'half-swap') {
        expect(existsSync(join(state.base, 'app'))).toBe(false);
        execFileSync('sh', ['-c', HEAL_APP], { cwd: state.base });
      }
      const rerun = await apply(releases, target, state.version());
      if (step === 'stage') {
        // No journal yet: nothing was stopped, so the rerun simply updates.
        expect(rerun.outcome).toBe('updated');
        expect(state.version()).toBe('1.1.0');
        return;
      }
      expect(rerun.outcome).toBe('rolled_back');
      expect(state.version()).toBe('1.0.0');
      expect(state.db('instance.db')).toBe('schema 1');
      expect(state.events().at(-1)).toBe('start 1.0.0');
      expect(existsSync(join(state.base, 'update-journal'))).toBe(false);
      expect(existsSync(join(state.base, 'update.lock'))).toBe(false);
      expect(existsSync(join(state.base, 'update-backup', 'pending'))).toBe(false);
      // What the migration wrote is set aside, not deleted.
      if (step === 'migrate' || step === 'started') {
        expect(setAside(state.base)).toContainEqual({ 'instance.db': 'schema 2' });
      }
    });
  }

  it('killed after the new version started and answers: the next run keeps it (A)', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0');
    const { state, target } = install();
    await killedAfter('start', releases, state.base, target);
    // It took a call before the next run.
    writeFileSync(join(state.base, 'home', 'instance.db'), 'schema 2 and a call\n');
    const rerun = await apply(releases, target, '1.1.0');
    expect(rerun.outcome).toBe('updated');
    expect(rerun.lines[0]).toContain('so it stays');
    expect(state.version()).toBe('1.1.0');
    expect(state.db('instance.db')).toBe('schema 2 and a call');
    expect(state.events()).toEqual(['stop', 'start 1.1.0']);
    expect(existsSync(join(state.base, 'update-journal'))).toBe(false);
    expect(existsSync(join(state.base, 'update-backup', 'kept'))).toBe(true);
  });

  it('killed after the new version started and does not answer: the next run puts 1.0.0 back and sets its data aside (A)', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0');
    const { state, target } = install();
    state.failHealth = true;
    await killedAfter('start', releases, state.base, target);
    writeFileSync(join(state.base, 'home', 'instance.db'), 'schema 2 and a call\n');
    const rerun = await apply(releases, target, '1.1.0');
    expect(rerun.outcome).toBe('rolled_back');
    expect(state.version()).toBe('1.0.0');
    expect(state.db('instance.db')).toBe('schema 1');
    expect(setAside(state.base)).toContainEqual({ 'instance.db': 'schema 2 and a call' });
    expect(rerun.lines.join('\n')).toContain('set aside');
  });

  it('never puts the databases back twice: after a slow health check 1.0.0 keeps what it took since (A)', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0', { migrate: MIGRATE_FAILS });
    const { state, target } = install();
    // The rollback starts 1.0.0 on its own databases; its health check is too slow and counts as failed.
    const failed = await apply(releases, { ...target, healthy: async () => false }, '1.0.0');
    expect(failed.outcome).toBe('rollback_failed');
    expect(failed.lines.join('\n')).toContain('The old databases are back');
    expect(state.db('instance.db')).toBe('schema 1');
    expect(JSON.parse(readFileSync(join(state.base, 'update-journal'), 'utf8')).restored).toBe(true);

    // 1.0.0 ran all along and took a call; the next run sees it answer and only ends the update.
    writeFileSync(join(state.base, 'home', 'instance.db'), 'schema 1 and a call\n');
    const events = state.events().length;
    const rerun = await apply(releases, target, '1.0.0');
    expect(rerun.outcome).toBe('rolled_back');
    expect(state.db('instance.db')).toBe('schema 1 and a call');
    expect(state.events()).toHaveLength(events);
    expect(existsSync(join(state.base, 'update-journal'))).toBe(false);
  });

  it('killed after the rollback put the databases back: the next run starts 1.0.0 without a second restore (A)', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0');
    const { state, target } = install();
    await killedAfter('migrate', releases, state.base, target);
    // The rollback got as far as the databases, then was killed.
    await target.stop();
    await target.restoreCode();
    await target.restoreData();
    await target.writeJournal(JSON.stringify({ from: '1.0.0', to: '1.1.0', state: 'running', restored: true }));
    writeFileSync(join(state.base, 'home', 'instance.db'), 'schema 1, touched after the restore\n');
    const rerun = await apply(releases, target, state.version());
    expect(rerun.outcome).toBe('rolled_back');
    expect(state.db('instance.db')).toBe('schema 1, touched after the restore');
    expect(state.events().at(-1)).toBe('start 1.0.0');
  });

  it('waits for a live call before recovery stops anything, from the timer too (B)', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0');
    const { state, target } = install();
    await killedAfter('start', releases, state.base, target);
    state.failHealth = true;
    const events = state.events();
    const busy = await apply(releases, target, '1.1.0', {
      live: async () => judgeQuiet({ liveCalls: 1, meetingsInProgress: 0 }, { now: Date.now(), windowMinutes: 0 }),
    });
    expect(busy.outcome).toBe('waiting');
    expect(busy.reason).toContain('call');
    expect(state.events()).toEqual(events);
    expect(state.version()).toBe('1.1.0');
    expect(existsSync(join(state.base, 'update-journal'))).toBe(true);

    // With no live check given, recovery asks the same quiet check an update asks.
    const timer = await apply(releases, target, '1.1.0', {
      quiet: async () => ({ quiet: false, reason: 'a meeting is in progress' }),
    });
    expect(timer.outcome).toBe('waiting');
    expect(state.events()).toEqual(events);

    expect((await apply(releases, target, '1.1.0')).outcome).toBe('rolled_back');
  });

  it('lets a person go on past an unreadable database with a warning, while the timer waits (C)', async () => {
    const facts = { liveCalls: 0, meetingsInProgress: 0, unreadable: ['front-desk'] };
    const timer = judgeQuiet(facts, { now: Date.now(), windowMinutes: 60 });
    expect(timer.quiet).toBe(false);
    const person = judgeQuiet(facts, { now: Date.now(), windowMinutes: 60, acceptUnreadable: true });
    expect(person).toEqual({ quiet: true, warning: expect.stringContaining('front-desk could not be opened') });
    // A live call still wins over going on.
    expect(
      judgeQuiet({ ...facts, liveCalls: 1 }, { now: Date.now(), windowMinutes: 60, acceptUnreadable: true }).quiet,
    ).toBe(false);

    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0');
    const { state, target } = install();
    const waits = await apply(releases, target, '1.0.0', { quiet: async () => timer });
    expect(waits.outcome).toBe('waiting');
    const goes = await apply(releases, target, '1.0.0', { quiet: async () => person });
    expect(goes.outcome).toBe('updated');
    expect(goes.lines.join('\n')).toContain('Warning: the database of front-desk could not be opened');
    expect(state.version()).toBe('1.1.0');
  });

  it('takes over a lock left before a restart, though its process id runs again (D)', async () => {
    const releases = tmp('cardea-releases-');
    publish(releases, '1.1.0');
    const { state, target } = install();
    // This very process id, alive, but recorded in another boot.
    expect((await target.lock(`${hostname()} ${process.pid} t1`)).taken).toBe(true);
    expect((await apply(releases, target, '1.0.0')).outcome).toBe('updated');
    expect(state.version()).toBe('1.1.0');
  });

  it('lets only one of two processes take over the same dead lock (D)', async () => {
    const { state, target } = install();
    const dead = `${hostname()} ${deadPid()} ${bootId()}`;
    expect((await target.lock(dead)).taken).toBe(true);
    const both = await Promise.all([target.takeOver('one', dead), target.takeOver('two', dead)]);
    expect(both.filter((answer) => answer.taken)).toHaveLength(1);
    const winner = both[0]?.taken ? 'one' : 'two';
    expect(readFileSync(join(state.base, 'update.lock', 'owner'), 'utf8').trim()).toBe(winner);
    // The lock is the winner's now: a late third taking over the dead owner gets nothing.
    expect((await target.takeOver('three', dead)).taken).toBe(false);
  });
});

describe('the database copies an update keeps (E)', () => {
  async function updated() {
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
    mkdirSync(join(state.base, 'update-aside', 'earlier'), { recursive: true });
    writeFileSync(join(state.base, 'update-aside', 'earlier', 'instance.db'), 'a caller\n');
    return { state, target };
  }
  const age = (path: string, days: number) => {
    const then = new Date(Date.now() - days * 86_400_000);
    utimesSync(path, then, then);
  };

  it('deletes them a week after the new version answered', async () => {
    const { state, target } = await updated();
    expect(await pruneUpdateCopies(target)).toEqual([]);
    expect(existsSync(join(state.base, 'update-backup', 'data.tar'))).toBe(true);

    age(join(state.base, 'update-backup', 'kept'), 8);
    age(join(state.base, 'update-aside', 'earlier'), 8);
    expect((await pruneUpdateCopies(target)).sort()).toEqual(['update-aside/earlier', 'update-backup']);
    expect(existsSync(join(state.base, 'update-backup'))).toBe(false);
    expect(existsSync(join(state.base, 'update-aside', 'earlier'))).toBe(false);
  });

  it('never deletes the copy an update that did not end still needs', async () => {
    const { state, target } = await updated();
    writeFileSync(join(state.base, 'update-backup', 'pending'), '');
    age(join(state.base, 'update-backup', 'kept'), 30);
    expect(await pruneUpdateCopies(target)).not.toContain('update-backup');
    expect(existsSync(join(state.base, 'update-backup', 'data.tar'))).toBe(true);
  });

  it('deletes them all when a caller is erased, except a copy still needed', async () => {
    const { state, target } = await updated();
    expect(await discardUpdateCopies(target)).toEqual({ pendingKept: false });
    expect(existsSync(join(state.base, 'update-backup'))).toBe(false);
    expect(existsSync(join(state.base, 'update-aside'))).toBe(false);

    await target.backupData();
    expect(await discardUpdateCopies(target)).toEqual({ pendingKept: true });
    expect(existsSync(join(state.base, 'update-backup', 'data.tar'))).toBe(true);
  });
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

// Release builders supply the pinned compiled core. No private package fetch during public npm ci.
describe.skipIf(!process.env.CARDEA_UPDATER_CORE)('public signed update channel', () => {
  async function channel(breaking = false) {
    const { state, target } = install();
    const home = join(state.base, 'home');
    const root = tmp('cardea-channel-');
    const core = await import(join(String(process.env.CARDEA_UPDATER_CORE), 'index.js'));
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(join(root, 'key.pem'), trusted.publicKey.export({ type: 'spki', format: 'pem' }));
    writeFileSync(
      join(root, 'update.config.json'),
      JSON.stringify({ key: 'key.pem', release: { address: 'https://example.org/' } }),
    );
    const version = '1.1.0';
    publish(root, version);
    const name = releaseFiles(version).archive;
    const path = join(root, name);
    const archive = readFileSync(path);
    function issue(summary: string) {
      const bytes = Buffer.from(
        JSON.stringify({
          schema: 'pantheon.release/v1',
          product: 'mdostal/cardea',
          version,
          summary,
          commit: '123abcd',
          kind: breaking ? 'breaking' : 'easy',
          min_from: '1.0.0',
          changes: [],
          data_reversible: !breaking,
          checks: { gate: 'passed', steps: ['release-guard'] },
          breaks: breaking ? [{ area: 'data', what: 'schema', plain: 'Changes your database.' }] : [],
          breaking_versions: breaking ? [version] : [],
          files: [{ name, size: archive.length, sha256: createHash('sha256').update(archive).digest('hex') }],
        }),
      );
      writeFileSync(join(root, 'release.json'), bytes);
      writeFileSync(join(root, 'release.json.sig'), sign(null, bytes, trusted.privateKey).toString('base64'));
    }
    issue('Faster calls');
    const requests: string[] = [];
    const source = sharedSource(
      root,
      home,
      '1.0.0',
      async (url) => {
        const file = new URL(String(url)).pathname.slice(1);
        requests.push(file);
        return new Response(readFileSync(join(root, file)));
      },
      core,
    );
    const deps = {
      source,
      current: '1.0.0',
      keys: [trusted.publicKey],
      target,
      quiet: async () => ({ quiet: true as const }),
    };
    return { state, home, root, path, requests, deps, issue };
  }

  it('installs a guarded easy release only while idle and reports it after health', async () => {
    const { deps, requests, state } = await channel();
    expect(
      (await applyUpdate({ ...deps, automatic: true, quiet: async () => ({ quiet: false, reason: 'live call' }) }))
        .outcome,
    ).toBe('waiting');
    expect(requests).toEqual(['release.json', 'release.json.sig']);
    expect(state.events()).toEqual([]);
    const result = await applyUpdate({ ...deps, automatic: true });
    expect(result.outcome).toBe('updated');
    expect(result.lines.at(-1)).toBe('Updated to 1.1.0: Faster calls');
  });

  it('binds confirmation to the manifest and restores the verified copy on bad health', async () => {
    const { deps, state, issue } = await channel(true);
    const offer = await deps.source.latest();
    expect(offer?.details?.warnings).toEqual(['Changes your database.']);
    expect((await applyUpdate({ ...deps, automatic: true })).outcome).toBe('waiting');
    issue('Different release');
    expect((await applyUpdate({ ...deps, confirmation: String(offer?.details?.confirmation) })).outcome).toBe(
      'waiting',
    );
    expect(state.events()).toEqual([]);
    const confirmation = (await deps.source.latest())?.details?.confirmation;
    expect(confirmation).toHaveLength(64);
    state.failHealth = true;
    expect((await applyUpdate({ ...deps, confirmation: String(confirmation) })).outcome).toBe('rolled_back');
    expect(state.db('instance.db')).toBe('schema 1');
    expect(state.version()).toBe('1.0.0');
  });

  it('refuses modified bytes before staging and makes zero requests while off', async () => {
    const { deps, state, requests, home, path, root } = await channel();
    writeFileSync(join(home, 'settings.json'), '{"updates":false}');
    await expect(applyUpdate(deps)).rejects.toThrow('disabled');
    expect(requests).toEqual([]);
    writeFileSync(join(home, 'settings.json'), '{}');
    writeFileSync(path, 'corrupt');
    await expect(applyUpdate(deps)).rejects.toThrow('signed with');
    writeFileSync(join(root, 'release.json'), 'invalid');
    await expect(applyUpdate(deps)).rejects.toThrow('not signed');
    expect(state.events()).toEqual([]);
  });
});
