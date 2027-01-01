// Small private files in the instance home (ui-auth-session): the browser session records and the
// pending pairing code. Each is written whole to a 0600 temp file in the home and renamed into place,
// and every read-modify-write runs under a lock file, so the service and a CLI command changing the
// same file at once cannot lose each other's change.
import { randomBytes } from 'node:crypto';
import { closeSync, constants, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { syncToDisk } from './durable.js';
import { openPrivate } from './guards.js';
import type { HomePath } from './resolve.js';

/** A lock older than this was left by a process that died holding it. */
const STALE_LOCK_MS = 10_000;
const LOCK_WAIT_MS = 2_000;
const LOCK_POLL_MS = 10;

/** Writes `text` to `<home>/<name>` through a private temp file renamed over it. */
export function writePrivateFile(home: HomePath, name: string, text: string): void {
  const target = join(home, name);
  const temp = join(home, `.${name}.${randomBytes(8).toString('hex')}.tmp`);
  const fd = openPrivate(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
  try {
    try {
      writeSync(fd, text);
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

/** The text of `<home>/<name>`, or undefined when there is no such file. */
export function readPrivateFile(home: HomePath, name: string): string | undefined {
  try {
    return readFileSync(join(home, name), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Runs `fn` holding `<home>/.<name>.lock`; throws, naming the file, when another holder does not let go. */
export function withHomeLock<T>(home: HomePath, name: string, fn: () => T): T {
  const lock = join(home, `.${name}.lock`);
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      closeSync(openPrivate(lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS) rmSync(lock, { force: true });
      } catch {
        // Removed by its holder meanwhile; try again.
      }
      if (Date.now() > deadline) throw new Error(`${lock} is held by another Cardea process; try again.`);
      sleep(LOCK_POLL_MS);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { force: true });
  }
}
