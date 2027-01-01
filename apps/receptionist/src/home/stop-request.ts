// Asking the service of a home to stop, on Windows (PANT-3724). Windows delivers no SIGTERM: `process.kill(pid,
// 'SIGTERM')` there ends the process at once, so the service would never close its listeners, calls and child
// processes. `cardea stop` instead writes a private file in the home naming the running service's process id; the
// service, on Windows only, looks for it once a second and closes exactly as it does on SIGTERM elsewhere. The
// file holds a process id and nothing else.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { FIRST_SERVICE_UNIT, macAgent, stopByHand } from '../service-manager/index.js';
import { readPrivateFile, writePrivateFile } from './private-file.js';
import type { HomePath } from './resolve.js';
import { runningService } from './run-file.js';

export const STOP_REQUEST_FILE = 'stop-request.json';

const requestSchema = z.object({ pid: z.number().int().positive() });

export function writeStopRequest(home: HomePath, pid: number): void {
  writePrivateFile(home, STOP_REQUEST_FILE, `${JSON.stringify(requestSchema.parse({ pid }))}\n`);
}

/** The process id the request in the home names, or undefined when there is none or it cannot be read. */
function requestedPid(home: HomePath): number | undefined {
  try {
    const text = readPrivateFile(home, STOP_REQUEST_FILE);
    return text === undefined ? undefined : requestSchema.parse(JSON.parse(text)).pid;
  } catch {
    return undefined;
  }
}

function removeStopRequest(home: HomePath): void {
  try {
    rmSync(join(home, STOP_REQUEST_FILE), { force: true });
  } catch {
    // A home that is gone has no request to delete.
  }
}

export interface StopWatch {
  platform: NodeJS.Platform;
  /** The service's own process id; a request naming another process is not for it. */
  pid: number;
  onStop(): void;
  intervalMs?: number;
}

/**
 * On Windows, calls `onStop` once a stop request naming `pid` appears in the home, and returns the function that
 * stops looking. Elsewhere it does nothing and returns undefined: the service stops on SIGTERM there, as before.
 * A request left by an earlier service (another process id) is deleted when the watch starts.
 */
export function stopOnRequest(home: HomePath, watch: StopWatch): (() => void) | undefined {
  if (watch.platform !== 'win32') return undefined;
  const left = requestedPid(home);
  if (left !== undefined && left !== watch.pid) removeStopRequest(home);
  const timer = setInterval(() => {
    if (requestedPid(home) !== watch.pid) return;
    clearInterval(timer);
    removeStopRequest(home);
    watch.onStop();
  }, watch.intervalMs ?? 1000);
  // Looking for the request never keeps the process alive on its own.
  timer.unref();
  return () => clearInterval(timer);
}

export interface StopRequest {
  platform: NodeJS.Platform;
  /** How long to wait for the service to close before saying it did not. */
  limitMs?: number;
  pollMs?: number;
  sleep?(ms: number): Promise<void>;
  now?(): number;
}

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What `cardea stop` says on a computer where the service stops on a signal; it never pretends to have stopped it. */
export function stopElsewhereMessage(platform: NodeJS.Platform): string {
  const how =
    platform === 'darwin'
      ? `press Ctrl+C in the window it runs in, or, when it runs as a launchd agent, run \`${macAgent.stopByHand()}\``
      : `press Ctrl+C in the window it runs in, or, when it runs as a systemd user service, run \`${stopByHand(FIRST_SERVICE_UNIT)}\``;
  return `cardea stop is for Windows. On this computer Cardea stops on a signal: ${how}.`;
}

/**
 * `cardea stop`: asks the service of `home` to stop and waits until it has. Refuses with a plain message on a
 * computer that is not Windows, and when no service runs on the home.
 */
export async function requestStop(home: HomePath, request: StopRequest): Promise<string> {
  if (request.platform !== 'win32') throw new Error(stopElsewhereMessage(request.platform));
  const service = runningService(home);
  if (service === undefined) throw new Error('No Cardea service is running on this home, so there is nothing to stop.');
  writeStopRequest(home, service.pid);
  const sleep = request.sleep ?? sleepFor;
  const now = request.now ?? Date.now;
  const limit = request.limitMs ?? 30_000;
  const started = now();
  while (runningService(home)?.pid === service.pid) {
    if (now() - started >= limit) {
      throw new Error(
        `Cardea (process ${service.pid}) was asked to stop but is still running after ${Math.round(limit / 1000)} seconds. ` +
          'It stops once its calls are closed; run cardea stop again, or end it in Task Manager.',
      );
    }
    await sleep(request.pollMs ?? 250);
  }
  return 'Cardea stopped.\n';
}
