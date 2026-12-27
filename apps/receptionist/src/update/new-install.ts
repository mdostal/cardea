// A running Cardea picks up the program scripts/install put in its place (PANT-3605). The installer
// swaps the program folder under a running service and writes a stamp into the new one; the service
// reads the stamp every few seconds, and once it changed it restarts on the new code, but never while a
// call is live or a meeting is being joined or held. While it waits, `restart-pending.json` in the home
// says why, and the page shows it (`update.pending`).
//
// A checkout with a `.git` folder is never watched: a developer's own build is restarted by the
// developer. An update by `cardea update apply` stops the service before it swaps, so it never races this.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { readPrivateFile, writePrivateFile } from '../home/private-file.js';
import type { HomePath } from '../home/resolve.js';
import { runningService } from '../home/run-file.js';

/** The file scripts/install writes into each program it builds: when and what it installed. */
export const INSTALL_STAMP = '.cardea-install';
/** The file in the home that says a newer program waits for the running service to restart. */
export const RESTART_FILE = 'restart-pending.json';
/** How often the running service looks at the program folder. */
export const WATCH_MS = 5_000;

/** The program folder this code runs from: src/update and dist/update both sit four levels below it. */
export function programRoot(): string {
  return fileURLToPath(new URL('../../../../', import.meta.url));
}

/** The stamp of the program in `root` now; undefined when there is none. */
export function readStamp(root: string): string | undefined {
  try {
    return readFileSync(join(root, INSTALL_STAMP), 'utf8').trim();
  } catch {
    return undefined;
  }
}

/** The version of the program in `root` now, read from disk (the running one may differ). */
export function installedVersion(root: string): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(root, 'apps', 'receptionist', 'package.json'), 'utf8')) as {
      version?: unknown;
    };
    return typeof manifest.version === 'string' ? manifest.version : undefined;
  } catch {
    return undefined;
  }
}

const pendingSchema = z.strictObject({
  pid: z.number().int().positive(),
  running: z.string(),
  installed: z.string(),
  since: z.string(),
  /** Why it has not restarted yet; absent while it restarts. */
  reason: z.string().optional(),
});
export type RestartPending = z.infer<typeof pendingSchema>;

/** What the running service of `home` waits for, if anything; a file left by a service that is gone is ignored. */
export function readRestartPending(home: HomePath): RestartPending | undefined {
  let text: string | undefined;
  try {
    text = readPrivateFile(home, RESTART_FILE);
  } catch {
    return undefined;
  }
  if (text === undefined) return undefined;
  let pending: RestartPending;
  try {
    pending = pendingSchema.parse(JSON.parse(text));
  } catch {
    return undefined;
  }
  return runningService(home)?.pid === pending.pid ? pending : undefined;
}

function clearPending(home: HomePath, pid: number): void {
  try {
    const text = readPrivateFile(home, RESTART_FILE);
    if (text !== undefined && (JSON.parse(text) as { pid?: unknown }).pid === pid) {
      rmSync(join(home, RESTART_FILE), { force: true });
    }
  } catch {
    // A file that cannot be read is not this process's.
  }
}

/** What is live in the running service now. */
export interface LiveNow {
  calls: number;
  meetings: number;
}

export interface WatchOptions {
  home: HomePath;
  /** The version this process runs. */
  running: string;
  /** Default: the folder this code runs from. */
  root?: string;
  live(): Promise<LiveNow>;
  /** Restarts the process on the new program; called once. */
  restart(): Promise<void>;
  warn(message: string, error?: unknown): void;
  intervalMs?: number;
  pid?: number;
  now?: () => number;
}

export type CheckResult = 'same' | 'waiting' | 'restarting';

export interface InstallWatch {
  /** Looks once; the timer does it every `intervalMs`. */
  check(): Promise<CheckResult>;
  stop(): void;
}

/** Why a restart now would interrupt something, or undefined when nothing is live. */
export function busyReason(live: LiveNow): string | undefined {
  if (live.calls > 0) return `${live.calls} call${live.calls === 1 ? ' is' : 's are'} live`;
  if (live.meetings > 0) return `${live.meetings === 1 ? 'a meeting is' : `${live.meetings} meetings are`} in progress`;
  return undefined;
}

/** Watches the program folder; undefined for a checkout with `.git`, which is never restarted by itself. */
export function watchNewInstall(opts: WatchOptions): InstallWatch | undefined {
  const root = opts.root ?? programRoot();
  if (existsSync(join(root, '.git'))) return undefined;
  const pid = opts.pid ?? process.pid;
  const now = opts.now ?? Date.now;
  const started = readStamp(root);
  let since: string | undefined;
  let restarting = false;
  let checking: Promise<CheckResult> | undefined;

  const write = (installed: string, reason?: string) => {
    since ??= new Date(now()).toISOString();
    const body: RestartPending = { pid, running: opts.running, installed, since, ...(reason ? { reason } : {}) };
    try {
      writePrivateFile(opts.home, RESTART_FILE, `${JSON.stringify(body)}\n`);
    } catch (error) {
      opts.warn('the restart notice could not be written', error);
    }
  };

  async function look(): Promise<CheckResult> {
    if (restarting) return 'restarting';
    const stamp = readStamp(root);
    // No stamp now: the swap is half done, or a build without one; nothing to restart on.
    if (stamp === undefined || stamp === started) return 'same';
    const installed = installedVersion(root) ?? 'a new version';
    let reason: string | undefined;
    try {
      reason = busyReason(await opts.live());
    } catch (error) {
      reason = 'what is live could not be read';
      opts.warn('a restart on the new program waits: what is live could not be read', error);
    }
    if (reason !== undefined) {
      write(installed, reason);
      return 'waiting';
    }
    restarting = true;
    write(installed);
    try {
      await opts.restart();
    } catch (error) {
      restarting = false;
      opts.warn('the restart on the new program failed; it is tried again', error);
      write(installed, 'the restart failed; it is tried again');
      return 'waiting';
    }
    return 'restarting';
  }

  const check = () => {
    checking ??= look().finally(() => {
      checking = undefined;
    });
    return checking;
  };
  const timer = setInterval(() => void check(), opts.intervalMs ?? WATCH_MS);
  timer.unref();
  return {
    check,
    stop() {
      clearInterval(timer);
      clearPending(opts.home, pid);
    },
  };
}
