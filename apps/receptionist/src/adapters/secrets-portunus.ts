// `secrets.portunus`: an optional backend of the `secrets` capability that keeps adapter secrets in a Portunus
// vault (PANT-5009, docs/secrets-portunus.md). It is not chosen by any command or setting (B4.16): the person who
// runs the server writes `secrets-portunus.json` into the home at the terminal, and without that file every read
// goes to `secrets.local` as before.
//
// A secret resolves, in order, from the environment variable with the encoded name, from the file named by the
// same variable with `_FILE` (both exactly as in `secrets.local`), and from the Portunus reference
// `<install>.<encoded name>`. A reference whose project is another install is refused, never read. Portunus writes
// the value to a 0600 temp file in a private directory of the home and prints only its path; this module reads the
// file and deletes it. Portunus's stderr is discarded, and no message here holds a value: only the key's encoded
// name and a reason word.
//
// Each value is kept in memory for `refreshSeconds`, so a key changed in the vault is used without a restart. When
// Portunus does not answer, the last value read is kept; with none, the local secrets file is read if the config allows it,
// and otherwise the read fails.
import { spawn as nodeSpawn } from 'node:child_process';
import { lstatSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { assertSecretValue, encodeSecretKey, type SecretBackend, type SecretKey } from '@cardea/conversation';
import { z } from 'zod';
import type { AccessHost } from '../home/access.js';
import { mkdirPrivate } from '../home/guards.js';
import { createLocalSecretBackend, readPrivateFile, stripTrailingNewline } from './secrets-local.js';

export const SECRETS_PORTUNUS_ID = 'secrets.portunus';
/** The host file that turns the Portunus backend on, directly under the home. */
export const PORTUNUS_CONFIG_FILE = 'secrets-portunus.json';
/** The private directory, under the home, where Portunus writes each value for a moment. */
export const PORTUNUS_TEMP_DIR = '.portunus-tmp';
export const PORTUNUS_CALL_TIMEOUT_MS = 15_000;
export const PORTUNUS_DEFAULT_REFRESH_SECONDS = 300;
const FILE_SUFFIX = '_FILE';
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
/** A temp file older than this is left over from a crash and is deleted when a backend opens. */
const STALE_TEMP_MS = 60_000;

const configSchema = z
  .object({
    version: z.literal(1),
    /** The install's slug: the Portunus project, the reference prefix and the Portunus principal. */
    install: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, 'must be a slug ([a-z0-9-], at most 32)'),
    /** The install's own Portunus home. It must already exist: Cardea never creates a vault. */
    home: z.string().refine((value) => isAbsolute(value), 'must be an absolute path'),
    /** The command that runs Portunus, with its leading arguments; `["portunus"]` by default. */
    command: z.array(z.string().min(1)).min(1).optional(),
    refreshSeconds: z.number().int().min(0).max(86_400).optional(),
    /** What a read does when Portunus does not answer and nothing was read before. `none` by default. */
    fallback: z.enum(['none', 'local']).optional(),
  })
  .strict();

export type PortunusSecretsConfig = z.infer<typeof configSchema>;

/** `<home>/secrets-portunus.json`. */
export function portunusConfigPath(home: string): string {
  return join(home, PORTUNUS_CONFIG_FILE);
}

/**
 * The Portunus config of a home, or undefined when it has none. A config that is present but loose, linked or
 * invalid throws, naming the fix: it never falls back to the local secrets file without saying so.
 */
export function readPortunusConfig(
  home: string,
  opts: { access?: AccessHost; noFollowFlag?: number | undefined } = {},
): PortunusSecretsConfig | undefined {
  const path = portunusConfigPath(home);
  const text = readPrivateFile(path, { ...opts, noFollow: true });
  if (text === undefined) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`${path} is not valid JSON. Fix it, or remove it to keep secrets in the local secrets file.`);
  }
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'the file'} ${issue.message}`);
    throw new Error(`${path} is not a valid Portunus config: ${issues.join('; ')}.`);
  }
  return parsed.data;
}

/** The Portunus reference name of a key in an install. */
export function portunusReference(install: string, key: SecretKey): string {
  return `${install}.${encodeSecretKey(key)}`;
}

export interface PortunusProcess {
  readonly stdin: { end(chunk?: string): void };
  readonly stdout: { on(event: 'data', listener: (chunk: Buffer | string) => void): void };
  on(event: 'close', listener: (code: number | null) => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  kill(): void;
}

export type PortunusSpawner = (
  command: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
) => PortunusProcess;

const defaultSpawn: PortunusSpawner = (command, args, env) =>
  nodeSpawn(command, [...args], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...env } }) as unknown as PortunusProcess;

/** Portunus did not answer: not installed, timed out, no home, or it failed. Carries a reason word only. */
class PortunusDown extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

interface Held {
  readonly value: string | undefined;
  readonly at: number;
}

interface RegistryEntry {
  readonly project: string;
  readonly state: string;
}

// Kept per Portunus home across backends: many places open a backend for one read.
const heldValues = new Map<string, Held>();
const heldRegistries = new Map<string, { entries: ReadonlyMap<string, RegistryEntry>; at: number }>();
const inflight = new Map<string, Promise<unknown>>();

/** Forgets every value and registry kept in memory. For tests. */
export function forgetPortunusValues(): void {
  heldValues.clear();
  heldRegistries.clear();
  inflight.clear();
}

function once<T>(slot: string, work: () => Promise<T>): Promise<T> {
  const running = inflight.get(slot);
  if (running !== undefined) return running as Promise<T>;
  const started = work().finally(() => inflight.delete(slot));
  inflight.set(slot, started);
  return started;
}

export interface PortunusSecretBackendOptions {
  /** The Cardea home. The temp directory and, for the fallback, the local secrets file live under it. */
  home: string;
  /** The process environment, for the env and `_FILE` overrides. */
  env: Readonly<Record<string, string | undefined>>;
  config: PortunusSecretsConfig;
  access?: AccessHost;
  noFollowFlag?: number | undefined;
  spawn?: PortunusSpawner;
  timeoutMs?: number;
  now?: () => number;
  /** Where a name-only warning goes; standard error by default. */
  warn?: (line: string) => void;
  /** PATH and HOME for the child; the process's own by default. */
  childBase?: Readonly<Record<string, string | undefined>>;
}

/** The `SecretBackend` of `secrets.portunus`. */
export function createPortunusSecretBackend(opts: PortunusSecretBackendOptions): SecretBackend {
  const { config } = opts;
  const [command = 'portunus', ...lead] = config.command ?? ['portunus'];
  const spawn = opts.spawn ?? defaultSpawn;
  const timeoutMs = opts.timeoutMs ?? PORTUNUS_CALL_TIMEOUT_MS;
  const now = opts.now ?? Date.now;
  const warn = opts.warn ?? ((line: string) => process.stderr.write(`${line}\n`));
  const ttlMs = (config.refreshSeconds ?? PORTUNUS_DEFAULT_REFRESH_SECONDS) * 1000;
  const fileRead = {
    access: opts.access,
    ...('noFollowFlag' in opts ? { noFollowFlag: opts.noFollowFlag } : {}),
  };
  const tempDir = join(opts.home, PORTUNUS_TEMP_DIR);
  mkdirPrivate(tempDir, opts.access);
  clearStaleTemp(tempDir, now());

  const base = opts.childBase ?? process.env;
  const childEnv: Record<string, string> = {
    PATH: base.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: base.HOME ?? opts.home,
    PORTUNUS_HOME: config.home,
    TMPDIR: tempDir,
    DOSTAL_AGENT: `cardea-${config.install}`,
    PORTUNUS_NO_UPDATE_CHECK: '1',
    PORTUNUS_NO_DESKTOP_NOTIFY: '1',
  };

  /** Runs one Portunus command with `input` on its standard input and returns its standard output. */
  const run = (args: readonly string[], input = ''): Promise<string> => {
    let home: ReturnType<typeof lstatSync> | undefined;
    try {
      home = lstatSync(config.home);
    } catch {
      home = undefined;
    }
    // Portunus makes a new vault in a missing home; a missing home is a fault, never a fresh start.
    if (home === undefined || !home.isDirectory()) return Promise.reject(new PortunusDown('no-home'));
    return new Promise<string>((resolve, reject) => {
      let out = '';
      let settled = false;
      const done = (error: PortunusDown | undefined) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error === undefined) resolve(out);
        else reject(error);
      };
      let child: PortunusProcess;
      try {
        child = spawn(command, [...lead, '--home', config.home, ...args], childEnv);
      } catch {
        reject(new PortunusDown('unavailable'));
        return;
      }
      const timer = setTimeout(() => {
        child.kill();
        done(new PortunusDown('timeout'));
      }, timeoutMs);
      child.stdout.on('data', (chunk) => {
        out += chunk.toString();
        if (out.length > MAX_OUTPUT_BYTES) {
          child.kill();
          done(new PortunusDown('too-much-output'));
        }
      });
      child.on('error', () => done(new PortunusDown('unavailable')));
      child.on('close', (code) => done(code === 0 ? undefined : new PortunusDown('failed')));
      child.stdin.end(input);
    });
  };

  const registry = (fresh: boolean): Promise<ReadonlyMap<string, RegistryEntry>> => {
    const kept = heldRegistries.get(config.home);
    if (!fresh && kept !== undefined && now() - kept.at < ttlMs) return Promise.resolve(kept.entries);
    return once(`registry\0${config.home}`, async () => {
      const entries = parseRegistry(await run(['reg', 'json']));
      heldRegistries.set(config.home, { entries, at: now() });
      return entries;
    });
  };

  const refuse = (name: string, verb: string) =>
    new Error(`secrets.portunus: refused to ${verb} ${name}: its Portunus reference belongs to another install.`);

  /** Reads the value Portunus wrote for `ref`, from the temp file it named, and deletes the file. */
  const resolveValue = async (ref: string): Promise<string> => {
    const path = (await run(['resolve', '--stdin'], `{{secret:${ref}}}`)).trim();
    if (!insideTemp(tempDir, path)) throw new PortunusDown('unexpected-output');
    try {
      const text = readPrivateFile(path, { ...fileRead, noFollow: true });
      if (text === undefined) throw new PortunusDown('no-value-file');
      return stripTrailingNewline(text);
    } finally {
      rmSync(path, { force: true });
    }
  };

  const fetch = async (ref: string, name: string): Promise<string | undefined> => {
    const entry = (await registry(false)).get(ref);
    if (entry === undefined) return undefined;
    if (entry.project !== config.install) throw refuse(name, 'read');
    // A dropped, requested or revoked reference is not injectable: the secret counts as not set.
    if (entry.state !== 'enabled') return undefined;
    return resolveValue(ref);
  };

  const keyLabel = (key: SecretKey) => {
    const name = encodeSecretKey(key);
    const ref = portunusReference(config.install, key);
    return { name, ref, slot: `${config.home}\0${ref}` };
  };

  const down = (error: unknown, name: string, verb: string): Error =>
    error instanceof PortunusDown
      ? new Error(`secrets.portunus: cannot ${verb} ${name}: Portunus did not answer (${error.reason}).`)
      : (error as Error);

  return Object.freeze({
    async read(key: SecretKey): Promise<string | undefined> {
      const { name, ref, slot } = keyLabel(key);
      const direct = opts.env[name];
      if (direct !== undefined) return direct;
      const file = opts.env[`${name}${FILE_SUFFIX}`];
      if (file !== undefined && file !== '') {
        const text = readPrivateFile(file, fileRead);
        if (text === undefined) throw new Error(`${name}${FILE_SUFFIX} names ${file}, which does not exist.`);
        return stripTrailingNewline(text);
      }
      const kept = heldValues.get(slot);
      if (kept !== undefined && now() - kept.at < ttlMs) return kept.value;
      try {
        const value = await once(`value\0${slot}`, () => fetch(ref, name));
        heldValues.set(slot, { value, at: now() });
        return value;
      } catch (error) {
        if (!(error instanceof PortunusDown)) throw error;
        if (kept !== undefined) {
          warn(`secrets.portunus: Portunus did not answer (${error.reason}); using the value read earlier for ${name}`);
          return kept.value;
        }
        if (config.fallback === 'local') {
          warn(`secrets.portunus: Portunus did not answer (${error.reason}); reading ${name} from the local secrets file`);
          return createLocalSecretBackend({ home: opts.home, env: {}, ...fileRead }).read(key);
        }
        throw down(error, name, 'read');
      }
    },

    async write(key: SecretKey, value: string): Promise<void> {
      const { name, ref, slot } = keyLabel(key);
      assertSecretValue(value);
      try {
        const entry = (await registry(true)).get(ref);
        if (entry !== undefined && entry.project !== config.install) throw refuse(name, 'save');
        // Saved here, so born here: no sync from another vault overwrites it.
        const tags = `source=here,cardea_key=${key.scope}/${key.adapterId}/${key.name}`;
        await run(['drop', ref, ref, '--stdin', '--project', config.install, '--tags', tags], value);
        await run(['state', ref, 'enabled']);
      } catch (error) {
        throw down(error, name, 'save');
      } finally {
        heldRegistries.delete(config.home);
      }
      heldValues.set(slot, { value, at: now() });
    },

    async remove(key: SecretKey): Promise<void> {
      const { name, ref, slot } = keyLabel(key);
      try {
        const entry = (await registry(true)).get(ref);
        if (entry === undefined) return;
        if (entry.project !== config.install) throw refuse(name, 'delete');
        await run(['reg', 'rm', ref]);
      } catch (error) {
        throw down(error, name, 'delete');
      } finally {
        heldRegistries.delete(config.home);
      }
      heldValues.set(slot, { value: undefined, at: now() });
    },
  });
}

/** The project and state of each reference in `portunus reg json`; a reply that is not that shape is a fault. */
function parseRegistry(out: string): ReadonlyMap<string, RegistryEntry> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(out);
  } catch {
    throw new PortunusDown('unreadable-registry');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new PortunusDown('unreadable-registry');
  }
  const entries = new Map<string, RegistryEntry>();
  for (const [name, raw] of Object.entries(parsed as Record<string, unknown>)) {
    if (raw === null || typeof raw !== 'object') continue;
    const record = raw as Record<string, unknown>;
    entries.set(name, {
      project: typeof record.project === 'string' ? record.project : '',
      state: typeof record.state === 'string' ? record.state : '',
    });
  }
  return entries;
}

/** True when `path` names a file directly inside the temp directory (both resolved through links). */
function insideTemp(tempDir: string, path: string): boolean {
  if (path === '' || !isAbsolute(path) || path.includes('\n')) return false;
  try {
    return realpathSync(dirname(path)) === realpathSync(tempDir) && basename(path) !== '';
  } catch {
    return false;
  }
}

/** Deletes temp files a crash left behind. A file written by a read still running is younger and stays. */
function clearStaleTemp(tempDir: string, at: number): void {
  let names: string[];
  try {
    names = readdirSync(tempDir);
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(tempDir, name);
    try {
      const stat = lstatSync(path);
      if (at - stat.mtimeMs > STALE_TEMP_MS) rmSync(path, { force: true, recursive: stat.isDirectory() });
    } catch {
      // Gone already, or not ours to judge.
    }
  }
}
