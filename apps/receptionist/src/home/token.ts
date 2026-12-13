// The operator token (R0.5): 256 bits from the CSPRNG, kept in the install secrets.env and never
// printed or logged. `cardea token show` and `cardea token rotate` (F3a) use the functions below.

import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  lstatSync,
  readFileSync,
  renameSync,
  rmSync,
  type Stats,
  writeSync,
} from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { Secret } from '@cardea/conversation';
import { gitWorkTreeOf, openPrivate } from './guards.js';
import type { HomePath } from './resolve.js';

export const OPERATOR_TOKEN_KEY = 'CARDEA_OPERATOR_TOKEN';
const SECRETS_FILE = 'secrets.env';

export function secretsPath(home: HomePath): string {
  return join(home, SECRETS_FILE);
}

/**
 * Generates the operator token and stores it as `CARDEA_OPERATOR_TOKEN` in `<home>/secrets.env`: the
 * file is written with O_EXCL and mode 0600 to a temp file inside the home, then renamed into place.
 * Other entries already in secrets.env are kept. Throws, without writing, when a token already exists.
 */
export function createOperatorToken(home: HomePath): void {
  storeToken(home, OPERATOR_TOKEN_KEY, 'create');
}

/**
 * Replaces the token record `key` (the operator token unless named) in `<home>/secrets.env` with a
 * fresh 256-bit token, through the same create-then-rename write as `createOperatorToken`, and
 * returns its id: `sha256:` and the first 12 hex digits of the token's digest, enough to tell two
 * tokens apart and nothing to rebuild one from. Every token record goes through this one function,
 * and the reader (`createTokenReader`) sees the new file on the next request, so a running service
 * refuses the old token without a restart. Throws, naming the fix, when there is no token to rotate.
 */
export function rotateToken(home: HomePath, key: string = OPERATOR_TOKEN_KEY): { tokenId: string } {
  return { tokenId: tokenIdOf(storeToken(home, key, 'replace')) };
}

/** The id of a token as `rotateToken` returns it; never the token itself. */
export function tokenIdOf(token: string): string {
  return `sha256:${createHash('sha256').update(token, 'utf8').digest('hex').slice(0, 12)}`;
}

/** Writes a new token for `key` and returns it; `create` refuses an existing record, `replace` a missing one. */
function storeToken(home: HomePath, key: string, mode: 'create' | 'replace'): string {
  const target = secretsPath(home);
  const existing = existsSync(target) ? readFileSync(target, 'utf8') : '';
  const has = parseEnv(existing).has(key);
  if (mode === 'create' && has) {
    throw new Error(
      `An operator token already exists in ${target}; it was left unchanged. Rotate it instead of creating a new one.`,
    );
  }
  if (mode === 'replace' && !has) {
    throw new Error(`No token ${key} in ${target} to rotate. Run \`cardea init\` to create one.`);
  }

  const token = randomBytes(32).toString('base64url');
  const kept = existing
    .split('\n')
    .filter((line, i, all) => !(i === all.length - 1 && line === '') && !isEntryOf(line, key));
  const text = [...kept, `${key}=${token}`].join('\n');
  const temp = join(home, `.${SECRETS_FILE}.${randomBytes(8).toString('hex')}.tmp`);
  const fd = openPrivate(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
  try {
    try {
      writeSync(fd, `${text}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  return token;
}

function isEntryOf(line: string, key: string): boolean {
  const trimmed = line.trim();
  return !trimmed.startsWith('#') && trimmed.indexOf('=') > 0 && trimmed.slice(0, trimmed.indexOf('=')) === key;
}

const HEADER_LINE = /^Authorization: Bearer [A-Za-z0-9_-]+\n$/;

/**
 * Writes `Authorization: Bearer <token>` as the one line of the file at `path`, mode 0600, for
 * `curl -H @<path>`. Trust rule: the token never lands where it could be committed or redirected,
 * so this refuses a path that is a symlink, a path whose real location is inside a git work tree,
 * and an existing file that is not a header file Cardea wrote (a private, one-line Authorization
 * header owned by this user). A new file is created with O_EXCL and O_NOFOLLOW; an earlier header
 * file is replaced by a private temp file renamed over it. Messages name the path, never the token.
 */
export function writeHeaderFile(path: string, token: Secret): void {
  const target = resolve(path);
  const info = lstatOrUndefined(target);
  if (info?.isSymbolicLink()) {
    throw new Error(`Refusing ${path}: it is a symlink. Name a plain file outside any git repository.`);
  }
  const workTree = gitWorkTreeOf(target);
  if (workTree !== undefined) {
    throw new Error(
      `Refusing ${path}: it is inside the git work tree ${workTree}, where it could be committed. ` +
        'Name a file outside any git repository, for example under your home directory.',
    );
  }
  if (info !== undefined && !isOwnHeaderFile(target, info)) {
    throw new Error(
      `Refusing ${path}: a file Cardea did not write is already there; it was left unchanged. ` +
        'Name a new file, or remove this one first.',
    );
  }

  const line = `Authorization: Bearer ${token.reveal()}\n`;
  if (info === undefined) {
    const fd = openPrivate(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW);
    try {
      writeSync(fd, line);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return;
  }
  const temp = join(dirname(target), `.${basename(target)}.${randomBytes(8).toString('hex')}.tmp`);
  const fd = openPrivate(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
  try {
    try {
      writeSync(fd, line);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

function lstatOrUndefined(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** A regular file, mode 0600, owned by this user, holding exactly one Authorization header line. */
function isOwnHeaderFile(path: string, info: Stats): boolean {
  if (!info.isFile() || (info.mode & 0o777) !== 0o600) return false;
  if (typeof process.getuid === 'function' && info.uid !== process.getuid()) return false;
  if (info.size > 4096) return false;
  return HEADER_LINE.test(readFileSync(path, 'utf8'));
}

/** The operator token from `<home>/secrets.env`. Throws, naming the file, when there is none. */
export function readOperatorToken(home: HomePath): Secret {
  const target = secretsPath(home);
  const value = existsSync(target) ? parseEnv(readFileSync(target, 'utf8')).get(OPERATOR_TOKEN_KEY) : undefined;
  if (value === undefined || value === '') {
    throw new Error(`No operator token in ${target}. Run \`cardea init\` to create one.`);
  }
  return Secret.of(value);
}

/**
 * A reader of the operator token in the secrets file at `tokenFilePath`, for the bearer check.
 * Trust rule: the token is never cached for the life of the process. Every call looks at the file,
 * and the file is read again whenever its modification time (or its size or inode, which a
 * replace-by-rename changes) differs from the last read, so a rotated token is the one the next
 * request is checked against and the old one stops working. A missing file or token throws, and
 * the failure is not remembered. The message names the file and never the token.
 */
export function createTokenReader(tokenFilePath: string, key: string = OPERATOR_TOKEN_KEY): () => Promise<string> {
  let last: { stamp: string; token: string } | undefined;
  return async () => {
    let stamp: string;
    let text: string;
    try {
      const info = await stat(tokenFilePath, { bigint: true });
      stamp = `${info.mtimeNs}:${info.size}:${info.ino}`;
      if (last?.stamp === stamp) return last.token;
      text = await readFile(tokenFilePath, 'utf8');
    } catch {
      last = undefined;
      throw new Error(`The operator token file ${tokenFilePath} could not be read. Run \`cardea init\` to create one.`);
    }
    const token = parseEnv(text).get(key);
    if (token === undefined || token === '') {
      last = undefined;
      throw new Error(`No operator token in ${tokenFilePath}. Run \`cardea init\` to create one.`);
    }
    last = { stamp, token };
    return token;
  };
}

function parseEnv(text: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) entries.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
  }
  return entries;
}
