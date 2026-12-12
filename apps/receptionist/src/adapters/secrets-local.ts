// `secrets.local`: the first real adapter and the only `secrets` adapter (R0.5, R0.14, B4.9).
//
// A secret resolves, in order, from the process environment variable with the encoded name, from the
// file named by the same variable with the suffix `_FILE`, and from the line of that name in the home's
// `secrets.env`. Every file it reads must be mode 0600 or tighter (no group or other bits); a looser
// file is refused with a message naming the fix. `set` and `delete` change only `secrets.env` lines and
// keep every other line, the operator token included. Values never appear in a message.
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  type AdapterDescriptor,
  assertSecretValue,
  type DoctorContext,
  encodeSecretKey,
  type SecretBackend,
  type SecretKey,
} from '@cardea/conversation';
import { z } from 'zod';
import { openPrivate } from '../home/guards.js';

export const SECRETS_LOCAL_ID = 'secrets.local';
const SECRETS_FILE = 'secrets.env';
const FILE_SUFFIX = '_FILE';
const LOOSE_BITS = 0o077;

/** `<home>/secrets.env`. */
export function localSecretsPath(home: string): string {
  return join(home, SECRETS_FILE);
}

/** Throws, naming the file and the fix, when `mode` grants any group or other permission. */
function assertPrivateMode(path: string, mode: number): void {
  if ((mode & LOOSE_BITS) !== 0) {
    const octal = (mode & 0o777).toString(8).padStart(3, '0');
    throw new Error(
      `Refusing to read secrets from ${path}: its mode is ${octal}, which lets other users read it. ` +
        `Run \`chmod 600 ${path}\` and try again.`,
    );
  }
}

/**
 * Reads a whole file after checking, on the opened descriptor, that it is a regular file with a private
 * mode. With `noFollow`, a symlink at the path is refused. Returns undefined when the file is missing.
 */
function readPrivateFile(path: string, opts: { noFollow?: boolean } = {}): string | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | (opts.noFollow ? constants.O_NOFOLLOW : 0));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return undefined;
    if (code === 'ELOOP')
      throw new Error(`Refusing to read secrets from ${path}: it is a symlink; replace it with a file.`);
    throw new Error(`Cannot read secrets from ${path}: ${code ?? 'error'}`);
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`Refusing to read secrets from ${path}: it is not a regular file.`);
    assertPrivateMode(path, stat.mode);
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

/** One `NAME=value` line, or undefined for a blank line, a comment or a line with no `=`. */
function lineEntry(line: string): [string, string] | undefined {
  const trimmed = line.trim();
  if (trimmed === '' || trimmed.startsWith('#')) return undefined;
  const eq = trimmed.indexOf('=');
  return eq > 0 ? [trimmed.slice(0, eq), trimmed.slice(eq + 1)] : undefined;
}

function lookupLine(text: string, name: string): string | undefined {
  let found: string | undefined;
  for (const line of text.split('\n')) {
    const entry = lineEntry(line);
    if (entry !== undefined && entry[0] === name) found = entry[1];
  }
  return found;
}

/** The text of a `_FILE` secret without its one trailing line break. */
function stripTrailingNewline(text: string): string {
  return text.endsWith('\r\n') ? text.slice(0, -2) : text.endsWith('\n') ? text.slice(0, -1) : text;
}

export interface LocalSecretBackendOptions {
  /** The instance home; `secrets.env` lives directly under it. */
  home: string;
  /** The process environment, injected so tests and the engine never read `process` directly. */
  env: Readonly<Record<string, string | undefined>>;
}

/** The `SecretBackend` of `secrets.local`. */
export function createLocalSecretBackend(opts: LocalSecretBackendOptions): SecretBackend {
  const target = localSecretsPath(opts.home);

  const readEnvFile = (): string => readPrivateFile(target, { noFollow: true }) ?? '';

  /** Rewrites `secrets.env` through a 0600 temp file and a rename; `edit` gets the current lines. */
  const rewrite = (edit: (lines: string[]) => string[] | undefined): void => {
    const current = readEnvFile();
    const lines = current === '' ? [] : current.replace(/\n$/, '').split('\n');
    const next = edit(lines);
    if (next === undefined) return;
    const temp = join(opts.home, `.${SECRETS_FILE}.${randomBytes(8).toString('hex')}.tmp`);
    const fd = openPrivate(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
    try {
      try {
        writeSync(fd, next.length === 0 ? '' : `${next.join('\n')}\n`);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temp, target);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  };

  return Object.freeze({
    async read(key: SecretKey): Promise<string | undefined> {
      const name = encodeSecretKey(key);
      const direct = opts.env[name];
      if (direct !== undefined) return direct;
      const file = opts.env[`${name}${FILE_SUFFIX}`];
      if (file !== undefined && file !== '') {
        const text = readPrivateFile(file);
        if (text === undefined) throw new Error(`${name}${FILE_SUFFIX} names ${file}, which does not exist.`);
        return stripTrailingNewline(text);
      }
      return lookupLine(readEnvFile(), name);
    },

    async write(key: SecretKey, value: string): Promise<void> {
      const name = encodeSecretKey(key);
      assertSecretValue(value);
      rewrite((lines) => {
        const kept = lines.filter((line) => lineEntry(line)?.[0] !== name);
        return [...kept, `${name}=${value}`];
      });
    },

    async remove(key: SecretKey): Promise<void> {
      const name = encodeSecretKey(key);
      // A missing file has nothing to remove: do not create one.
      try {
        lstatSync(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
      }
      rewrite((lines) => {
        const kept = lines.filter((line) => lineEntry(line)?.[0] !== name);
        return kept.length === lines.length ? undefined : kept;
      });
    },
  });
}

/** The running instance of `secrets.local` in one receptionist. It holds no handle, so `dispose` resolves at once. */
export interface SecretsLocalInstance {
  dispose(): Promise<void>;
}

/** The descriptor of `secrets.local` (first-party, capability `secrets`). */
export const secretsLocal: AdapterDescriptor<'secrets'> = Object.freeze({
  descriptorVersion: 1,
  id: SECRETS_LOCAL_ID,
  capability: 'secrets',
  title: 'Local secrets',
  summary:
    'Reads secrets from environment variables, *_FILE files and the home secrets.env (mode 0600). Nothing is encrypted at rest.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: z.object({}).strict(),
  secrets: Object.freeze([
    Object.freeze({
      name: 'PROBE',
      purpose: 'An optional value `cardea adapters check` reads to prove the secrets adapter works.',
      required: false,
    }),
  ]),
  wizardSteps: Object.freeze([
    Object.freeze({
      id: 'secrets-local-info',
      title: 'Secrets are kept on this machine',
      help:
        'Cardea reads each secret from an environment variable, a file named by the same variable with _FILE, ' +
        'or the secrets.env file in the Cardea home (mode 0600). It is protected from other local users only.',
      fields: Object.freeze([]),
    }),
  ]),
  async doctor(ctx: DoctorContext) {
    const probe = await ctx.hasSecret('PROBE');
    return [
      {
        level: 'ok' as const,
        message: probe ? 'secrets.local: the PROBE secret is set' : 'secrets.local: ready (no PROBE secret set)',
      },
    ];
  },
  async create(): Promise<SecretsLocalInstance> {
    return Object.freeze({ dispose: () => Promise.resolve() });
  },
});
