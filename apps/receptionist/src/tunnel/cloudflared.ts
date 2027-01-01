// The cloudflared quick-tunnel supervisor. `cloudflared tunnel --no-autoupdate --url http://<host>:<port>`
// needs no account; it logs `https://<random words>.trycloudflare.com` once the tunnel exists (verified
// against 2026.12.0, see pins.ts). The address is new on every process start, so a crash is followed by a
// restart with capped exponential backoff and the new address is reported through onUrlChange.
//
// The child runs in its own process group (stop ends the whole group) with a minimal environment: no
// variable of the parent reaches it, and HOME points at a directory of Cardea's own so the operator's
// .cloudflared directory (configuration and credentials) is never picked up.

import { type ChildProcess, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { signalTree, TREE_SPAWN, type TreeHost, type TreeSignal } from '../process/tree.js';
import {
  type LocalAddress,
  OWN_ADDRESS_ALTERNATIVE,
  TunnelError,
  type TunnelHandle,
  type TunnelProvider,
  type UrlChangeListener,
} from './port.js';

/** The quick-tunnel address in cloudflared's log; `api.trycloudflare.com` is the service, not a tunnel. */
const QUICK_TUNNEL_URL = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com(?![\w.-])/;

export const DEFAULT_READY_TIMEOUT_MS = 30_000;
export const DEFAULT_BACKOFF = { initialMs: 1_000, maxMs: 30_000 } as const;
const DEFAULT_STOP_GRACE_MS = 5_000;
const CHILD_PATH = '/usr/bin:/bin';

export type CloudflaredEvent =
  | { type: 'ready'; publicUrl: string }
  | { type: 'exited'; code: number | null; signal: NodeJS.Signals | null }
  | { type: 'restart_scheduled'; attempt: number; delayMs: number };

export interface CloudflaredOptions {
  /** The cloudflared executable (from ensureBinary). */
  binary: string;
  /** Arguments placed before the cloudflared arguments; tests run a fake script through node with it. */
  prefixArgs?: readonly string[];
  /** HOME for the child: a directory of Cardea's own, e.g. `<home>/tools/cloudflared/run`. */
  workDir: string;
  /** How long one process may take to print its address. Default 30 s. */
  readyTimeoutMs?: number;
  /** Restart delays: initialMs, doubled per failed attempt, never above maxMs. */
  backoff?: { initialMs: number; maxMs: number };
  stopGraceMs?: number;
  onEvent?: (event: CloudflaredEvent) => void;
  /** How the child's tree is stopped; tests inject the platform. */
  tree?: TreeHost;
}

/** The cloudflared arguments for a quick tunnel to the local listener. */
export function quickTunnelArgs(local: LocalAddress): string[] {
  const host = local.host.includes(':') ? `[${local.host}]` : local.host;
  return ['tunnel', '--no-autoupdate', '--url', `http://${host}:${local.port}`];
}

/** The whole environment the child gets. Nothing is copied from the parent. */
export function childEnvironment(workDir: string): Record<string, string> {
  return { HOME: workDir, PATH: CHILD_PATH, NO_AUTOUPDATE: 'true' };
}

/** The capped exponential delay before restart attempt `attempt` (0-based). */
export function backoffDelay(attempt: number, backoff: { initialMs: number; maxMs: number }): number {
  return Math.min(backoff.maxMs, backoff.initialMs * 2 ** Math.min(attempt, 30));
}

export function cloudflaredProvider(options: CloudflaredOptions): TunnelProvider {
  return { id: 'cloudflared', start: (local, signal) => startSupervised(options, local, signal) };
}

interface Exit {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: string;
}

interface Run {
  child: ChildProcess;
  /** Resolves with the first address printed, or undefined when the process ended first. */
  url: Promise<string | undefined>;
  exit: Promise<Exit>;
}

function spawnRun(options: CloudflaredOptions, local: LocalAddress): Run {
  const child = spawn(options.binary, [...(options.prefixArgs ?? []), ...quickTunnelArgs(local)], {
    env: childEnvironment(options.workDir),
    cwd: options.workDir,
    ...TREE_SPAWN,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exit = new Promise<Exit>((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
    child.once('error', (error) => resolve({ code: null, signal: null, error: error.message }));
  });
  const url = new Promise<string | undefined>((resolve) => {
    for (const stream of [child.stdout, child.stderr]) {
      if (stream === null) continue;
      createInterface({ input: stream }).on('line', (line) => {
        const match = QUICK_TUNNEL_URL.exec(line);
        if (match !== null) resolve(match[0]);
      });
    }
    void exit.then(() => resolve(undefined));
  });
  return { child, url, exit };
}

function describeExit(exit: Exit): string {
  if (exit.error !== undefined) return `it could not be started (${exit.error})`;
  if (exit.signal !== null) return `it was ended by ${exit.signal}`;
  return `it exited with code ${exit.code}`;
}

/** Waits `ms`, or less when `signal` aborts. Resolves true when the full time passed. */
function delay(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function endGroup(run: Run, graceMs: number, tree?: TreeHost): Promise<void> {
  const { child } = run;
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  // The whole tree the detached child leads: its process group, or taskkill /T on Windows.
  const signalGroup = (signal: TreeSignal) => signalTree(child.pid as number, signal, tree);
  signalGroup('SIGTERM');
  const timer = new AbortController();
  const ended = await Promise.race([run.exit.then(() => true), delay(graceMs, timer.signal).then(() => false)]);
  timer.abort();
  if (!ended) {
    signalGroup('SIGKILL');
    await run.exit;
  }
}

async function startSupervised(
  options: CloudflaredOptions,
  local: LocalAddress,
  signal?: AbortSignal,
): Promise<TunnelHandle> {
  const readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
  const backoff = options.backoff ?? DEFAULT_BACKOFF;
  const graceMs = options.stopGraceMs ?? DEFAULT_STOP_GRACE_MS;
  const emit = (event: CloudflaredEvent) => options.onEvent?.(event);
  const stopping = new AbortController();
  if (signal?.aborted) stopping.abort();
  signal?.addEventListener('abort', () => stopping.abort(), { once: true });
  const listeners: UrlChangeListener[] = [];
  let current: Run | undefined;
  let publicUrl = '';
  let stopped: Promise<void> | undefined;

  // One process until it prints its address, the time runs out, or stop is called.
  const attempt = async (deadline: number): Promise<{ run: Run; url?: string; exit?: Exit }> => {
    const run = spawnRun(options, local);
    current = run;
    const timer = new AbortController();
    const outcome = await Promise.race([
      run.url.then((url) => ({ url })),
      delay(Math.max(0, deadline - Date.now()), AbortSignal.any([timer.signal, stopping.signal])).then(() => ({
        url: undefined,
      })),
    ]);
    timer.abort();
    if (outcome.url !== undefined && !stopping.signal.aborted) return { run, url: outcome.url };
    const exited = run.child.exitCode !== null || run.child.signalCode !== null;
    const exit = exited ? await run.exit : undefined;
    await endGroup(run, graceMs, options.tree);
    return exit === undefined ? { run } : { run, exit };
  };

  const watch = (run: Run) => {
    void run.exit.then(async (exit) => {
      if (stopping.signal.aborted || current !== run) return;
      emit({ type: 'exited', code: exit.code, signal: exit.signal });
      await restart();
    });
  };

  const restart = async () => {
    for (let n = 0; !stopping.signal.aborted; n++) {
      const delayMs = backoffDelay(n, backoff);
      emit({ type: 'restart_scheduled', attempt: n + 1, delayMs });
      if (!(await delay(delayMs, stopping.signal))) return;
      const result = await attempt(Date.now() + readyTimeoutMs);
      if (result.url === undefined) continue;
      watch(result.run);
      emit({ type: 'ready', publicUrl: result.url });
      if (result.url !== publicUrl) {
        publicUrl = result.url;
        for (const listener of listeners) listener(publicUrl);
      }
      return;
    }
  };

  // The first start: early exits are retried with backoff inside the same ready timeout.
  const deadline = Date.now() + readyTimeoutMs;
  let lastExit: Exit | undefined;
  for (let n = 0; ; n++) {
    const result = await attempt(deadline);
    if (result.url !== undefined) {
      publicUrl = result.url;
      watch(result.run);
      emit({ type: 'ready', publicUrl });
      break;
    }
    lastExit = result.exit ?? lastExit;
    const delayMs = backoffDelay(n, backoff);
    if (result.exit === undefined || Date.now() + delayMs >= deadline) {
      const cause = lastExit === undefined ? 'it is still running' : describeExit(lastExit);
      throw new TunnelError(
        'timeout',
        `cloudflared printed no https://<name>.trycloudflare.com address within ${readyTimeoutMs} ms (${cause}). Quick tunnels can be rate limited or blocked on this network. ${OWN_ADDRESS_ALTERNATIVE}`,
      );
    }
    emit({ type: 'restart_scheduled', attempt: n + 1, delayMs });
    await delay(delayMs, stopping.signal);
  }

  return {
    get publicUrl() {
      return publicUrl;
    },
    onUrlChange(listener) {
      listeners.push(listener);
    },
    stop() {
      stopped ??= (async () => {
        stopping.abort();
        if (current !== undefined) await endGroup(current, graceMs, options.tree);
      })();
      return stopped;
    },
  };
}
