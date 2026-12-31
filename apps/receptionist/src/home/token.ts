// The operator token (R0.5): 256 bits from the CSPRNG, kept in the install secrets.env and never
// printed or logged. `cardea token show` and `cardea token rotate` (F3a) use the functions below.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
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
import { OPERATION_SCOPES, type OperationScope } from '../operations/scopes.js';
import { type AccessHost, checkAccess, defaultAccessHost, makePrivate, openNoFollow } from './access.js';
import { readDoorKey, writeDoorKey } from './door-key.js';
import { syncToDisk } from './durable.js';
import { gitWorkTreeOf, openPrivate } from './guards.js';
import { readPrivateFile, withHomeLock, writePrivateFile } from './private-file.js';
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
      syncToDisk(fd);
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
export function writeHeaderFile(path: string, token: Secret, access: AccessHost = defaultAccessHost()): void {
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
  if (info !== undefined && !isOwnHeaderFile(target, info, access)) {
    throw new Error(
      `Refusing ${path}: a file Cardea did not write is already there; it was left unchanged. ` +
        'Name a new file, or remove this one first.',
    );
  }

  const line = `Authorization: Bearer ${token.reveal()}\n`;
  if (info === undefined) {
    const fd = openNoFollow(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try {
      try {
        // On Windows the new file has its folder's access list; it is made private before the token is in it.
        makePrivate(target, 'file', access);
        writeSync(fd, line);
        syncToDisk(fd);
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      rmSync(target, { force: true });
      throw error;
    }
    return;
  }
  const temp = join(dirname(target), `.${basename(target)}.${randomBytes(8).toString('hex')}.tmp`);
  const fd = openPrivate(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
  try {
    try {
      makePrivate(temp, 'file', access);
      writeSync(fd, line);
      syncToDisk(fd);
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

/**
 * A regular file, mode 0600, owned by this user, holding exactly one Authorization header line. On
 * Windows, owned by this user and open to no one but this user, SYSTEM and Administrators by its access
 * list (PANT-3727); a list that cannot be read means it is not Cardea's own. Elsewhere, where the owner
 * cannot be checked (no `process.getuid`), the file is not Cardea's own either.
 */
function isOwnHeaderFile(path: string, info: Stats, access: AccessHost): boolean {
  if (!info.isFile()) return false;
  if (access.platform === 'win32') {
    try {
      if (checkAccess([path], access, { requireOwner: true })[0]?.ok !== true) return false;
    } catch {
      return false;
    }
  } else {
    if ((info.mode & 0o777) !== 0o600) return false;
    if (typeof process.getuid !== 'function' || info.uid !== process.getuid()) return false;
  }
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

// ---------------------------------------------------------------------------------------------
// `ui` token records (ui-auth-session). A browser signed in with a pairing code holds one: its own
// id, scopes exactly `read`, `read_sensitive` and `write` (never `admin`), the receptionists chosen
// at pairing, a device label and an expiry. Only the token's SHA-256 digest is stored, in
// `<home>/ui-sessions.json` (mode 0600); the token itself is returned once, to the browser.

export const UI_SESSIONS_FILE = 'ui-sessions.json';

/** The scopes of every `ui` token. `admin` is never among them: approvals stay at the terminal (D41). */
export const UI_SCOPES = ['read', 'read_sensitive', 'write'] as const;
export type UiScope = (typeof UI_SCOPES)[number];

/** How long a `ui` token lasts: 12 hours, or 30 days when the browser asked to stay signed in. */
export const UI_SESSION_MS = 12 * 60 * 60 * 1000;
export const UI_REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;

/** A device label: printable, short, never a secret. */
export const UI_DEVICE_LABEL = /^[\x20-\x7e]{1,64}$/;

export interface UiSession {
  id: string;
  scopes: readonly UiScope[];
  receptionists: readonly string[];
  device: string;
  /** The browser said at sign-in that it runs as the installed app (s12-phone-pairing). Display only. */
  installed: boolean;
  /** Whether the session holds a push subscription; never the subscription itself. */
  push: boolean;
  /** `door`: opened by the shared page for several companies (door-sessions.ts), never by a browser of its own. */
  via: 'page' | 'door';
  createdAt: string;
  expiresAt: string;
}

/**
 * A browser's web push subscription (s12-push stores it). It lives inside its session record, so
 * revoking the session, or the session expiring and being dropped, deletes it in the same write.
 */
export interface UiPushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface UiSessionRecord extends Omit<UiSession, 'installed' | 'push' | 'via'> {
  tokenHash: string;
  installed?: boolean;
  push?: UiPushSubscription;
  via?: 'door';
  /** With `via: door`: the digest of the key it was opened with. */
  doorKey?: string;
}

const UI_SESSION_ID = /^ui_[0-9a-f]{16}$/;

function digest(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

function parseUiSessions(text: string | undefined): UiSessionRecord[] {
  if (text === undefined || text.trim() === '') return [];
  const data = JSON.parse(text) as { sessions?: unknown };
  if (!Array.isArray(data.sessions)) throw new Error(`${UI_SESSIONS_FILE} is not a session list.`);
  return data.sessions.filter(
    (s): s is UiSessionRecord =>
      typeof s === 'object' &&
      s !== null &&
      typeof (s as UiSessionRecord).id === 'string' &&
      UI_SESSION_ID.test((s as UiSessionRecord).id) &&
      typeof (s as UiSessionRecord).tokenHash === 'string' &&
      typeof (s as UiSessionRecord).expiresAt === 'string',
  );
}

function storeUiSessions(home: HomePath, sessions: readonly UiSessionRecord[]): void {
  writePrivateFile(home, UI_SESSIONS_FILE, `${JSON.stringify({ version: 1, sessions }, null, 2)}\n`);
}

/**
 * Which records count now: not expired, and one the shared page opened only while the key it was opened with is
 * still the one the home keeps. Taking that key away therefore ends them all at once.
 */
function liveNow(home: HomePath, now: Date): (session: UiSessionRecord) => boolean {
  let digestKept: string | undefined;
  let read = false;
  return (session) => {
    if (Date.parse(session.expiresAt) <= now.getTime()) return false;
    if (session.via !== 'door') return true;
    if (!read) digestKept = readDoorKey(home).digest;
    read = true;
    return digestKept !== undefined && session.doorKey === digestKept;
  };
}

/** A record without its secrets. */
export function uiSessionView({
  tokenHash: _hash,
  doorKey: _key,
  installed,
  push,
  via,
  ...session
}: UiSessionRecord): UiSession {
  return {
    ...session,
    scopes: [...UI_SCOPES],
    installed: installed === true,
    push: push !== undefined,
    via: via ?? 'page',
  };
}

/** A token as its record keeps it. */
export function uiTokenHash(token: string): string {
  return digest(token).toString('hex');
}

/** Changes the live records under the lock of their file: `sessions` replaces them, left out it writes nothing. */
export function changeUiSessions<T>(
  home: HomePath,
  now: Date,
  change: (live: UiSessionRecord[]) => { sessions?: UiSessionRecord[]; result: T },
): T {
  return withHomeLock(home, UI_SESSIONS_FILE, () => {
    const live = parseUiSessions(readPrivateFile(home, UI_SESSIONS_FILE)).filter(liveNow(home, now));
    const { sessions, result } = change(live);
    if (sessions !== undefined) storeUiSessions(home, sessions);
    return result;
  });
}

/**
 * Creates a `ui` token record and returns the token, once, with the record. Expired records are
 * dropped in the same write. The scopes are fixed here and are not an input.
 */
export function createUiSession(
  home: HomePath,
  input: { receptionists: readonly string[]; device: string; remember: boolean; installed?: boolean },
  now: Date = new Date(),
): { token: string; session: UiSession } {
  if (!UI_DEVICE_LABEL.test(input.device)) throw new Error('The device label must be 1 to 64 printable characters.');
  const token = randomBytes(32).toString('base64url');
  const record: UiSessionRecord = {
    id: `ui_${randomBytes(8).toString('hex')}`,
    tokenHash: uiTokenHash(token),
    scopes: [...UI_SCOPES],
    receptionists: [...input.receptionists],
    device: input.device,
    ...(input.installed === true ? { installed: true } : {}),
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + (input.remember ? UI_REMEMBER_MS : UI_SESSION_MS)).toISOString(),
  };
  withHomeLock(home, UI_SESSIONS_FILE, () => {
    const kept = parseUiSessions(readPrivateFile(home, UI_SESSIONS_FILE)).filter(liveNow(home, now));
    storeUiSessions(home, [...kept, record]);
  });
  return { token, session: uiSessionView(record) };
}

/** The signed-in browsers that have not expired, oldest first; never a token or its digest. */
export function listUiSessions(home: HomePath, now: Date = new Date()): UiSession[] {
  return parseUiSessions(readPrivateFile(home, UI_SESSIONS_FILE)).filter(liveNow(home, now)).map(uiSessionView);
}

/**
 * Adds `slug` to the receptionists the session `id` may reach: a browser that just set up a
 * receptionist goes on to its settings. An unknown id (another kind of token) changes nothing.
 */
export function extendUiSession(home: HomePath, id: string, slug: string): void {
  withHomeLock(home, UI_SESSIONS_FILE, () => {
    const sessions = parseUiSessions(readPrivateFile(home, UI_SESSIONS_FILE));
    const session = sessions.find((s) => s.id === id);
    if (session === undefined || session.receptionists.includes(slug)) return;
    session.receptionists = [...session.receptionists, slug];
    storeUiSessions(home, sessions);
  });
}

/**
 * After the session `id`, which reaches the whole install, made receptionists: it reaches all of `slugs`, and so does
 * every other session that reached all it did. The same person's second tab goes on seeing the whole install; one
 * paired for some receptionists still sees only those. `aside` counts for nobody (the setup helper).
 */
export function extendWholeSessions(home: HomePath, id: string, slugs: readonly string[], aside: string): void {
  withHomeLock(home, UI_SESSIONS_FILE, () => {
    const sessions = parseUiSessions(readPrivateFile(home, UI_SESSIONS_FILE));
    const own = sessions.find((s) => s.id === id);
    if (own === undefined) return;
    const before = slugs.filter((slug) => slug !== aside && own.receptionists.includes(slug));
    for (const session of sessions) {
      const whole =
        session.via === 'door' || (before.length > 0 && before.every((slug) => session.receptionists.includes(slug)));
      if (session === own || whole) session.receptionists = [...new Set([...session.receptionists, ...slugs])];
    }
    storeUiSessions(home, sessions);
  });
}

/**
 * After a receptionist was made, on whatever surface (PANT-3650): every session that reached all of `before` reaches
 * `made` too. One paired for some receptionists still sees only those. `aside` counts for nobody (the setup helper).
 */
export function extendWholeInstall(home: HomePath, before: readonly string[], made: string, aside: string): void {
  const whole = before.filter((slug) => slug !== aside);
  withHomeLock(home, UI_SESSIONS_FILE, () => {
    const sessions = parseUiSessions(readPrivateFile(home, UI_SESSIONS_FILE));
    const behind = sessions.filter(
      ({ receptionists, via }) =>
        !receptionists.includes(made) &&
        (via === 'door' || (whole.length > 0 && whole.every((slug) => receptionists.includes(slug)))),
    );
    if (behind.length === 0) return;
    for (const session of behind) session.receptionists = [...session.receptionists, made];
    storeUiSessions(home, sessions);
  });
}

/** Gives the session `id` every one of `slugs`; true when it lacked one. The caller decides whether it may (this computer). */
export function completeUiSession(home: HomePath, id: string, slugs: readonly string[]): boolean {
  return withHomeLock(home, UI_SESSIONS_FILE, () => {
    const sessions = parseUiSessions(readPrivateFile(home, UI_SESSIONS_FILE));
    const session = sessions.find((s) => s.id === id);
    if (session === undefined || slugs.every((slug) => session.receptionists.includes(slug))) return false;
    session.receptionists = [...new Set([...session.receptionists, ...slugs])];
    storeUiSessions(home, sessions);
    return true;
  });
}

/**
 * Removes the record `id`, and with it its push subscription, in one write; true when there was a
 * live one. Expired records are dropped in the same write. A running service refuses its token on
 * the next request. A device of the shared page stays out from then on: opening a session for it again is refused.
 */
export function revokeUiSession(home: HomePath, id: string, now: Date = new Date()): boolean {
  return withHomeLock(home, UI_SESSIONS_FILE, () => {
    const sessions = parseUiSessions(readPrivateFile(home, UI_SESSIONS_FILE));
    const live = sessions.filter(liveNow(home, now));
    const kept = live.filter((s) => s.id !== id);
    if (kept.length === sessions.length) return false;
    if (live.some((s) => s.id === id && s.via === 'door')) {
      const door = readDoorKey(home);
      const removed = [...door.removed, { device: id.replace(/^ui_/, 'dev_'), at: now.toISOString() }];
      writeDoorKey(home, { ...door, removed }, now);
    }
    storeUiSessions(home, kept);
    return kept.length < live.length;
  });
}

/**
 * Sets (or with `null` clears) the push subscription of the live session `id`; false when there is
 * no such session. Expired records, and their subscriptions, are dropped in the same write.
 */
export function setUiSessionPush(
  home: HomePath,
  id: string,
  subscription: UiPushSubscription | null,
  now: Date = new Date(),
): boolean {
  return withHomeLock(home, UI_SESSIONS_FILE, () => {
    const sessions = parseUiSessions(readPrivateFile(home, UI_SESSIONS_FILE));
    const kept = sessions.filter(liveNow(home, now));
    const session = kept.find((s) => s.id === id);
    if (session === undefined) {
      if (kept.length < sessions.length) storeUiSessions(home, kept);
      return false;
    }
    if (subscription === null) delete session.push;
    else session.push = { endpoint: subscription.endpoint, keys: { ...subscription.keys } };
    storeUiSessions(home, kept);
    return true;
  });
}

/** The push subscriptions of the live sessions; an expired session's subscription is never returned. */
export function uiPushSubscriptions(
  home: HomePath,
  now: Date = new Date(),
): Array<{ id: string; receptionists: readonly string[]; subscription: UiPushSubscription }> {
  return parseUiSessions(readPrivateFile(home, UI_SESSIONS_FILE))
    .filter(liveNow(home, now))
    .filter((s) => s.push !== undefined)
    .map((s) => ({ id: s.id, receptionists: [...s.receptionists], subscription: s.push as UiPushSubscription }));
}

/**
 * A resolver of presented `ui` tokens for the bearer check. Trust rule, as for the operator token:
 * nothing is cached past a change of the file. Every call looks at the file and reads it again when
 * its modification time, size or inode changed, so a revoke or a new session counts on the next
 * request without a restart. Digests are compared in constant time; an expired record never matches.
 */
export function createUiSessionReader(
  home: HomePath,
  clock: () => Date = () => new Date(),
): (presented: string) => Promise<UiSession | undefined> {
  const path = join(home, UI_SESSIONS_FILE);
  let last: { stamp: string; sessions: UiSessionRecord[] } | undefined;
  return async (presented) => {
    let sessions: UiSessionRecord[];
    try {
      const info = await stat(path, { bigint: true });
      const stamp = `${info.mtimeNs}:${info.size}:${info.ino}`;
      if (last?.stamp !== stamp) last = { stamp, sessions: parseUiSessions(await readFile(path, 'utf8')) };
      sessions = last.sessions;
    } catch {
      last = undefined;
      return undefined;
    }
    const wanted = digest(presented);
    const now = clock();
    let found: UiSessionRecord | undefined;
    for (const session of sessions) {
      const stored = Buffer.from(session.tokenHash, 'hex');
      if (stored.length === wanted.length && timingSafeEqual(stored, wanted)) found = session;
    }
    if (found !== undefined && !liveNow(home, now)(found)) found = undefined;
    return found === undefined ? undefined : uiSessionView(found);
  };
}

// ---------------------------------------------------------------------------------------------
// Token records (f6b-api-guards). Metadata lives in `<home>/tokens.json` (0600, no secret values);
// secret values live in `<home>/secrets.env` under reserved names (`CARDEA_TOKEN_<NAME>`).

export const TOKENS_FILE = 'tokens.json';

export interface TokenRecord {
  id: string;
  scopes: readonly OperationScope[];
  receptionists: 'all' | readonly string[];
}

export interface StoredTokenMetadata extends TokenRecord {
  name: string;
  created_at: string;
}

/** Reserved `secrets.env` key for a named extra token record (never the operator token). */
export function tokenSecretKey(name: string): string {
  const normalized = name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_');
  if (normalized === '' || normalized === 'OPERATOR') {
    throw new Error(`Invalid token record name ${JSON.stringify(name)}.`);
  }
  return `CARDEA_TOKEN_${normalized}`;
}

function parseTokenRecords(text: string | undefined): StoredTokenMetadata[] {
  if (text === undefined || text.trim() === '') return [];
  const data = JSON.parse(text) as { tokens?: unknown };
  if (!Array.isArray(data.tokens)) return [];
  return data.tokens.filter(
    (t): t is StoredTokenMetadata =>
      typeof t === 'object' &&
      t !== null &&
      typeof (t as StoredTokenMetadata).id === 'string' &&
      typeof (t as StoredTokenMetadata).name === 'string' &&
      Array.isArray((t as StoredTokenMetadata).scopes) &&
      ((t as StoredTokenMetadata).receptionists === 'all' || Array.isArray((t as StoredTokenMetadata).receptionists)) &&
      typeof (t as StoredTokenMetadata).created_at === 'string',
  );
}

function writeSecretValue(home: HomePath, key: string, token: string): void {
  const target = secretsPath(home);
  const existing = existsSync(target) ? readFileSync(target, 'utf8') : '';
  const kept = existing
    .split('\n')
    .filter((line, i, all) => !(i === all.length - 1 && line === '') && !isEntryOf(line, key));
  const text = [...kept, `${key}=${token}`].join('\n');
  const temp = join(home, `.${SECRETS_FILE}.${randomBytes(8).toString('hex')}.tmp`);
  const fd = openPrivate(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
  try {
    try {
      writeSync(fd, `${text}\n`);
      syncToDisk(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

function removeSecretValue(home: HomePath, key: string): boolean {
  const target = secretsPath(home);
  if (!existsSync(target)) return false;
  const existing = readFileSync(target, 'utf8');
  if (!parseEnv(existing).has(key)) return false;
  const kept = existing
    .split('\n')
    .filter((line, i, all) => !(i === all.length - 1 && line === '') && !isEntryOf(line, key));
  const text = kept.length === 0 ? '' : `${kept.join('\n')}\n`;
  const temp = join(home, `.${SECRETS_FILE}.${randomBytes(8).toString('hex')}.tmp`);
  const fd = openPrivate(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
  try {
    try {
      if (text !== '') writeSync(fd, text);
      syncToDisk(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  return true;
}

export type TokenScopeName = 'operator' | 'read' | 'mcp';

/**
 * Reads the secret for a named token record (such as `read` or `mcp`) from `<home>/secrets.env`
 * after confirming its metadata exists in `<home>/tokens.json`. Throws, naming the command to
 * create it, when the record is missing.
 */
export function readTokenRecord(home: HomePath, name: string): Secret {
  const records = parseTokenRecords(readPrivateFile(home, TOKENS_FILE));
  if (!records.some((t) => t.name === name)) {
    throw new Error(`No ${name} token in ${home}. Run \`cardea token rotate --scope ${name}\` to create one.`);
  }
  const target = secretsPath(home);
  const key = tokenSecretKey(name);
  const value = existsSync(target) ? parseEnv(readFileSync(target, 'utf8')).get(key) : undefined;
  if (value === undefined || value === '') {
    throw new Error(`No ${name} token in ${target}. Run \`cardea token rotate --scope ${name}\` to create one.`);
  }
  return Secret.of(value);
}

/**
 * Revokes a named token record (such as `mcp` or `read`) by removing its metadata from
 * `<home>/tokens.json` and its secret from `<home>/secrets.env`. Other records are untouched.
 * Returns true when a record was removed.
 */
export function revokeTokenRecord(home: HomePath, name: string): boolean {
  const key = tokenSecretKey(name);
  return withHomeLock(home, TOKENS_FILE, () => {
    const records = parseTokenRecords(readPrivateFile(home, TOKENS_FILE));
    const kept = records.filter((t) => t.name !== name);
    const removedMeta = kept.length !== records.length;
    if (removedMeta) {
      writePrivateFile(home, TOKENS_FILE, `${JSON.stringify({ version: 1, tokens: kept }, null, 2)}\n`);
    }
    const removedSecret = removeSecretValue(home, key);
    return removedMeta || removedSecret;
  });
}

/**
 * Creates or replaces the token for `scope`: `operator` rotates `CARDEA_OPERATOR_TOKEN`; `read`
 * creates/replaces the read-only token record (`scopes: ['read']`); `mcp` creates/replaces the
 * separate `mcp` token record (default `scopes: ['read']`). Rotating one never changes another.
 */
export function rotateScopedToken(
  home: HomePath,
  scope: TokenScopeName = 'operator',
  opts?: { scopes?: readonly OperationScope[]; receptionists?: 'all' | readonly string[] },
): { tokenId: string } {
  if (scope === 'operator') {
    return rotateToken(home, OPERATOR_TOKEN_KEY);
  }
  const scopes: readonly OperationScope[] = scope === 'read' ? ['read'] : (opts?.scopes ?? ['read']);
  const { record } = createTokenRecord(home, {
    name: scope,
    scopes,
    receptionists: opts?.receptionists ?? 'all',
  });
  return { tokenId: record.id };
}

/**
 * Creates or replaces a named token record (such as `read`): writes its metadata (no secret value)
 * to `<home>/tokens.json` (0600) and stores its 256-bit secret in `<home>/secrets.env` under a
 * reserved key.
 */
export function createTokenRecord(
  home: HomePath,
  input: { name: string; scopes: readonly OperationScope[]; receptionists?: 'all' | readonly string[] },
  now: Date = new Date(),
): { token: Secret; record: TokenRecord } {
  const key = tokenSecretKey(input.name);
  const raw = randomBytes(32).toString('base64url');
  const id = tokenIdOf(raw);
  const receptionists = input.receptionists ?? 'all';
  const entry: StoredTokenMetadata = {
    id,
    name: input.name,
    scopes: [...input.scopes],
    receptionists: receptionists === 'all' ? 'all' : [...receptionists],
    created_at: now.toISOString(),
  };
  withHomeLock(home, TOKENS_FILE, () => {
    writeSecretValue(home, key, raw);
    const kept = parseTokenRecords(readPrivateFile(home, TOKENS_FILE)).filter((t) => t.name !== input.name);
    writePrivateFile(home, TOKENS_FILE, `${JSON.stringify({ version: 1, tokens: [...kept, entry] }, null, 2)}\n`);
  });
  return {
    token: Secret.of(raw),
    record: { id: entry.id, scopes: entry.scopes, receptionists: entry.receptionists },
  };
}

/**
 * Resolves a presented bearer token against the operator token and any records in `<home>/tokens.json`.
 * Both `secrets.env` and `tokens.json` are re-read whenever their mtime, size or inode changes (B3.22).
 */
export function createTokenResolver(home: HomePath): (bearer: string) => Promise<TokenRecord | undefined> {
  const envFile = secretsPath(home);
  const metaFile = join(home, TOKENS_FILE);
  let lastEnv: { stamp: string; entries: Map<string, string> } | undefined;
  let lastMeta: { stamp: string; records: StoredTokenMetadata[] } | undefined;

  async function readEnvEntries(): Promise<Map<string, string>> {
    try {
      const info = await stat(envFile, { bigint: true });
      const stamp = `${info.mtimeNs}:${info.size}:${info.ino}`;
      if (lastEnv?.stamp !== stamp) {
        lastEnv = { stamp, entries: parseEnv(await readFile(envFile, 'utf8')) };
      }
      return lastEnv.entries;
    } catch {
      lastEnv = undefined;
      return new Map();
    }
  }

  async function readRecords(): Promise<StoredTokenMetadata[]> {
    try {
      const info = await stat(metaFile, { bigint: true });
      const stamp = `${info.mtimeNs}:${info.size}:${info.ino}`;
      if (lastMeta?.stamp !== stamp) {
        lastMeta = { stamp, records: parseTokenRecords(await readFile(metaFile, 'utf8')) };
      }
      return lastMeta.records;
    } catch {
      lastMeta = undefined;
      return [];
    }
  }

  return async (bearer: string) => {
    const entries = await readEnvEntries();
    const wanted = digest(bearer);
    const opToken = entries.get(OPERATOR_TOKEN_KEY);
    if (opToken !== undefined && opToken !== '' && timingSafeEqual(digest(opToken), wanted)) {
      return { id: tokenIdOf(opToken), scopes: [...OPERATION_SCOPES], receptionists: 'all' };
    }
    const records = await readRecords();
    let matched: TokenRecord | undefined;
    for (const rec of records) {
      const secret = entries.get(tokenSecretKey(rec.name));
      if (secret !== undefined && secret !== '' && timingSafeEqual(digest(secret), wanted)) {
        matched = { id: rec.id, scopes: rec.scopes, receptionists: rec.receptionists };
      }
    }
    return matched;
  };
}
