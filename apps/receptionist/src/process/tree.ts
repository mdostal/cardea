// Stopping a child and everything it started (PANT-3724, docs/research/windows-install.md 1.3). On Linux and
// macOS a child started with `detached: true` leads its own process group, and a negative pid signals the whole
// group. Windows has no process groups Node can signal: `process.kill(-pid)` stops nothing there, so the tree is
// ended with `taskkill /T`, which walks the parent-child links instead.
import { spawnSync } from 'node:child_process';
import { win32 } from 'node:path';

export type TreeSignal = 'SIGTERM' | 'SIGKILL';

/** What `taskkill` answered: its exit status and what it printed. */
export interface TaskkillResult {
  status: number | null;
  output: string;
}

/** The parts of the machine stopping a tree touches; tests inject them. */
export interface TreeHost {
  platform: NodeJS.Platform;
  /** Signals the process group `pid` leads (POSIX). */
  killGroup(pid: number, signal: TreeSignal): void;
  /** Runs taskkill with `args` and waits for it (Windows). */
  taskkill(args: readonly string[]): TaskkillResult;
}

/** taskkill's status for "no such process": the tree is already gone. */
const TASKKILL_NOT_FOUND = 128;
const TASKKILL_TIMEOUT_MS = 10_000;

/** taskkill from the Windows system folder, never looked up on PATH. */
export function taskkillPath(env: NodeJS.ProcessEnv = process.env): string {
  return win32.join(env.SystemRoot ?? env.windir ?? 'C:\\Windows', 'System32', 'taskkill.exe');
}

export function defaultTreeHost(platform: NodeJS.Platform = process.platform): TreeHost {
  return {
    platform,
    killGroup: (pid, signal) => process.kill(-pid, signal),
    taskkill: (args) => {
      const run = spawnSync(taskkillPath(), [...args], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: TASKKILL_TIMEOUT_MS,
      });
      if (run.error !== undefined) return { status: null, output: run.error.message };
      return { status: run.status, output: `${run.stdout ?? ''}${run.stderr ?? ''}`.trim() };
    },
  };
}

/**
 * Options for spawning a child whose tree `signalTree` stops: its own process group on POSIX, and no console
 * window of its own on Windows (`windowsHide` does nothing elsewhere).
 */
export const TREE_SPAWN = { detached: true, windowsHide: true } as const;

/**
 * Sends `signal` to `pid` and every process under it. A tree already gone is fine. Throws when it could not be
 * signalled for another reason, so a stop never passes silently.
 *
 * On Windows, SIGTERM first asks politely (`taskkill /T`); a console program without a window refuses that, and
 * then the tree is ended at once (`/F`), as SIGKILL does. Windows gives such a program no way to clean up first.
 */
export function signalTree(pid: number, signal: TreeSignal, host: TreeHost = defaultTreeHost()): void {
  if (host.platform !== 'win32') {
    try {
      host.killGroup(pid, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
    return;
  }
  const args = ['/PID', String(pid), '/T'];
  if (signal === 'SIGTERM') {
    const polite = host.taskkill(args);
    if (polite.status === 0 || polite.status === TASKKILL_NOT_FOUND) return;
  }
  const forced = host.taskkill([...args, '/F']);
  if (forced.status === 0 || forced.status === TASKKILL_NOT_FOUND) return;
  throw new Error(
    `taskkill could not stop process ${pid} and the processes it started` +
      `${forced.status === null ? '' : ` (status ${forced.status})`}: ${forced.output || 'no output'}`,
  );
}
