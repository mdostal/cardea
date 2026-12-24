// The one-time pairing code (ui-auth-session, UI.28, UI.29). `cardea ui pair` creates it at a
// terminal; the browser posts it once to `POST /api/v1/ui/session` and gets a `ui` token back.
// Trust rules: eight characters from an alphabet with no look-alikes, drawn with `node:crypto`; only
// the SHA-256 digest is stored, in `<home>/ui-pairing.json` (mode 0600); it lasts five minutes and is
// used once; a new `ui pair` replaces an unused code; five wrong attempts in a minute lock pairing for
// the rest of that minute and leave an audit row.
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { readPrivateFile, withHomeLock, writePrivateFile } from '../../home/private-file.js';
import type { HomePath } from '../../home/resolve.js';

export const PAIRING_FILE = 'ui-pairing.json';

/** No 0/O, 1/I/L, so a code read off a terminal is typed right the first time. */
export const PAIRING_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const PAIRING_LENGTH = 8;
export const PAIRING_TTL_MS = 5 * 60 * 1000;

export const MAX_WRONG_ATTEMPTS = 5;
export const ATTEMPT_WINDOW_MS = 60 * 1000;

export interface PendingPairing {
  receptionists: readonly string[];
  /** The label `ui pair --name` gave; the browser's own label wins when it sends one. */
  name: string | null;
  /**
   * `ui pair --whole-install` (S13.19): the browser may run install-wide operations, such as the
   * desk backlog, as an install-wide token can. Absent means no: a browser never gets it by default.
   */
  install?: boolean;
}

interface PairingRecord extends PendingPairing {
  hash: string;
  createdAt: string;
  expiresAt: string;
}

/** Upper case, spaces and dashes dropped: `abcd-efgh` and `ABCDEFGH` are the same code. */
export function normaliseCode(code: string): string {
  return code.toUpperCase().replace(/[\s-]/g, '');
}

function hashOf(code: string): string {
  return createHash('sha256').update(normaliseCode(code), 'utf8').digest('hex');
}

/** How the terminal shows a code: two groups of four. */
export function formatCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/**
 * Creates a pairing code for `pending`, stores its digest and returns the code. This is the only
 * place the code exists in clear; the caller prints it once and keeps it nowhere.
 */
export function createPairing(home: HomePath, pending: PendingPairing, now: Date = new Date()): string {
  let code = '';
  for (let i = 0; i < PAIRING_LENGTH; i++) code += PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)];
  const record: PairingRecord = {
    hash: hashOf(code),
    receptionists: [...pending.receptionists],
    name: pending.name,
    ...(pending.install === true ? { install: true } : {}),
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + PAIRING_TTL_MS).toISOString(),
  };
  withHomeLock(home, PAIRING_FILE, () => writePrivateFile(home, PAIRING_FILE, `${JSON.stringify(record)}\n`));
  return code;
}

function readPairing(home: HomePath): PairingRecord | undefined {
  try {
    const text = readPrivateFile(home, PAIRING_FILE);
    if (text === undefined) return undefined;
    const record = JSON.parse(text) as Partial<PairingRecord>;
    if (typeof record.hash !== 'string' || typeof record.expiresAt !== 'string' || !Array.isArray(record.receptionists))
      return undefined;
    return record as PairingRecord;
  } catch {
    return undefined;
  }
}

/**
 * Takes the pending pairing when `code` matches it and it has not expired, and removes it in the
 * same locked step, so it can be used once. Undefined for a wrong, used or expired code alike.
 */
export function redeemPairing(home: HomePath, code: string, now: Date = new Date()): PendingPairing | undefined {
  return withHomeLock(home, PAIRING_FILE, () => {
    const record = readPairing(home);
    if (record === undefined) return undefined;
    const presented = Buffer.from(hashOf(code), 'hex');
    const stored = Buffer.from(record.hash, 'hex');
    const matches = stored.length === presented.length && timingSafeEqual(stored, presented);
    const live = Date.parse(record.expiresAt) > now.getTime();
    if (!live) rmSync(join(home, PAIRING_FILE), { force: true });
    if (!matches || !live) return undefined;
    rmSync(join(home, PAIRING_FILE), { force: true });
    return {
      receptionists: [...record.receptionists],
      name: typeof record.name === 'string' ? record.name : null,
      ...(record.install === true ? { install: true } : {}),
    };
  });
}

/**
 * Counts wrong codes for the session route. Five in a minute lock pairing until that minute has
 * passed since the first of them; while locked even the right code is refused. `onLock` runs once
 * per lock (the audit row). Held in the service's memory: a restart clears it, and so does the code
 * expiring within five minutes.
 */
export function createAttemptLimiter(opts: { onLock(): Promise<void> | void; clock?: () => number }) {
  const clock = opts.clock ?? Date.now;
  let wrong: number[] = [];
  let lockedUntil = 0;
  return {
    /** True while pairing is locked. */
    locked(): boolean {
      return clock() < lockedUntil;
    },
    /** Records a wrong code; resolves once a lock it caused has been recorded. */
    async failed(): Promise<void> {
      const now = clock();
      wrong = [...wrong.filter((t) => now - t < ATTEMPT_WINDOW_MS), now];
      if (wrong.length >= MAX_WRONG_ATTEMPTS && now >= lockedUntil) {
        lockedUntil = (wrong[0] ?? now) + ATTEMPT_WINDOW_MS;
        wrong = [];
        await opts.onLock();
      }
    },
  };
}

export type AttemptLimiter = ReturnType<typeof createAttemptLimiter>;
