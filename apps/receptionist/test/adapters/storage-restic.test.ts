// PANT-2887 — `storage.restic`: encrypted off-site backups. A fake restic checks the arguments, the
// environment and the retention; with CARDEA_RESTIC_BIN set, a real restic runs the restore drill
// against a local repository: back up an install, restore it into a clean home, and find the
// receptionist, its memory and its recordings there.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkResticRepository,
  createResticStorage,
  findProgram,
  RESTIC_RETENTION,
  type ResticRunner,
  type ResticRunResult,
  readServiceAccountKey,
  spawnResticRunner,
  storageRestic,
} from '../../src/adapters/storage/restic.js';
import { runDoctor } from '../../src/core/doctor.js';
import { initInstance } from '../../src/core/init.js';
import { installStorageSecrets } from '../../src/core/install-storage.js';
import { createStorageServices, resticSecretFields } from '../../src/core/storage-services.js';
import type { HomePath } from '../../src/home/resolve.js';
import { MANIFEST_FILE, restoreReceptionist } from '../../src/lifecycle/backup-restore.js';
import { copyInstallToStorage, msUntilHour } from '../../src/lifecycle/storage-copy.js';
import type { ChangeBy } from '../../src/operations/types.js';
import { installStorageChoice, openInstalledRegistry } from '../../src/settings/install.js';
import { openReceptionistStore } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { SECRETS_FILE } from '../support/secrets-file.js';

const temps: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  while (temps.length > 0) {
    const dir = temps.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const PASSWORD = 'drill-password-not-real';
const KEY_ID = 'key-id-not-real';
const KEY = 'application-key-not-real';

const GOOGLE_KEY = JSON.stringify({
  type: 'service_account',
  client_email: 'backups@project.example.com',
  private_key: ['-----BEGIN PRIVATE', 'KEY-----\\nnot-real'].join(' '),
});

describe('readServiceAccountKey', () => {
  it('takes the file Google gave or its content, and nothing else', () => {
    const file = join(tempDir('cardea-key-'), 'key.json');
    writeFileSync(file, JSON.stringify(JSON.parse(GOOGLE_KEY), null, 2));
    expect(readServiceAccountKey(file)).toEqual({ ok: true, key: GOOGLE_KEY });
    expect(readServiceAccountKey(` ${GOOGLE_KEY}\n`)).toEqual({ ok: true, key: GOOGLE_KEY });
    for (const wrong of ['key.json', '/no/such/key.json', '{"type":"authorized_user"}', '{', 'secret-words']) {
      const read = readServiceAccountKey(wrong);
      expect(read.ok).toBe(false);
      if (!read.ok) expect(read.reason).not.toContain('secret-words');
    }
  });
});

interface Call {
  args: readonly string[];
  env: Readonly<Record<string, string>>;
}

/** A restic that answers from `respond`, recording every call. */
function fakeRestic(respond: (args: readonly string[]) => Partial<ResticRunResult> = () => ({})) {
  const calls: Call[] = [];
  const run: ResticRunner = async (args, env) => {
    calls.push({ args, env });
    return { code: 0, stdout: '', stderr: '', ...respond(args) };
  };
  return { calls, run };
}

const SUMMARY = `${JSON.stringify({ message_type: 'status', percent_done: 1 })}\n${JSON.stringify({
  message_type: 'summary',
  snapshot_id: '9b6cebeb45c55fa05e1ccbeebe831d153a3154eedf751632af06d27a4896b7b5',
})}\n`;

describe('checkResticRepository', () => {
  it.each([
    ['s3:https://s3.us-west-004.backblazeb2.com/cardea-backups', 's3'],
    ['s3:https://s3.us-west-004.backblazeb2.com/cardea-backups/front-desk', 's3'],
    ['s3:s3.amazonaws.com/bucket', 's3'],
    ['sftp:u123@storagebox.example.com:cardea', 'sftp'],
    ['sftp://u123@storagebox.example.com:23//home/cardea', 'sftp'],
    ['gs:example-backups:/', 'gs'],
    ['gs:example-backups:/cardea/front-desk', 'gs'],
    ['rclone:gdrive:cardea/backups', 'rclone'],
    ['/var/cardea-drill/repo', 'local'],
  ])('accepts %s as %s', (value, kind) => {
    expect(checkResticRepository(value)).toEqual({ ok: true, kind });
  });

  it.each([
    ['', 'one line'],
    ['s3:https://user:pass@s3.example.com/bucket', 'credentials'],
    ['s3:https://s3.example.com/', 'bucket'],
    ['s3:https://s3.example.com/bucket?x=1', 'query'],
    ['sftp:user:pw@host:path', 'password'],
    ['sftp:host', 'sftp:<user>@<host>:<path>'],
    ['rest:https://example.com/', 'must start with'],
    ['relative/path', 'must start with'],
    ['gs:example-backups', 'gs:<bucket>:/<path>'],
    ['gs:example-backups:cardea', 'gs:<bucket>:/<path>'],
    ['rclone:gdrive', 'rclone:<name>:<path>'],
    // A place described on the spot could carry a password.
    ['rclone::sftp,host=example.com,pass=x:cardea', 'rclone config'],
    ['rclone:gdrive,token=x:cardea', 'rclone config'],
    ['s3:https://s3.example.com/b\nrm', 'one line'],
  ])('refuses %j', (value, reason) => {
    const check = checkResticRepository(value);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason).toContain(reason);
  });
});

describe('createResticStorage', () => {
  it('creates a missing repository, sends one tagged snapshot, keeps 7 daily, 4 weekly and 6 monthly', async () => {
    const dir = tempDir('cardea-restic-');
    let initialised = false;
    const restic = fakeRestic((args) => {
      if (args[0] === 'cat' && !initialised) return { code: 10, stderr: 'Fatal: repository does not exist' };
      if (args[0] === 'init') initialised = true;
      if (args[0] === 'backup') return { stdout: SUMMARY };
      return {};
    });
    const storage = createResticStorage({
      dir,
      instanceId: 'inst-1',
      repository: 's3:https://s3.example.com/bucket',
      credentials: { password: PASSWORD, accessKeyId: KEY_ID, secretAccessKey: KEY },
      run: restic.run,
      env: { PATH: '/usr/bin', HOME: '/var/empty', SOME_OTHER: 'not passed' },
    });
    await storage.put('backups/stamp/front-desk/receptionist.db', new Uint8Array([1, 2, 3]));
    expect(existsSync(join(dir, 'staging', 'backups', 'stamp', 'front-desk', 'receptionist.db'))).toBe(true);

    const { snapshot } = await storage.commit();
    expect(snapshot).toBe('9b6cebeb');
    expect(restic.calls.map((c) => c.args[0])).toEqual(['cat', 'init', 'unlock', 'backup', 'forget']);

    const backup = restic.calls[3]?.args ?? [];
    expect(backup).toEqual(
      expect.arrayContaining(['--host', 'cardea', '--tag', 'cardea', '--tag', 'cardea-install-inst-1']),
    );
    expect(backup.at(-1)).toBe(join(dir, 'staging'));
    const forget = restic.calls[4]?.args ?? [];
    expect(forget.join(' ')).toContain(
      `--tag cardea-install-inst-1 --keep-daily ${RESTIC_RETENTION.daily} --keep-weekly ${RESTIC_RETENTION.weekly} --keep-monthly ${RESTIC_RETENTION.monthly} --prune`,
    );
    expect(RESTIC_RETENTION).toEqual({ daily: 7, weekly: 4, monthly: 6 });

    for (const call of restic.calls) {
      // Secrets reach restic through its environment only, and nothing else of this process does.
      expect(call.args.join(' ')).not.toContain(PASSWORD);
      expect(call.args.join(' ')).not.toContain(KEY);
      expect(call.env).toEqual({
        RESTIC_REPOSITORY: 's3:https://s3.example.com/bucket',
        RESTIC_PASSWORD: PASSWORD,
        RESTIC_CACHE_DIR: join(dir, 'cache'),
        AWS_ACCESS_KEY_ID: KEY_ID,
        AWS_SECRET_ACCESS_KEY: KEY,
        PATH: '/usr/bin',
        HOME: '/var/empty',
      });
    }
    // The snapshot holds the files now; the next cycle stages afresh.
    expect(readdirSync(join(dir, 'staging'))).toEqual([]);
  });

  it('hands Google’s client its key in a private file that lives as long as one command (PANT-4119)', async () => {
    const dir = tempDir('cardea-restic-');
    const seen: { mode: number; key: string }[] = [];
    const run: ResticRunner = async (args, env) => {
      const file = env.GOOGLE_APPLICATION_CREDENTIALS ?? '';
      seen.push({ mode: statSync(file).mode & 0o777, key: readFileSync(file, 'utf8') });
      expect(JSON.stringify([args, env])).not.toContain('PRIVATE');
      if (args[0] === 'forget') throw new Error('stopped');
      return { code: 0, stdout: args[0] === 'backup' ? SUMMARY : '', stderr: '' };
    };
    const storage = createResticStorage({
      dir,
      instanceId: 'inst-1',
      repository: 'gs:example-backups:/cardea',
      credentials: { password: PASSWORD, serviceAccountKey: GOOGLE_KEY },
      run,
    });
    await expect(storage.commit()).rejects.toThrow('stopped');
    expect(seen).toEqual(Array(4).fill({ mode: 0o600, key: GOOGLE_KEY }));
    expect(readdirSync(dir)).not.toContain('gcs-key.json');
  });

  it('lets rclone find its own settings, and passes no key for it', async () => {
    const restic = fakeRestic(() => ({ stdout: '[]' }));
    await createResticStorage({
      dir: tempDir('cardea-restic-'),
      instanceId: 'inst-1',
      repository: 'rclone:gdrive:cardea',
      credentials: { password: PASSWORD },
      run: restic.run,
      env: { PATH: '/usr/bin', RCLONE_CONFIG: '/etc/rclone.conf' },
    }).snapshots();
    expect(restic.calls[0]?.env).toMatchObject({ PATH: '/usr/bin', RCLONE_CONFIG: '/etc/rclone.conf' });
    expect(resticSecretFields('rclone:gdrive:cardea').map((field) => field.name)).toEqual(['PASSWORD']);
  });

  it('opens an existing repository without init', async () => {
    const restic = fakeRestic((args) => (args[0] === 'backup' ? { stdout: SUMMARY } : {}));
    const storage = createResticStorage({
      dir: tempDir('cardea-restic-'),
      instanceId: 'inst-1',
      repository: 'sftp:u1@box.example.com:cardea',
      credentials: { password: PASSWORD },
      run: restic.run,
    });
    await storage.commit();
    expect(restic.calls.map((c) => c.args[0])).toEqual(['cat', 'unlock', 'backup', 'forget']);
    expect(restic.calls[0]?.env.AWS_ACCESS_KEY_ID).toBeUndefined();
  });

  it('refuses a wrong password without creating anything, and never echoes a secret', async () => {
    const restic = fakeRestic(() => ({ code: 12, stderr: `Fatal: wrong password ${PASSWORD} or no key found` }));
    const storage = createResticStorage({
      dir: tempDir('cardea-restic-'),
      instanceId: 'inst-1',
      repository: '/var/cardea-repo',
      credentials: { password: PASSWORD },
      run: restic.run,
    });
    const error = await storage.commit().then(
      () => undefined,
      (e: Error) => e,
    );
    expect(error?.message).toContain('restic open failed: Fatal: wrong password [redacted]');
    expect(error?.message).not.toContain(PASSWORD);
    expect(restic.calls.map((c) => c.args[0])).toEqual(['cat']);
  });

  it('needs the bucket keys for an s3 repository', async () => {
    const storage = createResticStorage({
      dir: tempDir('cardea-restic-'),
      instanceId: 'inst-1',
      repository: 's3:https://s3.example.com/bucket',
      credentials: { password: PASSWORD },
      run: fakeRestic().run,
    });
    await expect(storage.snapshots()).rejects.toThrow('ACCESS_KEY_ID and SECRET_ACCESS_KEY');
  });

  it('lists this install’s snapshots newest first, and none for a repository not made yet', async () => {
    const rows = [
      { id: 'a'.repeat(64), short_id: 'aaaaaaaa', time: '2026-12-16T03:00:00-06:00', tags: ['cardea'] },
      { id: 'b'.repeat(64), short_id: 'bbbbbbbb', time: '2026-12-18T03:00:00Z' },
      { id: 'c'.repeat(64), time: '2026-12-17T03:00:00Z' },
    ];
    const restic = fakeRestic(() => ({ stdout: JSON.stringify(rows) }));
    const storage = createResticStorage({
      dir: tempDir('cardea-restic-'),
      instanceId: 'inst-1',
      repository: '/var/cardea-repo',
      credentials: { password: PASSWORD },
      run: restic.run,
    });
    expect((await storage.snapshots()).map((s) => s.id)).toEqual(['bbbbbbbb', 'cccccccc', 'aaaaaaaa']);
    expect(restic.calls[0]?.args).toEqual([
      'snapshots',
      '--json',
      '--host',
      'cardea',
      '--tag',
      'cardea-install-inst-1',
    ]);

    const empty = createResticStorage({
      dir: tempDir('cardea-restic-'),
      instanceId: 'inst-1',
      repository: '/var/cardea-repo',
      credentials: { password: PASSWORD },
      run: fakeRestic(() => ({ code: 10, stderr: 'Fatal: repository does not exist' })).run,
    });
    expect(await empty.snapshots()).toEqual([]);
  });
});

describe('the nightly copy', () => {
  it('waits until the next 03:00', () => {
    expect(msUntilHour(new Date(2026, 11, 18, 1, 30), 3)).toBe(90 * 60_000);
    expect(msUntilHour(new Date(2026, 11, 18, 3, 0), 3)).toBe(24 * 3_600_000);
    expect(msUntilHour(new Date(2026, 11, 18, 22, 0), 3)).toBe(5 * 3_600_000);
  });

  it('commits one snapshot per copy cycle, without secrets.env', async () => {
    const home = tempDir('cardea-restic-home-') as HomePath;
    const init = await initInstance(home, {
      slug: 'front-desk' as Slug,
      brand: 'Example Studio',
      blurb: 'Front desk',
      type: 'incoming-calls',
    });
    expect(init.ok).toBe(true);
    writeFileSync(join(home, SECRETS_FILE), 'CARDEA_SECRET__TEST=do-not-copy\n', { mode: 0o600 });
    const dir = tempDir('cardea-restic-');
    let staged: string[] = [];
    const restic = fakeRestic((args) => {
      if (args[0] === 'backup') {
        staged = listFiles(join(dir, 'staging'));
        return { stdout: SUMMARY };
      }
      return {};
    });
    const sys = await openSystemStore(home);
    await sys.close();
    const storage = createResticStorage({
      dir,
      instanceId: sys.instanceId,
      repository: '/var/cardea-repo',
      credentials: { password: PASSWORD },
      run: restic.run,
    });
    const result = await copyInstallToStorage(home, storage);
    expect(result.snapshot).toBe('9b6cebeb');
    expect(staged.some((f) => f.endsWith(`front-desk/${MANIFEST_FILE}`))).toBe(true);
    expect(staged.some((f) => f.includes(SECRETS_FILE))).toBe(false);
    expect(restic.calls.filter((c) => c.args[0] === 'backup')).toHaveLength(1);
  });
});

describe('storage.connect', () => {
  const prompt: ChangeBy = { actor: 'operator', via: 'cli', confirmedVia: 'prompt' };
  const typed = (values: Record<string, string>) => new Map(Object.entries(values).map(([k, v]) => [k, Secret.of(v)]));

  async function freshHome(): Promise<HomePath> {
    const home = tempDir('cardea-restic-home-') as HomePath;
    const init = await initInstance(home, {
      slug: 'front-desk' as Slug,
      brand: 'Example Studio',
      blurb: 'Front desk',
      type: 'incoming-calls',
    });
    expect(init.ok).toBe(true);
    return home;
  }

  it('asks for the bucket keys only for an s3 repository', () => {
    expect(resticSecretFields('s3:https://s3.example.com/bucket').map((f) => f.name)).toEqual([
      'PASSWORD',
      'ACCESS_KEY_ID',
      'SECRET_ACCESS_KEY',
    ]);
    expect(resticSecretFields('sftp:u1@box.example.com:cardea').map((f) => f.name)).toEqual(['PASSWORD']);
  });

  it('needs a person at the terminal (D41): nothing changes over the API or MCP', async () => {
    const home = await freshHome();
    const restic = fakeRestic();
    const services = createStorageServices({ env: { HOME: home }, runner: restic.run });
    for (const by of [
      { actor: 'operator', via: 'api' },
      { actor: 'operator', via: 'mcp', confirmedVia: 'prompt' },
      { actor: 'operator', via: 'cli' },
    ] as ChangeBy[]) {
      const result = await services.connect(home, { repository: '/var/cardea-repo', secrets: typed({ PASSWORD }) }, by);
      expect(result.ok).toBe(false);
    }
    expect(restic.calls).toEqual([]);
    expect(await storageAdapterOf(home)).toBe('storage.local');
  });

  it('refuses when a secret was not typed, or restic cannot open the repository', async () => {
    const home = await freshHome();
    const missing = await createStorageServices({ env: {}, runner: fakeRestic().run }).connect(
      home,
      { repository: 's3:https://s3.example.com/bucket', secrets: typed({ PASSWORD }) },
      prompt,
    );
    expect(missing).toMatchObject({ ok: false, reason: expect.stringContaining('ACCESS_KEY_ID, SECRET_ACCESS_KEY') });

    const wrong = await createStorageServices({
      env: {},
      runner: fakeRestic(() => ({ code: 12, stderr: 'Fatal: wrong password or no key found' })).run,
    }).connect(home, { repository: '/var/cardea-repo', secrets: typed({ PASSWORD }) }, prompt);
    expect(wrong).toMatchObject({ ok: false, reason: expect.stringContaining('wrong password') });
    expect(await storageAdapterOf(home)).toBe('storage.local');
    expect(readFileSync(join(home, SECRETS_FILE), { flag: 'a+' }).toString()).not.toContain(PASSWORD);
  });

  it('takes the key file of a Google service account, stores its content and drops the keys of the place before', async () => {
    const home = await freshHome();
    const restic = fakeRestic(() => ({ stdout: '[]' }));
    const services = createStorageServices({ env: {}, runner: restic.run });
    const connect = (repository: string, secrets: Record<string, string>) =>
      services.connect(home, { repository, secrets: typed({ PASSWORD, ...secrets }) }, prompt);
    expect(services.secretFields('gs:example-backups:/cardea').map((field) => field.name)).toEqual([
      'PASSWORD',
      'SERVICE_ACCOUNT_KEY',
    ]);
    await connect('s3:https://s3.example.com/bucket', { ACCESS_KEY_ID: KEY_ID, SECRET_ACCESS_KEY: KEY });

    const wrong = await connect('gs:example-backups:/cardea', { SERVICE_ACCOUNT_KEY: '/no/such/key.json' });
    expect(wrong).toMatchObject({ ok: false, reason: expect.stringContaining('could not be read') });
    expect(restic.calls).toHaveLength(1);

    const file = join(tempDir('cardea-key-'), 'key.json');
    writeFileSync(file, GOOGLE_KEY);
    const right = await connect('gs:example-backups:/cardea', { SERVICE_ACCOUNT_KEY: file });
    expect(right).toMatchObject({ ok: true, lines: expect.arrayContaining([expect.stringContaining('Google Cloud')]) });
    const secrets = readFileSync(join(home, SECRETS_FILE), 'utf8');
    expect(secrets).toContain('backups@project.example.com');
    expect(secrets).not.toContain(KEY);
    // Read back as the nightly backup reads it: the whole key on one line.
    const stored = await installStorageSecrets(home, {}, storageRestic).get('SERVICE_ACCOUNT_KEY');
    expect(stored?.reveal()).toBe(GOOGLE_KEY);
  });

  it('names rclone when the place needs it and it is not here', async () => {
    const home = await freshHome();
    const bin = join(home, 'restic');
    writeFileSync(bin, '#!/bin/sh\n', { mode: 0o755 });
    const services = createStorageServices({ env: { PATH: '/nonexistent', CARDEA_RESTIC_BIN: bin } });
    const result = await services.connect(
      home,
      { repository: 'rclone:gdrive:cardea', secrets: typed({ PASSWORD }) },
      prompt,
    );
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining('rclone is not installed') });
  });

  it('stores the repository, its secrets and the adapter choice once restic reaches it', async () => {
    const home = await freshHome();
    const restic = fakeRestic(() => ({ code: 10, stderr: 'Fatal: repository does not exist' }));
    const result = await createStorageServices({ env: {}, runner: restic.run }).connect(
      home,
      {
        repository: ' s3:https://s3.example.com/bucket ',
        secrets: typed({ PASSWORD, ACCESS_KEY_ID: KEY_ID, SECRET_ACCESS_KEY: KEY }),
      },
      prompt,
    );
    expect(result).toMatchObject({ ok: true, adapter: 'storage.restic' });
    expect(restic.calls.map((c) => c.args[0])).toEqual(['snapshots']);
    const registry = await openInstalledRegistry(home);
    try {
      const choice = installStorageChoice(await registry.installSettings());
      expect(choice).toMatchObject({ adapter: 'storage.restic', repository: 's3:https://s3.example.com/bucket' });
    } finally {
      await registry.close();
    }
    const secrets = readFileSync(join(home, SECRETS_FILE), 'utf8');
    expect(secrets).toContain('PASSWORD');
    expect(secrets).toContain('SECRET_ACCESS_KEY');
    expect(statSync(join(home, SECRETS_FILE)).mode & 0o077).toBe(0);

    // cardea doctor names what a nightly backup still needs, and never the password.
    const storageFindings = async (env: Record<string, string>) =>
      (await runDoctor({ home, env })).filter((f) => f.message.startsWith('Storage'));
    expect(await storageFindings({ PATH: '/nonexistent' })).toMatchObject([
      { level: 'fail', message: expect.stringMatching(/restic is not installed/) },
    ]);
    const bin = join(home, 'restic');
    writeFileSync(bin, '#!/bin/sh\n', { mode: 0o755 });
    const found = await storageFindings({ PATH: '/nonexistent', CARDEA_RESTIC_BIN: bin });
    expect(found).toMatchObject([
      { level: 'ok', message: expect.stringMatching(/storage\.restic\) to a s3 repository/) },
    ]);
    expect(JSON.stringify(found)).not.toContain(PASSWORD);
  });
});

async function storageAdapterOf(home: HomePath): Promise<string> {
  const registry = await openInstalledRegistry(home);
  try {
    return installStorageChoice(await registry.installSettings()).adapter;
  } finally {
    await registry.close();
  }
}

function listFiles(root: string, dir = root, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) listFiles(root, full, out);
    else out.push(full.slice(root.length + 1));
  }
  return out;
}

// The restore drill against a real restic and a local repository. Set CARDEA_RESTIC_BIN to run it.
const RESTIC_BIN = process.env.CARDEA_RESTIC_BIN;

describe.skipIf(RESTIC_BIN === undefined || RESTIC_BIN === '')('restore drill with a real restic', () => {
  const places = ['local', ...(findProgram('rclone', process.env.PATH) === undefined ? [] : ['rclone'])];
  it.each(places)(
    'backs up an install (%s), lists it, and restores receptionist, memory and recordings into a clean home',
    async (place) => {
      const bin = RESTIC_BIN as string;
      const home = tempDir('cardea-drill-home-') as HomePath;
      const init = await initInstance(home, {
        slug: 'front-desk' as Slug,
        brand: 'Example Studio',
        blurb: 'Front desk',
        type: 'incoming-calls',
      });
      expect(init.ok).toBe(true);
      const recordings = join(home, 'receptionists', 'front-desk', 'recordings');
      mkdirSync(recordings, { recursive: true, mode: 0o700 });
      writeFileSync(join(recordings, 'call-001.wav'), new Uint8Array([82, 73, 70, 70, 9, 9]), { mode: 0o600 });
      // One remembered conversation in the install memory.
      const source = await openSystemStore(home);
      const desk = await openReceptionistStore(home, 'front-desk' as Slug, source);
      const deskId = desk.receptionistId;
      try {
        await desk.installMemory?.run(
          "insert into conversation_vectors values ('one',0,'caller',?,'2026-12-15','fake','sample',x'1234')",
          [deskId],
        );
      } finally {
        await desk.close();
        await source.close();
      }

      const folder = join(tempDir('cardea-drill-repo-'), 'repo');
      // The rclone place is a folder too: Google Drive differs only in what rclone does with it.
      const rcloneConfig = join(tempDir('cardea-drill-rclone-'), 'rclone.conf');
      writeFileSync(rcloneConfig, '[place]\ntype = local\n');
      vi.stubEnv('RCLONE_CONFIG', rcloneConfig);
      const repository = place === 'rclone' ? `rclone:place:${folder}` : folder;
      const env = {
        RCLONE_CONFIG: rcloneConfig,
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        CARDEA_RESTIC_BIN: bin,
      };
      const services = createStorageServices({ env, runner: spawnResticRunner(bin) });
      const connected = await services.connect(
        home,
        { repository, secrets: typed({ PASSWORD }) },
        {
          actor: 'operator',
          via: 'cli',
          confirmedVia: 'prompt',
        },
      );
      expect(connected.ok).toBe(true);

      const first = await services.backupNow(home);
      expect(first.snapshot).toMatch(/^[0-9a-f]{8}$/);
      const listed = await services.backups(home);
      expect(listed.adapter).toBe('storage.restic');
      expect(listed.backups.map((b) => b.id)).toEqual([first.snapshot]);

      // The clean machine: restic restore, then cardea's own restore from the copy cycle.
      const target = tempDir('cardea-drill-restore-');
      execFileSync(bin, ['restore', 'latest', '--no-cache', '--host', 'cardea', '--target', target], {
        env: {
          RCLONE_CONFIG: rcloneConfig,
          RESTIC_REPOSITORY: repository,
          RESTIC_PASSWORD: PASSWORD,
          PATH: process.env.PATH ?? '',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const manifest = listFiles(target).find((f) => f.endsWith(`/front-desk/${MANIFEST_FILE}`));
      expect(manifest).toBeDefined();
      expect(listFiles(target).some((f) => f.includes(SECRETS_FILE))).toBe(false);
      const from = join(target, (manifest as string).slice(0, -MANIFEST_FILE.length - 1));

      const clean = tempDir('cardea-drill-clean-') as HomePath;
      const restored = await restoreReceptionist(clean, { from, via: 'cli', actor: 'operator' });
      expect(restored).toMatchObject({ ok: true, slug: 'front-desk' });
      const sys = await openSystemStore(clean);
      const back = await openReceptionistStore(clean, 'front-desk' as Slug, sys);
      try {
        expect((await sys.listReceptionists()).map((r) => r.slug)).toEqual(['front-desk']);
        expect(back.receptionistId).toBe(deskId);
        expect(await back.installMemory?.get('select hex(vector) as bytes from conversation_vectors')).toEqual({
          bytes: '1234',
        });
      } finally {
        await back.close();
        await sys.close();
      }
      expect(readFileSync(join(clean, 'receptionists', 'front-desk', 'recordings', 'call-001.wav'))).toEqual(
        Buffer.from([82, 73, 70, 70, 9, 9]),
      );

      function typed(values: Record<string, string>) {
        return new Map(Object.entries(values).map(([k, v]) => [k, Secret.of(v)]));
      }
    },
    120_000,
  );
});
