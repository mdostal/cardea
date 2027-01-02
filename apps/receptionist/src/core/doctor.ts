import { checkOwner } from '../adapters/storage/fs-store.js';
// Adapter findings for `cardea doctor` and `cardea adapters check` (R0.14, B4.3, B4.8, B4.16).
//
// One adapter's `doctor` is run for one receptionist with a read-only context. The run never throws:
// a check that throws becomes a `warn` finding naming the adapter. Every finding passes `redact()`
// and is then scrubbed of the values of the adapter's own secrets before it is returned, so neither
// a finding nor a thrown message can show one. Each secret read from the install default is listed
// as a `note`, and each required secret that has no value is a `fail` ("required secret missing")
// with the fix. Nothing here uses the network: adapter checks are offline.

import { spawnSync } from 'node:child_process';
import { accessSync, existsSync, constants as fsConstants, lstatSync, readFileSync, type Stats } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type AdapterDescriptor,
  createDoctorContext,
  type DoctorFinding,
  type SecretBackend,
} from '@cardea/conversation';
import { readPortunusConfig } from '../adapters/secrets-portunus.js';
import { checkStorageFolderPath } from '../adapters/storage/folder.js';
import {
  checkResticRepository,
  findProgram,
  findResticBinary,
  RCLONE_FIX,
  RCLONE_MISSING,
  RESTIC_BIN_ENV,
  RESTIC_SECRETS,
  STORAGE_RESTIC_ID,
  storageRestic,
} from '../adapters/storage/restic.js';
import { DEFAULT_SIGNAL_PORT } from '../adapters/voice-runtime/livekit/local.js';
import { checkNodeVersion, MIN_NODE_VERSION } from '../cli/node-version.js';
import { doorDoctorFindings } from '../door/doctor.js';
import { type AccessHost, checkAccess, defaultAccessHost, icaclsFix } from '../home/access.js';
import { assertHomeSafe } from '../home/guards.js';
import type { HomePath } from '../home/resolve.js';
import { runningService } from '../home/run-file.js';
import { redact } from '../log/redact.js';
import { carrierKey, keyMayWait } from '../phone/carrier-keys.js';
import {
  DEFAULT_STORAGE_ADAPTER,
  installMaxConcurrentMeetings,
  installMeetingSeatMb,
  installStorageChoice,
} from '../settings/install.js';
import { RECEPTIONIST_DB } from '../store/receptionist-store.js';
import { containedReceptionistDir, parseSlug, type ReceptionistDir, receptionistsEntries } from '../store/slug.js';
import { openSqlite, openStore } from '../store/sqlite.js';
import { INSTANCE_DB, openSystemStore } from '../store/system-store.js';
import { inspectOrphan, isInitialised, notInitialised } from './init.js';
import { installStorageSecrets } from './install-storage.js';
import { defaultPublicPort, type ListenConfig, ListenConfigError, resolveListenConfig } from './listen-config.js';
import { adapterSecrets } from './model-key.js';
import { hostMemory, type MemoryProbe, SEAT_BUDGET, seatRoom } from './seat-memory.js';
import {
  receptionistVoicePorts,
  resolveVoicePorts,
  VOICE_PORTS_PER_RECEPTIONIST,
  type VoicePorts,
  voicePortList,
} from './voice-ports.js';

const REDACTED = '[redacted]';
const LEVELS: readonly DoctorFinding['level'][] = ['ok', 'note', 'warn', 'fail'];
/** Shorter values are not searched for: replacing them would garble ordinary words. */
const SCRUB_MIN_LENGTH = 4;

/** One finding of one adapter in one receptionist. */
export interface AdapterFinding {
  receptionist: string;
  adapter: string;
  level: DoctorFinding['level'];
  message: string;
  fix?: string;
}

/** What one adapter check needs: the receptionist, the adapter and where its secrets live. */
export interface AdapterDoctorTarget {
  /** The receptionist's slug. */
  receptionist: string;
  displayName: string;
  adapter: AdapterDescriptor<string>;
  /** The adapter's own directory under the receptionist. */
  dir: string;
  backend: SecretBackend;
  env(name: string): string | undefined;
}

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** The exact command that gives a missing key at a terminal, where the wizard can ask for it. */
function missingFix(adapter: AdapterDescriptor<string>, name: string, receptionist: string): string {
  const where = 'it is kept in secrets.env in the Cardea home.';
  if (adapter.capability === 'secrets' || adapter.capability === 'host' || adapter.capability === 'storage') {
    return `Run the setup wizard for ${receptionist} and enter ${name} at the ${adapter.id} step; ${where}`;
  }
  // A carrier key left for later (PANT-2743) blocks every call; the phone is finished once it is given.
  // A listener's key left for later (PANT-2932) leaves callers unheard until it is given.
  const then = carrierKey(adapter)
    ? ` Until it is given, ${receptionist} answers no phone calls; then finish the phone with cardea settings wizard ${receptionist} phone.`
    : keyMayWait(adapter)
      ? ` Until it is given, ${receptionist} cannot hear callers on a phone line.`
      : '';
  return `Give ${name} at a terminal: cardea settings wizard ${receptionist} ${adapter.capability}; ${where}${then}`;
}

/** The findings of one adapter check and the scrubber that keeps its secret values out of any other text. */
export interface AdapterInspection {
  findings: AdapterFinding[];
  /** Replaces every value of the adapter's own secrets in `value` with "[redacted]". */
  scrub(value: string): string;
}

/**
 * Runs `target.adapter.doctor` and returns its findings under the receptionist and adapter id,
 * followed by one `note` per secret that is read from the install default. Never throws.
 */
export async function inspectAdapter(target: AdapterDoctorTarget): Promise<AdapterInspection> {
  const { receptionist, adapter } = target;
  const installDefaults = new Set<string>();
  const modelKeys = new Map<string, string>();
  const values = new Set<string>();
  const raw: unknown[] = [];

  const scrub = (value: string): string => {
    let out = value;
    for (const secret of values) out = out.split(secret).join(REDACTED);
    return out;
  };

  /** One finding as plain, redacted strings; anything else an adapter put on it is dropped. */
  const clean = (finding: unknown): AdapterFinding => {
    const safe = redact(finding);
    const fields = (typeof safe === 'object' && safe !== null ? safe : { message: safe }) as Record<string, unknown>;
    const level = LEVELS.find((known) => known === fields.level) ?? 'warn';
    const out: AdapterFinding = { receptionist, adapter: adapter.id, level, message: scrub(asText(fields.message)) };
    if (fields.fix !== undefined) out.fix = scrub(asText(fields.fix));
    return out;
  };

  try {
    const secrets = adapterSecrets({
      scopeId: receptionist,
      adapterId: adapter.id,
      specs: adapter.secrets,
      backend: target.backend,
      onInstallDefaultUse: (name) => installDefaults.add(name),
      onModelKeyUse: (name, model) => modelKeys.set(name, model),
    });
    // Reading every declared name finds each install-default use and the values to keep out of findings.
    for (const spec of adapter.secrets) {
      try {
        const value = (await secrets.get(spec.name))?.reveal();
        if (value !== undefined && value.length >= SCRUB_MIN_LENGTH) values.add(value);
        // A receptionist is never reported ready while a value its adapter requires is missing (B6.17).
        if (spec.required && (value === undefined || value === '')) {
          raw.push({
            level: 'fail',
            message: `${adapter.id}: required secret missing: ${spec.name}`,
            fix: missingFix(adapter, spec.name, receptionist),
          });
        }
      } catch (error) {
        raw.push({
          level: 'warn',
          message: `${adapter.id}: the secret ${spec.name} cannot be read: ${text(error)}`,
        });
      }
    }
    const ctx = createDoctorContext({
      scopeId: receptionist,
      displayName: target.displayName,
      dir: target.dir,
      hasSecret: async (name) => (await secrets.get(name)) !== undefined,
      env: (name) => target.env(name),
    });
    const findings: unknown = await adapter.doctor(ctx);
    if (Array.isArray(findings)) raw.push(...findings);
    else raw.push({ level: 'warn', message: `${adapter.id}: the doctor check returned no list of findings` });
  } catch (error) {
    raw.push({
      level: 'warn',
      message: `${adapter.id}: the doctor check could not run: ${text(error)}`,
      fix: `Run cardea adapters check ${receptionist} ${adapter.capability} again; if it repeats, the adapter has a fault.`,
    });
  }

  for (const spec of adapter.secrets) {
    if (!installDefaults.has(spec.name)) continue;
    raw.push({
      level: 'note',
      message: `${adapter.id}: ${spec.name} is read from the install default; ${receptionist} has no value of its own`,
    });
  }
  for (const [name, model] of modelKeys) {
    raw.push({
      level: 'note',
      message: `${adapter.id}: ${name} is the one of ${model}; ${receptionist} has no other for this adapter`,
    });
  }
  return { findings: raw.map(clean), scrub };
}

/** The findings of one adapter in one receptionist. Never throws. */
export async function adapterFindings(target: AdapterDoctorTarget): Promise<AdapterFinding[]> {
  return (await inspectAdapter(target)).findings;
}

/** The findings of every target, in order. One target's failure never stops the others. */
export async function allAdapterFindings(targets: readonly AdapterDoctorTarget[]): Promise<AdapterFinding[]> {
  const findings: AdapterFinding[] = [];
  for (const target of targets) findings.push(...(await adapterFindings(target)));
  return findings;
}

// ---------------------------------------------------------------------------------------------
// The instance checks behind `cardea doctor` (R0.3, R0.5, B3.10, B3.19).
//
// Every check is its own function and runs whatever the others found; a check that throws becomes
// a `fail` naming the check, so one broken thing never hides another. A loose mode on a database
// file or a secrets.env is always a `fail`. No finding holds a secret value or the operator token:
// the checks read modes, names and the registry, never the contents of a secrets file, and
// `CARDEA_PUBLIC_BASE_URL` is never echoed, because it could hold credentials.

/** What the checks need from the host; tests replace them to reach the cases a host cannot show. */
export interface DoctorProbes {
  /** The running Node version, `process.versions.node` by default. */
  nodeVersion?: string;
  /** Whether this Node's SQLite has FTS5 and honours `foreign_keys`. */
  sqlite?: () => Promise<{ hasFts5: boolean; foreignKeys: boolean }>;
  /**
   * Whether the repository hooks are installed: `undefined` when Cardea does not run from a git
   * checkout of its repository, so there is nothing to install.
   */
  hooksInstalled?: () => boolean | undefined;
  /** The memory of the machine, `hostMemory` by default. */
  memory?: MemoryProbe;
  /** The platform and Windows commands for the private-files check, the machine's own by default. */
  access?: AccessHost;
}

export interface DoctorRunContext {
  home: HomePath;
  env: NodeJS.ProcessEnv;
  probes?: DoctorProbes;
  /** Working directory for MCP client config detection; defaults to `process.cwd()`. */
  cwd?: string;
}

type Check = (ctx: DoctorRunContext) => Promise<DoctorFinding[]> | DoctorFinding[];

/** Group and other bits: any of them set on a private file is a blocking `fail`. */
const LOOSE_BITS = 0o077;
const SECRETS_FILE_NAME = 'secrets.env';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const WORK_DIR = /^\.tmp-.+-[0-9a-f]{16}$/;
const octalMode = (mode: number): string => `0${(mode & 0o777).toString(8)}`;

function statOrUndefined(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

async function defaultSqliteProbe(): Promise<{ hasFts5: boolean; foreignKeys: boolean }> {
  const probe = openSqlite(':memory:');
  const hasFts5 = probe.hasFts5;
  probe.close();
  // The same connection set-up every Cardea store uses; it must leave foreign keys on.
  const store = await openStore(':memory:');
  try {
    const row = await store.get<{ foreign_keys: number }>('pragma foreign_keys');
    return { hasFts5, foreignKeys: Number(row?.foreign_keys ?? 0) === 1 };
  } finally {
    await store.close();
  }
}

/** The root of the git checkout Cardea runs from, when it runs from one. */
function checkoutRoot(): string | undefined {
  let current = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(join(current, '.git')) && existsSync(join(current, 'scripts', 'hooks'))) return current;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

function defaultHooksInstalled(): boolean | undefined {
  const root = checkoutRoot();
  if (root === undefined) return undefined;
  const result = spawnSync('git', ['-C', root, 'config', '--get', 'core.hooksPath'], {
    encoding: 'utf8',
    timeout: 2000,
  });
  if (result.error !== undefined) return undefined;
  return result.stdout.trim() === 'scripts/hooks';
}

const nodeCheck: Check = ({ probes }) => {
  const found = probes?.nodeVersion ?? process.versions.node;
  const result = checkNodeVersion(found, MIN_NODE_VERSION);
  if (result.ok) return [{ level: 'ok', message: `Node ${found}` }];
  return [{ level: 'fail', message: result.message, fix: `Install Node ${MIN_NODE_VERSION} or newer and run again.` }];
};

const sqliteCheck: Check = async ({ probes }) => {
  const { hasFts5, foreignKeys } = await (probes?.sqlite ?? defaultSqliteProbe)();
  const findings: DoctorFinding[] = [];
  findings.push(
    hasFts5
      ? { level: 'ok', message: 'SQLite has FTS5' }
      : {
          level: 'warn',
          message: 'The SQLite in this Node has no FTS5, so full-text search will be unavailable.',
          fix: 'Use an official Node build, which ships SQLite with FTS5.',
        },
  );
  findings.push(
    foreignKeys
      ? { level: 'ok', message: 'SQLite enforces foreign keys' }
      : {
          level: 'fail',
          message: 'SQLite does not enforce foreign keys (pragma foreign_keys is off on a Cardea connection).',
          fix: 'Use an official Node build; a SQLite compiled without foreign key support cannot run Cardea.',
        },
  );
  return findings;
};

const homeCheck: Check = ({ home }) => {
  const stat = statOrUndefined(home);
  if (stat === undefined) {
    return [{ level: 'fail', message: `${home} does not exist.`, fix: 'Run cardea init to create the instance.' }];
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    return [
      {
        level: 'fail',
        message: `${home} is not a directory.`,
        fix: 'Move it aside, or choose another home with --home or CARDEA_HOME.',
      },
    ];
  }
  const findings: DoctorFinding[] = [];
  try {
    assertHomeSafe(home);
  } catch {
    findings.push({
      level: 'fail',
      message: `The home ${home} is inside a git work tree, so its files and secrets could be committed.`,
      fix: 'Move the home outside any git repository and point --home or CARDEA_HOME at it.',
    });
  }
  try {
    accessSync(home, fsConstants.W_OK);
  } catch {
    findings.push({
      level: 'fail',
      message: `The home ${home} is not writable by this user.`,
      fix: 'Give the user running Cardea write access to it (it should be owned by that user, mode 0700).',
    });
  }
  if (!isInitialised(home)) {
    findings.push({ level: 'fail', message: notInitialised(home), fix: 'Run cardea init.' });
  }
  if (findings.length === 0) findings.push({ level: 'ok', message: `The home ${home} is writable and outside git` });
  return findings;
};

/** The real receptionist directories, registered or not; a link is never followed. */
function receptionistDirs(home: HomePath): string[] {
  return receptionistsEntries(home)
    .filter(({ stat }) => stat.isDirectory())
    .map(({ path }) => path);
}

/** The private files a directory may hold: its database with the journals, and its secrets.env. */
const privateFiles = (dir: string, database: string): string[] =>
  [database, `${database}-wal`, `${database}-shm`, SECRETS_FILE_NAME].map((name) => join(dir, name));

const modesCheck: Check = ({ home, probes }) => {
  if (statOrUndefined(home)?.isDirectory() !== true) return [];
  const access = probes?.access ?? defaultAccessHost();
  if (access.platform === 'win32') return accessListCheck(home, access);
  const findings: DoctorFinding[] = [];
  let checked = 0;
  const files = [
    ...privateFiles(home, INSTANCE_DB),
    ...receptionistDirs(home).flatMap((dir) => privateFiles(dir, RECEPTIONIST_DB)),
  ];
  for (const path of files) {
    const stat = statOrUndefined(path);
    if (stat === undefined) continue;
    checked++;
    if (stat.isSymbolicLink() || !stat.isFile()) {
      findings.push({
        level: 'fail',
        message: `${path} is not a regular file.`,
        fix: 'Replace it with the real file; Cardea refuses symlinks for its databases and secrets.',
      });
    } else if ((stat.mode & LOOSE_BITS) !== 0) {
      findings.push({
        level: 'fail',
        message: `${path} has mode ${octalMode(stat.mode)}, so other users can read it.`,
        fix: `Run chmod 600 ${path}`,
      });
    }
  }
  if (findings.length === 0 && checked > 0) {
    findings.push({ level: 'ok', message: `${checked} database and secrets files are private (0600)` });
  }
  return findings;
};

/**
 * The private-files check on Windows, where a mode says nothing: each database and secrets file must be open to
 * no one but the current user, SYSTEM and Administrators by its access list. When Windows cannot report the
 * lists, the check fails; it never passes without having looked (PANT-3727).
 */
function accessListCheck(home: HomePath, access: AccessHost): DoctorFinding[] {
  const findings: DoctorFinding[] = [];
  const files: string[] = [];
  for (const path of [
    ...privateFiles(home, INSTANCE_DB),
    ...receptionistDirs(home).flatMap((dir) => privateFiles(dir, RECEPTIONIST_DB)),
  ]) {
    const stat = statOrUndefined(path);
    if (stat === undefined) continue;
    if (stat.isSymbolicLink() || !stat.isFile()) {
      findings.push({
        level: 'fail',
        message: `${path} is not a regular file.`,
        fix: 'Replace it with the real file; Cardea refuses symlinks for its databases and secrets.',
      });
    } else files.push(path);
  }
  if (files.length === 0) return findings;
  let verdicts: ReturnType<typeof checkAccess>;
  let userSid: string;
  try {
    userSid = access.currentUserSid();
    verdicts = checkAccess(files, access);
  } catch (error) {
    findings.push({
      level: 'fail',
      message: `Could not check who may open the database and secrets files: ${(error as Error).message}`,
      fix: 'Run cardea doctor again as the user Cardea runs as; Windows must be able to run icacls, whoami and PowerShell.',
    });
    return findings;
  }
  for (const [i, verdict] of verdicts.entries()) {
    const path = files[i] as string;
    if (verdict.ok) continue;
    findings.push({
      level: 'fail',
      message: `${path} is not private: ${verdict.why}.`,
      fix: `Run ${icaclsFix(path, userSid, 'file')}`,
    });
  }
  if (findings.length === 0) {
    findings.push({
      level: 'ok',
      message: `${files.length} database and secrets files are private (only you, SYSTEM and Administrators may open them)`,
    });
  }
  return findings;
}

/** Binds `host:port` for a moment; resolves the error code when it cannot. */
function bindError(host: string, port: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? 'error'));
    server.listen({ host, port, exclusive: true }, () => server.close(() => resolve(undefined)));
  });
}

async function portFinding(
  name: string,
  variable: string,
  address: { host: string; port: number },
  cardeaHolds: boolean,
): Promise<DoctorFinding> {
  const code = await bindError(address.host, address.port);
  if (code === 'EADDRINUSE' && cardeaHolds) {
    return {
      level: 'ok',
      message: `The ${name} port ${address.host}:${address.port} is held by Cardea, which is running`,
    };
  }
  if (code === undefined) return { level: 'ok', message: `The ${name} port ${address.host}:${address.port} is free` };
  return {
    level: 'fail',
    message:
      code === 'EADDRINUSE'
        ? `The ${name} port ${address.host}:${address.port} is in use (another program, or Cardea already running).`
        : `The ${name} port ${address.host}:${address.port} cannot be bound (${code}).`,
    fix: `Stop whatever holds the port, or set ${variable} to a free port.`,
  };
}

const listenCheck: Check = async ({ home, env }) => {
  let config: ListenConfig;
  try {
    config = resolveListenConfig(env);
  } catch (error) {
    if (!(error instanceof ListenConfigError)) throw error;
    return [{ level: 'fail', message: error.message, fix: 'Correct the variable and run cardea doctor again.' }];
  }
  const service = runningService(home);
  const holds = (url: string | undefined, port: number) => url !== undefined && new URL(url).port === String(port);
  const findings: DoctorFinding[] = [
    await portFinding('operator', 'CARDEA_PORT', config.operator, holds(service?.operatorUrl, config.operator.port)),
  ];
  if (config.public !== undefined) {
    findings.push(
      await portFinding('public', 'CARDEA_PUBLIC_PORT', config.public, holds(service?.publicUrl, config.public.port)),
    );
  }

  const host = config.operator.host;
  if (!LOOPBACK_HOSTS.has(host) && !host.startsWith('127.')) {
    if (env.CARDEA_HOST === '0.0.0.0' && env.CARDEA_IN_CONTAINER !== '1') {
      findings.push({
        level: 'warn',
        message: 'CARDEA_HOST is 0.0.0.0 outside a container, so the operator listener is reachable on every network.',
        fix: 'Unset CARDEA_HOST to listen on 127.0.0.1, or set CARDEA_IN_CONTAINER=1 when this runs in a container.',
      });
    } else {
      findings.push({
        level: 'note',
        message: `The operator listener binds ${host}; its port must never be published to the internet.`,
      });
    }
  }
  return findings;
};

/**
 * The local voice runtime's ports (PANT-3634) against the install's listeners and each other. Every
 * receptionist in the home is counted, since any of them may have local voice; three ports each from
 * `CARDEA_VOICE_PORT_BASE` (default 7880) and, when set, from `CARDEA_VOICE_LINK_PORT`.
 */
const voicePortsCheck: Check = ({ home, env }) => {
  let listen: ListenConfig;
  try {
    listen = resolveListenConfig(env);
  } catch {
    // The listener check reports the bad setting.
    return [];
  }
  let ports: VoicePorts;
  try {
    ports = resolveVoicePorts(env);
  } catch (error) {
    if (!(error instanceof ListenConfigError)) throw error;
    return [{ level: 'fail', message: error.message, fix: 'Correct the variable and run cardea doctor again.' }];
  }
  const count = Math.max(1, statOrUndefined(home)?.isDirectory() === true ? receptionistDirs(home).length : 0);
  const taken = new Map<number, string>([[listen.operator.port, 'the operator listener (CARDEA_PORT)']]);
  if (listen.public !== undefined) taken.set(listen.public.port, 'the public listener (CARDEA_PUBLIC_PORT)');
  else taken.set(defaultPublicPort(env), `the public listener's default port, used once a phone channel is set up`);
  const findings: DoctorFinding[] = [];
  try {
    for (let i = 0; i < count; i++) receptionistVoicePorts(ports, i, DEFAULT_SIGNAL_PORT);
  } catch (error) {
    if (!(error instanceof ListenConfigError)) throw error;
    return [{ level: 'fail', message: error.message, fix: 'Correct the variable and run cardea doctor again.' }];
  }
  for (const { port, variable } of voicePortList(ports, count, DEFAULT_SIGNAL_PORT)) {
    const holder = taken.get(port);
    if (holder !== undefined) {
      findings.push({
        level: 'fail',
        message: `Local voice port ${port} (from ${variable}) is also ${holder}.`,
        fix: `Set ${variable} so its ${VOICE_PORTS_PER_RECEPTIONIST * count} ports clear the install's other ports.`,
      });
    } else {
      taken.set(port, `local voice port ${port} (from ${variable})`);
    }
  }
  const set = ports.basePort !== undefined || ports.linkPort !== undefined;
  if (findings.length === 0 && set) {
    findings.push({
      level: 'ok',
      message: `Local voice ports for ${count} receptionist${count === 1 ? '' : 's'} clear the install's other ports`,
    });
  }
  return findings;
};

/** Why a public base URL is refused, or undefined when it is acceptable. Never quotes the value. */
export function publicBaseUrlProblem(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'is not a URL';
  }
  if (url.protocol !== 'https:') return 'is not an https URL';
  if (url.username !== '' || url.password !== '') return 'holds credentials';
  if (url.search !== '' || raw.includes('?')) return 'holds a query';
  if (url.hash !== '' || raw.includes('#')) return 'holds a fragment';
  return undefined;
}

const publicBaseUrlCheck: Check = ({ env }) => {
  let publicOn: boolean;
  try {
    publicOn = resolveListenConfig(env).public !== undefined;
  } catch {
    // The listener check reports the bad setting.
    return [];
  }
  const raw = env.CARDEA_PUBLIC_BASE_URL;
  const set = raw !== undefined && raw !== '';
  if (!publicOn) {
    return set
      ? [
          {
            level: 'note',
            message: 'CARDEA_PUBLIC_BASE_URL is set, but the public listener is off (no CARDEA_PUBLIC_PORT).',
          },
        ]
      : [];
  }
  if (!set) {
    return [
      {
        level: 'warn',
        message:
          'The public listener is on, but CARDEA_PUBLIC_BASE_URL is not set, so no provider can be told where to reach it.',
        fix: 'Set CARDEA_PUBLIC_BASE_URL to the https address that reaches the public listener, for example https://cardea.example.com',
      },
    ];
  }
  const problem = publicBaseUrlProblem(raw);
  if (problem === undefined) return [{ level: 'ok', message: 'CARDEA_PUBLIC_BASE_URL is an https URL' }];
  return [
    {
      level: 'fail',
      message: `CARDEA_PUBLIC_BASE_URL ${problem}.`,
      fix: 'Set CARDEA_PUBLIC_BASE_URL to a plain https URL with no user name, password, query or fragment, for example https://cardea.example.com',
    },
  ];
};

const registryCheck: Check = async ({ home }) => {
  if (!isInitialised(home)) return [];
  const registry = await openSystemStore(home);
  try {
    const rows = await registry.listReceptionists();
    const findings: DoctorFinding[] = [];
    for (const row of rows) {
      const dir = containedReceptionistDir(home, row.slug, { mustExist: true });
      if (!dir.ok) {
        findings.push({
          level: 'fail',
          message: `The receptionist ${row.slug} is in the registry, but its directory is missing or unusable (${dir.reason}).`,
          fix: `Restore receptionists/${row.slug} from a backup; until then ${row.slug} stays blocked.`,
        });
      }
    }
    const registered = new Set<string>(rows.map((row) => row.slug));
    for (const { name, path, stat } of receptionistsEntries(home)) {
      if (!stat.isDirectory()) continue;
      if (registered.has(name)) continue;
      if (WORK_DIR.test(name)) {
        findings.push({
          level: 'note',
          message: `${path} is left over from an unfinished create; the next cardea init or receptionist add removes it.`,
        });
        continue;
      }
      const slug = parseSlug(name);
      if (!slug.ok) {
        findings.push({
          level: 'warn',
          message: `${path} is not a receptionist directory Cardea knows.`,
          fix: 'Move it out of the receptionists directory.',
        });
        continue;
      }
      const orphan = await inspectOrphan(registry, path as ReceptionistDir);
      findings.push({
        level: 'warn',
        message: `${path} is not in the registry, so no receptionist uses it.`,
        fix: orphan.ok
          ? `Run cardea receptionist add ${name} to adopt it, or move it aside.`
          : `Move it aside; Cardea will not adopt it: ${orphan.why}.`,
      });
    }
    if (findings.length === 0) {
      findings.push({ level: 'ok', message: `${rows.length} receptionist(s) registered, each with its directory` });
    }
    if (rows.length === 0) {
      findings.push({
        level: 'note',
        message: 'No receptionist is registered yet.',
        fix: 'Run cardea receptionist add <slug> --brand <name> --blurb <text>.',
      });
    }
    return findings;
  } finally {
    await registry.close();
  }
};

const hooksCheck: Check = ({ probes }) => {
  const installed = (probes?.hooksInstalled ?? defaultHooksInstalled)();
  if (installed !== false) return [];
  return [
    {
      level: 'note',
      message: 'The repository hooks are not installed in this checkout.',
      fix: 'Run npm run hooks:install.',
    },
  ];
};

function hasCardeaMcpConfig(paths: readonly string[]): boolean {
  for (const path of paths) {
    try {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.size > 256 * 1024) continue;
      const content = readFileSync(path, 'utf8');
      if (/\bcardea\b[^\n]*\bmcp\b/.test(content) || /"cardea"\s*,\s*"mcp"/.test(content)) {
        return true;
      }
    } catch {
      // Missing or unreadable config file is ignored.
    }
  }
  return false;
}

const mcpClientCheck: Check = ({ env, cwd }) => {
  const workDir = cwd ?? process.cwd();
  const userHome = env.HOME || homedir();
  const candidates = [
    join(workDir, '.mcp.json'),
    join(userHome, '.mcp.json'),
    join(userHome, '.claude.json'),
    join(userHome, '.claude', 'settings.json'),
    join(userHome, '.config', 'claude', 'claude_desktop_config.json'),
  ];
  if (env.CARDEA_MCP_HTTP === '1' || hasCardeaMcpConfig(candidates)) {
    return [
      {
        level: 'warn',
        message: "A stdio MCP client acts with the operator's own authority; it is the operator.",
        fix: 'Keep cardea mcp at the default read scope unless you explicitly grant write or full.',
      },
    ];
  }
  return [];
};

const storageCheck: Check = async ({ home, env }) => {
  if (!isInitialised(home)) return [];
  const registry = await openSystemStore(home);
  try {
    const choice = installStorageChoice(await registry.installSettings());
    if (choice.adapter === DEFAULT_STORAGE_ADAPTER) {
      return [{ level: 'ok', message: 'Storage: this machine (storage.local)' }];
    }
    if (choice.adapter === 'storage.folder') {
      if (choice.folder === undefined) {
        return [
          {
            level: 'fail',
            message: 'Storage is set to storage.folder, but storage_folder is not configured.',
            fix: 'Run cardea settings install set storage_folder <absolute path>.',
          },
        ];
      }
      const check = checkStorageFolderPath(choice.folder);
      if (!check.ok) {
        return [
          {
            level: 'fail',
            message: `Storage: folder (storage.folder) — ${check.reason}`,
            fix: 'Create a writable folder at that path or run cardea settings install set storage_folder <path>.',
          },
        ];
      }
      try {
        checkOwner(choice.folder, registry.instanceId);
      } catch {
        return [
          {
            level: 'fail',
            message: 'Storage folder is unclaimed or belongs to another install.',
            fix: 'Choose a dedicated empty folder.',
          },
        ];
      }
      return [{ level: 'ok', message: `Storage: folder (storage.folder) at ${choice.folder}` }];
    }
    if (choice.adapter === STORAGE_RESTIC_ID) {
      const check = checkResticRepository(choice.repository ?? '');
      if (!check.ok) {
        return [
          {
            level: 'fail',
            message: `Storage: restic (storage.restic) — ${check.reason}`,
            fix: 'Run cardea storage connect <repository>.',
          },
        ];
      }
      if (findResticBinary(env) === undefined) {
        return [
          {
            level: 'fail',
            message: 'Storage is set to storage.restic, but restic is not installed on this machine.',
            fix: `Install restic, or set ${RESTIC_BIN_ENV} to its absolute path.`,
          },
        ];
      }
      if (check.kind === 'rclone' && findProgram('rclone', env.PATH) === undefined) {
        return [{ level: 'fail', message: RCLONE_MISSING, fix: RCLONE_FIX }];
      }
      const secrets = installStorageSecrets(home, env, storageRestic);
      if ((await secrets.get(RESTIC_SECRETS.password)) === undefined) {
        return [
          {
            level: 'fail',
            message: 'Storage is set to storage.restic, but the repository password is not stored.',
            fix: 'Run cardea storage connect <repository> and type the password.',
          },
        ];
      }
      return [
        { level: 'ok', message: `Storage: encrypted off-site backups (storage.restic) to a ${check.kind} repository` },
      ];
    }
    return [{ level: 'ok', message: `Storage: ${choice.adapter}` }];
  } finally {
    await registry.close();
  }
};

/**
 * How many meetings in a browser this machine has memory for (PANT-2888). A join that would not fit is held
 * by the service; this says ahead of time when the machine is smaller than the install's meeting limit.
 */
const seatsCheck: Check = async ({ home, probes }) => {
  let stored: Readonly<Record<string, string>> = {};
  if (isInitialised(home)) {
    const registry = await openSystemStore(home);
    try {
      stored = await registry.installSettings();
    } finally {
      await registry.close();
    }
  }
  const budget = { ...SEAT_BUDGET, seatMb: installMeetingSeatMb(stored) };
  const reading = (probes?.memory ?? hostMemory)();
  const { sizedFor, fitNow } = seatRoom(reading, budget);
  const cap = installMaxConcurrentMeetings(stored);
  const mb = (bytes: number) => Math.round(bytes / (1024 * 1024));
  const message = `Meeting seats: memory for ${sizedFor} meeting${sizedFor === 1 ? '' : 's'} in a browser, ${Math.min(fitNow, sizedFor)} fit now (${mb(reading.availableBytes)} MB free of ${mb(reading.totalBytes)} MB; a seat needs ${budget.seatMb} MB)`;
  const fix =
    'Give the machine more memory, or lower max_concurrent_meetings with cardea settings install set; docs/install-server.md has the sizes.';
  if (sizedFor === 0)
    return [{ level: 'warn', message: `${message}. No meeting can be joined in a browser here.`, fix }];
  if (sizedFor < cap) {
    return [
      {
        level: 'note',
        message: `${message}; max_concurrent_meetings is ${cap}, so a join past ${sizedFor} is held.`,
        fix,
      },
    ];
  }
  return [{ level: 'ok', message }];
};

/**
 * Where adapter keys are read from (PANT-5009). Silent for the local secrets file; a note when the home holds a
 * Portunus config; a `fail` when that file is there but cannot be used, since the service would not start.
 */
const secretsCheck: Check = ({ home, probes }) => {
  if (statOrUndefined(home)?.isDirectory() !== true) return [];
  try {
    const config = readPortunusConfig(home, { access: probes?.access ?? defaultAccessHost() });
    if (config === undefined) return [];
    return [
      {
        level: 'note',
        message: `Adapter keys: read from Portunus (secrets.portunus) as install ${config.install}; the operator token stays in the local secrets file.`,
      },
    ];
  } catch (error) {
    return [
      {
        level: 'fail',
        message: `Adapter keys: ${String(redact(text(error)))}`,
        fix: 'Correct secrets-portunus.json in the home or move it aside; docs/secrets-portunus.md lists its fields.',
      },
    ];
  }
};

/** Every instance check, in report order; `name` is what a throwing check is reported under. */
const CHECKS: readonly { name: string; run: Check }[] = [
  { name: 'Node version', run: nodeCheck },
  { name: 'SQLite', run: sqliteCheck },
  { name: 'instance home', run: homeCheck },
  { name: 'file modes', run: modesCheck },
  { name: 'listeners', run: listenCheck },
  { name: 'voice ports', run: voicePortsCheck },
  { name: 'public base URL', run: publicBaseUrlCheck },
  { name: 'storage', run: storageCheck },
  { name: 'secrets backend', run: secretsCheck },
  { name: 'meeting seats', run: seatsCheck },
  { name: 'registry', run: registryCheck },
  { name: 'shared page', run: (ctx) => doorDoctorFindings(ctx.env) },
  { name: 'repository hooks', run: hooksCheck },
  { name: 'MCP client', run: mcpClientCheck },
];

/**
 * Runs every instance check and returns all findings; the caller exits non-zero when any is a
 * `fail`. Never throws: a check that throws is reported as a `fail` naming it, and the rest run.
 */
export async function runDoctor(ctx: DoctorRunContext): Promise<DoctorFinding[]> {
  const findings: DoctorFinding[] = [];
  for (const check of CHECKS) {
    try {
      findings.push(...(await check.run(ctx)));
    } catch (error) {
      findings.push({
        level: 'fail',
        message: `The ${check.name} check could not run: ${String(redact(text(error)))}`,
        fix: 'Fix the cause named above and run cardea doctor again.',
      });
    }
  }
  return findings;
}
