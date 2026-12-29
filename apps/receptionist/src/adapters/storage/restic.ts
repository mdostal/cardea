// `storage.restic`: encrypted off-site backups with restic (PANT-2887). Each copy cycle stages its
// files on this machine, then `commit()` sends them to the restic repository as one snapshot and
// applies the retention below. The repository is an S3-compatible bucket (Backblaze B2 first), a Google
// Cloud Storage bucket, an SFTP server (a Storage Box) or a place rclone knows, such as Google Drive
// (PANT-4119); an absolute local path is accepted for restore drills.
//
// restic encrypts every snapshot with the repository password before it leaves this machine. The
// password and the bucket keys are install-level secrets; they reach restic through its environment,
// never its arguments, and the child gets a minimal environment, nothing else of this process. Google's
// client reads its key from a file only: a private one, there for as long as one restic command runs.
// rclone keeps the sign-in of its places itself (`rclone config`).
import { spawn } from 'node:child_process';
import {
  accessSync,
  constants as fsConstants,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import { STORAGE_CAPABILITY, type StorageAdapter, type StorageSnapshot } from '../../contracts/storage.js';
import { createFsStorageAdapter } from './fs-store.js';

export const STORAGE_RESTIC_ID = 'storage.restic' as const;

/** Snapshots kept per install: 7 daily, 4 weekly and 6 monthly. */
export const RESTIC_RETENTION = Object.freeze({ daily: 7, weekly: 4, monthly: 6 });

/** The restic binary, when it is not on PATH. */
export const RESTIC_BIN_ENV = 'CARDEA_RESTIC_BIN';

export const RESTIC_SECRETS = Object.freeze({
  password: 'PASSWORD',
  accessKeyId: 'ACCESS_KEY_ID',
  secretAccessKey: 'SECRET_ACCESS_KEY',
  serviceAccountKey: 'SERVICE_ACCOUNT_KEY',
});

/** restic's exit code for a repository that does not exist (restic 0.17 and newer). */
const NO_REPOSITORY_EXIT = 10;
const HOST = 'cardea';

export type ResticRepositoryKind = 's3' | 'gs' | 'sftp' | 'rclone' | 'local';

/**
 * The kind of a restic repository location, or a reason it is refused. A location never carries a
 * password or key: those are secrets, typed at the terminal.
 */
export function checkResticRepository(
  value: string,
): { ok: true; kind: ResticRepositoryKind } | { ok: false; reason: string } {
  if (value.length === 0 || value.length > 1024 || /[\0\r\n]/.test(value)) {
    return { ok: false, reason: 'repository must be one line of at most 1024 characters.' };
  }
  if (value.startsWith('s3:')) {
    const rest = value.slice(3);
    let host: string;
    if (/^https?:\/\//.test(rest)) {
      let url: URL;
      try {
        url = new URL(rest);
      } catch {
        return { ok: false, reason: 'repository s3:<url> must be a valid URL.' };
      }
      if (url.username !== '' || url.password !== '') {
        return { ok: false, reason: 'repository must not carry credentials; enter the keys as secrets.' };
      }
      if (url.search !== '' || url.hash !== '')
        return { ok: false, reason: 'repository must have no query or fragment.' };
      if (url.pathname.length <= 1) return { ok: false, reason: 'repository s3:<url> must name a bucket.' };
      host = url.host;
    } else {
      host = rest.split('/')[0] ?? '';
      if (rest.split('/').filter(Boolean).length < 2) {
        return { ok: false, reason: 'repository must look like s3:https://<endpoint>/<bucket>[/<path>].' };
      }
    }
    if (host === '' || host.includes('@'))
      return { ok: false, reason: 'repository must name an endpoint without credentials.' };
    return { ok: true, kind: 's3' };
  }
  if (value.startsWith('gs:')) {
    return /^gs:[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]:\/\S*$/.test(value)
      ? { ok: true, kind: 'gs' }
      : { ok: false, reason: 'repository must look like gs:<bucket>:/<path>, such as gs:example-backups:/cardea.' };
  }
  if (value.startsWith('rclone:')) {
    // Only a place `rclone config` knows by name: rclone's own form for one described on the spot could carry a password.
    return /^rclone:[A-Za-z0-9_][A-Za-z0-9_.+@ -]*:[^:]*$/.test(value)
      ? { ok: true, kind: 'rclone' }
      : { ok: false, reason: 'repository must look like rclone:<name>:<path>, with a name from rclone config.' };
  }
  if (value.startsWith('sftp:')) {
    const rest = value.slice(5);
    // sftp:user@host:/path or sftp://user@host[:port]//path. A user is allowed; a password is not.
    const authority = rest.startsWith('//') ? (rest.slice(2).split('/')[0] ?? '') : (rest.split(':')[0] ?? '');
    const at = rest.indexOf('@');
    const user = at < 0 ? '' : rest.slice(rest.startsWith('//') ? 2 : 0, at);
    if (!user.includes('/') && user.includes(':'))
      return { ok: false, reason: 'repository must not carry a password; use an SSH key.' };
    if (authority === '' || authority.endsWith('@')) return { ok: false, reason: 'repository sftp: must name a host.' };
    if (!rest.startsWith('//') && !rest.includes(':')) {
      return { ok: false, reason: 'repository must look like sftp:<user>@<host>:<path>.' };
    }
    return { ok: true, kind: 'sftp' };
  }
  if (isAbsolute(value)) return { ok: true, kind: 'local' };
  return {
    ok: false,
    reason: 'repository must start with s3:, gs:, sftp: or rclone: (or be an absolute local path for a drill).',
  };
}

/** One line of at most this many bytes holds any service account key Google makes. */
const KEY_FILE_MAX = 16_384;

/**
 * The key of a Google service account from what a person typed: the path of the file Google gave them, or its
 * content. Answers it on one line, or why it is not one; the reason never repeats what was typed.
 */
export function readServiceAccountKey(typed: string): { ok: true; key: string } | { ok: false; reason: string } {
  const text = typed.trim();
  let content = text;
  if (!text.startsWith('{')) {
    const path = text.startsWith('~/') ? join(homedir(), text.slice(2)) : text;
    try {
      if (!isAbsolute(path) || statSync(path).size > KEY_FILE_MAX) throw new Error();
      content = readFileSync(path, 'utf8');
    } catch {
      return { ok: false, reason: 'The key file could not be read. Give its full path, such as /home/me/key.json.' };
    }
  }
  try {
    const key = serviceAccountKey.parse(JSON.parse(content));
    return { ok: true, key: JSON.stringify(key) };
  } catch {
    return { ok: false, reason: 'That is not the JSON key of a Google service account.' };
  }
}

const serviceAccountKey = z.looseObject({
  type: z.literal('service_account'),
  client_email: z.string().min(1),
  private_key: z.string().includes('PRIVATE KEY'),
});

export const storageResticSettingsSchema = z
  .object({
    repository: z.string().superRefine((value, ctx) => {
      const check = checkResticRepository(value);
      if (!check.ok) ctx.addIssue({ code: 'custom', message: check.reason });
    }),
  })
  .strict();

export type StorageResticSettings = z.infer<typeof storageResticSettingsSchema>;

/** One restic run: its exit code and output. */
export interface ResticRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs restic with `args` and exactly `env` as its environment. Injected in tests. */
export type ResticRunner = (args: readonly string[], env: Readonly<Record<string, string>>) => Promise<ResticRunResult>;

type Env = Readonly<Record<string, string | undefined>>;

/** The restic binary: `CARDEA_RESTIC_BIN` when it is an absolute path, else `restic` on PATH, else undefined. */
export function findResticBinary(env: Env): string | undefined {
  const pinned = env[RESTIC_BIN_ENV];
  if (pinned !== undefined && pinned !== '') return isAbsolute(pinned) && executable(pinned) ? pinned : undefined;
  return findProgram('restic', env.PATH);
}

const executable = (path: string): boolean => {
  try {
    accessSync(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** `name` on `path`, absolute folders only. */
export function findProgram(name: string, path: string | undefined): string | undefined {
  return (path ?? '')
    .split(delimiter)
    .filter(isAbsolute)
    .map((dir) => join(dir, name))
    .find(executable);
}

export const RCLONE_MISSING = 'The backups go through rclone, but rclone is not installed on this machine.';
export const RCLONE_FIX = 'Install rclone (https://rclone.org) and connect the place once with rclone config.';

/** The runner that spawns the real binary. Output is collected; nothing is written to this process's streams. */
export function spawnResticRunner(binary: string): ResticRunner {
  return (args, env) =>
    new Promise((resolve, reject) => {
      const child = spawn(binary, [...args], { env: { ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
      child.once('error', reject);
      child.once('close', (code) =>
        resolve({
          code: code ?? 1,
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(err).toString('utf8'),
        }),
      );
    });
}

export interface ResticCredentials {
  password: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  /** The JSON key of a Google service account, for a gs: repository. */
  serviceAccountKey?: string;
}

/** A restic storage adapter: an fs store for staging plus `commit` and `snapshots`. */
export interface ResticStorage extends StorageAdapter {
  commit(): Promise<{ snapshot: string }>;
  snapshots(): Promise<StorageSnapshot[]>;
}

/** restic's last stderr line, with anything that looks like a secret value removed. */
function failure(what: string, result: ResticRunResult, credentials: ResticCredentials): Error {
  let line = result.stderr.trim().split('\n').filter(Boolean).at(-1) ?? `exit code ${result.code}`;
  for (const value of [credentials.password, credentials.accessKeyId, credentials.secretAccessKey]) {
    if (value !== undefined && value.length > 0) line = line.split(value).join('[redacted]');
  }
  return new Error(`restic ${what} failed: ${line.slice(0, 300)}`);
}

function missingRepository(result: ResticRunResult): boolean {
  return (
    result.code === NO_REPOSITORY_EXIT ||
    /repository does not exist|Is there a repository at the following location/i.test(result.stderr)
  );
}

const snapshotRows = z.array(
  z.object({ id: z.string(), short_id: z.string().optional(), time: z.string(), tags: z.array(z.string()).nullish() }),
);

/**
 * Builds the adapter: files are staged under `<dir>/staging`, restic keeps its cache under
 * `<dir>/cache`, and every snapshot carries the install's tag, so one repository can serve
 * several installs without one's retention touching another's snapshots.
 */
export function createResticStorage(opts: {
  dir: string;
  instanceId: string;
  repository: string;
  credentials: ResticCredentials;
  run: ResticRunner;
  /** PATH, HOME and SSH_AUTH_SOCK for the child, taken from the host. */
  env?: Env;
}): ResticStorage {
  const check = checkResticRepository(opts.repository);
  if (!check.ok) throw new Error(`storage.restic: ${check.reason}`);
  const staging = join(opts.dir, 'staging');
  const cache = join(opts.dir, 'cache');
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  const store = createFsStorageAdapter(staging);
  const tag = `cardea-install-${opts.instanceId}`;
  const { credentials } = opts;

  const keyFile = join(opts.dir, 'gcs-key.json');

  const childEnv = (): Record<string, string> => {
    const env: Record<string, string> = {
      RESTIC_REPOSITORY: opts.repository,
      RESTIC_PASSWORD: credentials.password,
      RESTIC_CACHE_DIR: cache,
    };
    for (const name of ['PATH', 'HOME', 'SSH_AUTH_SOCK', 'TMPDIR'] as const) {
      const value = opts.env?.[name];
      if (value !== undefined && value !== '') env[name] = value;
    }
    if (check.kind === 's3') {
      if (credentials.accessKeyId === undefined || credentials.secretAccessKey === undefined) {
        throw new Error('storage.restic: an s3 repository needs ACCESS_KEY_ID and SECRET_ACCESS_KEY.');
      }
      env.AWS_ACCESS_KEY_ID = credentials.accessKeyId;
      env.AWS_SECRET_ACCESS_KEY = credentials.secretAccessKey;
    }
    if (check.kind === 'gs') env.GOOGLE_APPLICATION_CREDENTIALS = keyFile;
    const rcloneConfig = opts.env?.RCLONE_CONFIG;
    if (check.kind === 'rclone' && rcloneConfig) env.RCLONE_CONFIG = rcloneConfig;
    return env;
  };

  const run = async (args: readonly string[]): Promise<ResticRunResult> => {
    if (check.kind !== 'gs') return opts.run(args, childEnv());
    if (credentials.serviceAccountKey === undefined) {
      throw new Error('storage.restic: a gs: repository needs SERVICE_ACCOUNT_KEY.');
    }
    // One left by a run that was killed is replaced, never written into.
    rmSync(keyFile, { force: true });
    writeFileSync(keyFile, credentials.serviceAccountKey, { mode: 0o600, flag: 'wx' });
    try {
      return await opts.run(args, childEnv());
    } finally {
      rmSync(keyFile, { force: true });
    }
  };

  const restic = async (what: string, args: readonly string[]): Promise<ResticRunResult> => {
    const result = await run(args);
    if (result.code !== 0) throw failure(what, result, credentials);
    return result;
  };

  const ensureRepository = async (): Promise<void> => {
    const probe = await run(['cat', 'config', '--quiet']);
    if (probe.code === 0) return;
    if (!missingRepository(probe)) throw failure('open', probe, credentials);
    await restic('init', ['init', '--quiet']);
  };

  return {
    ...store,
    instanceId: opts.instanceId,
    async commit() {
      await ensureRepository();
      // Only locks left by a restic that no longer runs are removed.
      await restic('unlock', ['unlock', '--quiet']);
      const backup = await restic('backup', [
        'backup',
        '--json',
        '--quiet',
        '--host',
        HOST,
        '--tag',
        'cardea',
        '--tag',
        tag,
        staging,
      ]);
      let snapshot = '';
      for (const line of backup.stdout.split('\n')) {
        try {
          const row = JSON.parse(line) as { message_type?: string; snapshot_id?: string };
          if (row.message_type === 'summary' && typeof row.snapshot_id === 'string') {
            snapshot = row.snapshot_id.slice(0, 8);
          }
        } catch {
          // Not a JSON line.
        }
      }
      await restic('forget', [
        'forget',
        '--quiet',
        '--host',
        HOST,
        '--tag',
        tag,
        '--keep-daily',
        String(RESTIC_RETENTION.daily),
        '--keep-weekly',
        String(RESTIC_RETENTION.weekly),
        '--keep-monthly',
        String(RESTIC_RETENTION.monthly),
        '--prune',
      ]);
      // The snapshot holds the files now; the next cycle stages afresh.
      rmSync(staging, { recursive: true, force: true });
      mkdirSync(staging, { recursive: true, mode: 0o700 });
      return { snapshot };
    },
    async snapshots() {
      const probe = await run(['snapshots', '--json', '--host', HOST, '--tag', tag]);
      if (probe.code !== 0) {
        if (missingRepository(probe)) return [];
        throw failure('snapshots', probe, credentials);
      }
      const rows = snapshotRows.parse(JSON.parse(probe.stdout || '[]'));
      return rows
        .map((row) => ({ id: row.short_id ?? row.id.slice(0, 8), time: row.time }))
        .sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
    },
  };
}

export const storageRestic: AdapterDescriptor<typeof STORAGE_CAPABILITY> = {
  descriptorVersion: 1,
  id: STORAGE_RESTIC_ID,
  capability: STORAGE_CAPABILITY,
  title: 'Encrypted off-site backups (restic)',
  summary:
    'Sends an encrypted nightly backup with restic to a Google Cloud Storage or S3-compatible bucket (such as Backblaze B2), an SFTP server, or Google Drive through rclone. Keeps 7 daily, 4 weekly and 6 monthly snapshots.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: storageResticSettingsSchema,
  secrets: [
    {
      name: RESTIC_SECRETS.password,
      purpose: 'The restic repository password. Backups are encrypted with it; without it they cannot be restored.',
      required: true,
    },
    {
      name: RESTIC_SECRETS.accessKeyId,
      purpose: 'The bucket key id, for an s3: repository (a Backblaze B2 application key id).',
      required: false,
    },
    {
      name: RESTIC_SECRETS.secretAccessKey,
      purpose: 'The bucket secret key, for an s3: repository (a Backblaze B2 application key).',
      required: false,
    },
    {
      name: RESTIC_SECRETS.serviceAccountKey,
      purpose: 'The JSON key of a Google service account that may write to the bucket, for a gs: repository.',
      required: false,
    },
  ],
  wizardSteps: [
    {
      id: 'restic-storage',
      title: 'Encrypted off-site backups',
      help: 'Give the restic repository: gs:<bucket>:/<path> for Google Cloud Storage, s3:https://<endpoint>/<bucket>/<path> for another bucket, rclone:<name>:<path> for Google Drive (set up with rclone config first), or sftp:<user>@<host>:<path> for a server. The password and keys are typed at the terminal next.',
      fields: [{ name: 'repository', label: 'Repository', kind: 'text', required: true }],
      check(answers) {
        const value = answers.repository;
        if (typeof value !== 'string') return 'repository is required.';
        const check = checkResticRepository(value.trim());
        return check.ok ? undefined : check.reason;
      },
    },
  ],
  async doctor(ctx) {
    const findings: Awaited<ReturnType<AdapterDescriptor<string>['doctor']>> = [];
    if (findResticBinary({ PATH: ctx.env('PATH'), [RESTIC_BIN_ENV]: ctx.env(RESTIC_BIN_ENV) }) === undefined) {
      findings.push({
        level: 'fail',
        message: 'storage.restic: the restic binary is not on PATH.',
        fix: `Install restic (https://restic.net), or set ${RESTIC_BIN_ENV} to its absolute path.`,
      });
    }
    if (!(await ctx.hasSecret(RESTIC_SECRETS.password))) {
      findings.push({
        level: 'fail',
        message: 'storage.restic: the repository password is not set.',
        fix: 'Run cardea storage connect <repository> and type the password at the terminal.',
      });
    }
    if (findings.length === 0) {
      findings.push({ level: 'ok', message: 'storage.restic: restic found and the repository password is set.' });
    }
    return findings;
  },
  async create(scope, rawSettings): Promise<ResticStorage> {
    const { repository } = storageResticSettingsSchema.parse(rawSettings);
    const password = await scope.secrets.get(RESTIC_SECRETS.password);
    if (password === undefined) throw new Error('storage.restic: the repository password is not set.');
    const accessKeyId = await scope.secrets.get(RESTIC_SECRETS.accessKeyId);
    const secretAccessKey = await scope.secrets.get(RESTIC_SECRETS.secretAccessKey);
    const serviceAccountKey = await scope.secrets.get(RESTIC_SECRETS.serviceAccountKey);
    const env: Env = process.env;
    const binary = findResticBinary(env);
    if (binary === undefined) {
      throw new Error(`storage.restic: restic is not installed; put it on PATH or set ${RESTIC_BIN_ENV}.`);
    }
    return createResticStorage({
      dir: scope.dir,
      instanceId: scope.id,
      repository,
      credentials: {
        password: password.reveal(),
        ...(accessKeyId === undefined ? {} : { accessKeyId: accessKeyId.reveal() }),
        ...(secretAccessKey === undefined ? {} : { secretAccessKey: secretAccessKey.reveal() }),
        ...(serviceAccountKey === undefined ? {} : { serviceAccountKey: serviceAccountKey.reveal() }),
      },
      run: spawnResticRunner(binary),
      env,
    });
  },
};
