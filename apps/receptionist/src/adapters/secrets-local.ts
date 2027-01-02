// `secrets.local`: the first real adapter and the only `secrets` adapter (R0.5, R0.14, B4.9).
//
// A secret resolves, in order, from the process environment variable with the encoded name, from the
// file named by the same variable with the suffix `_FILE`, and from the line of that name in the home's
// `secrets.env`. Every file it reads must be mode 0600 or tighter (no group or other bits); a looser
// file is refused with a message naming the fix. On Windows, where modes mean nothing, the file's access
// list must let in only the current user, SYSTEM and Administrators instead (PANT-3727). `set` and `delete` change only `secrets.env` lines and
// keep every other line, the operator token included. Values never appear in a message.
//
// A value is any single line (PANT-2344). `secrets.env` holds it in one of two forms:
//   NAME=value        plain: everything after the first `=`, with the line's outer whitespace trimmed.
//                     This is the only form earlier versions wrote, and it is still written whenever
//                     the value reads back unchanged from it (`=`, `/`, `+`, `#`, quotes and inner
//                     spaces all do).
//   NAME=="escaped"   quoted: `=` and a JSON string literal. Written when the plain form would change
//                     the value: outer whitespace, a control character, an unpaired surrogate, or a
//                     value that itself starts with `="`.
// Earlier versions refused `=` in a value, so no line they wrote starts its value with `="`, and every
// file they wrote reads as before. A line that starts with `="` but is not a JSON string is read as plain.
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
import { type AccessHost, checkAccess, defaultAccessHost, icaclsFix, openNoFollow } from '../home/access.js';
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

/** How long a private verdict is kept before the access list is read again. */
const PRIVATE_VERDICT_MS = 60_000;

/**
 * Files whose access list was found private, per access host and path, with the change time, size and inode the
 * file had then and when the verdict was reached.
 */
const privateSeen = new WeakMap<AccessHost, Map<string, { stamp: string; at: number }>>();

/** The machine's own access host, made once so its verdicts are kept between reads. */
let systemAccess: AccessHost | undefined;
function systemAccessHost(): AccessHost {
  if (!systemAccess) systemAccess = defaultAccessHost();
  return systemAccess;
}

/**
 * Throws, naming the file and the icacls fix, when the access list of `path` lets anyone in but the current
 * user, SYSTEM and Administrators (Windows, where the mode says nothing; PANT-3727). A list that cannot be read
 * throws too. A private verdict is kept for at most a minute, and only while the file's change time, size and
 * inode stay the same, so a secret read does not start PowerShell every time and a changed list is seen soon.
 */
function assertPrivateAccess(
  path: string,
  stat: { ctimeMs: number; size: number; ino: number },
  access: AccessHost,
  now: number = Date.now(),
): void {
  const stamp = `${stat.ctimeMs}:${stat.size}:${stat.ino}`;
  let seen = privateSeen.get(access);
  if (seen === undefined) {
    seen = new Map();
    privateSeen.set(access, seen);
  }
  const kept = seen.get(path);
  if (kept !== undefined && kept.stamp === stamp && now - kept.at < PRIVATE_VERDICT_MS) return;
  seen.delete(path);
  let verdict: ReturnType<typeof checkAccess>[number] | undefined;
  try {
    [verdict] = checkAccess([path], access);
  } catch (error) {
    throw new Error(`Refusing to read secrets from ${path}: ${(error as Error).message}.`);
  }
  if (verdict === undefined || !verdict.ok) {
    throw new Error(
      `Refusing to read secrets from ${path}: ${verdict?.why ?? 'Windows did not report who may open it'}. ` +
        `Run \`${icaclsFix(path, access.currentUserSid(), 'file')}\` and try again.`,
    );
  }
  seen.set(path, { stamp, at: now });
}

/**
 * Reads a whole file after checking, on the opened descriptor, that it is a regular file with a private
 * mode. With `noFollow`, a symlink at the path is refused. Returns undefined when the file is missing.
 */
export function readPrivateFile(
  path: string,
  opts: { noFollow?: boolean; access?: AccessHost; noFollowFlag?: number | undefined } = {},
): string | undefined {
  const access = opts.access ?? systemAccessHost();
  let fd: number;
  try {
    fd = opts.noFollow
      ? openNoFollow(
          path,
          constants.O_RDONLY,
          undefined,
          'noFollowFlag' in opts ? opts.noFollowFlag : constants.O_NOFOLLOW,
        )
      : openSync(path, constants.O_RDONLY);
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
    if (access.platform === 'win32') assertPrivateAccess(path, stat, access);
    else assertPrivateMode(path, stat.mode);
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

const QUOTED_PREFIX = '="';

/** True for a C0 or C1 control character, DEL and the Unicode line and paragraph separators. */
function isControl(code: number): boolean {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;
}

/** True when the value holds a control character or a surrogate with no partner (which UTF-8 cannot keep). */
function hasUnsafeCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (isControl(code)) return true;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) return true;
  }
  return false;
}

/** True when the plain `NAME=value` form would not read back as exactly `value`. */
function needsQuoting(value: string): boolean {
  return value !== value.trim() || value.startsWith(QUOTED_PREFIX) || hasUnsafeCharacter(value);
}

/** The text after `NAME=` for a value: the value itself, or `=` and a JSON string literal on one line. */
function encodeValue(value: string): string {
  if (!needsQuoting(value)) return value;
  // JSON.stringify escapes `"`, `\\`, the C0 controls and unpaired surrogates; the rest are escaped here.
  let literal = '';
  for (const ch of JSON.stringify(value)) {
    const code = ch.charCodeAt(0);
    literal += ch.length === 1 && isControl(code) ? `\\u${code.toString(16).padStart(4, '0')}` : ch;
  }
  return `=${literal}`;
}

/** The value held by the text after `NAME=`. Never throws: text that is not a quoted value is plain. */
function decodeValue(raw: string): string {
  if (raw.startsWith(QUOTED_PREFIX) && raw.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(raw.slice(1));
      if (typeof parsed === 'string') return parsed;
    } catch {
      // Not a quoted value. The parser's message may quote the text, so it is dropped.
    }
  }
  return raw;
}

/** The name and raw text of one `NAME=...` line, or undefined for a blank line, a comment or a line with no `=`. */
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
    if (entry !== undefined && entry[0] === name) found = decodeValue(entry[1]);
  }
  return found;
}

/** The text of a `_FILE` secret without its one trailing line break. */
export function stripTrailingNewline(text: string): string {
  return text.endsWith('\r\n') ? text.slice(0, -2) : text.endsWith('\n') ? text.slice(0, -1) : text;
}

export interface LocalSecretBackendOptions {
  /** The instance home; `secrets.env` lives directly under it. */
  home: string;
  /** The process environment, injected so tests and the engine never read `process` directly. */
  env: Readonly<Record<string, string | undefined>>;
  /** The platform and Windows commands for the privacy check, the machine's own by default. */
  access?: AccessHost;
  /** `constants.O_NOFOLLOW` by default; a test passes undefined to see a system without it (Windows). */
  noFollowFlag?: number | undefined;
}

/** The `SecretBackend` of `secrets.local`. */
export function createLocalSecretBackend(opts: LocalSecretBackendOptions): SecretBackend {
  const target = localSecretsPath(opts.home);

  const read = { access: opts.access, ...('noFollowFlag' in opts ? { noFollowFlag: opts.noFollowFlag } : {}) };
  const readEnvFile = (): string => readPrivateFile(target, { ...read, noFollow: true }) ?? '';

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
        const text = readPrivateFile(file, read);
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
        return [...kept, `${name}=${encodeValue(value)}`];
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
