// Supervises the local voice pair (s1-livekit-runtime, S1.106): `livekit-server --dev` bound to loopback,
// then the agent worker once the server answers its health check. Nothing is restarted silently: when
// either child ends on its own, the other is stopped and the end is reported with which child it was and
// how it ended. `stop` ends the worker first, then the server. A port already in use is named before any
// child is spawned. No LiveKit import: the children are plain processes.
//
// Each child runs in its own process group (stop ends the whole group) with exactly the environment the
// caller passes; nothing of the parent's environment is copied.

import { type ChildProcess, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { signalTree, TREE_SPAWN, type TreeHost, type TreeSignal } from '../../../process/tree.js';

export const DEFAULT_SERVER_READY_TIMEOUT_MS = 30_000;
const DEFAULT_STOP_GRACE_MS = 5_000;
const PROBE_INTERVAL_MS = 100;

export type PairChild = 'server' | 'worker';

export interface ChildSpec {
  command: string;
  args: readonly string[];
  /** The child's whole environment. */
  env: Readonly<Record<string, string>>;
  cwd?: string;
}

export interface SupervisorOptions {
  server: ChildSpec;
  worker: ChildSpec;
  /** The server's loopback signalling port; its health check is `GET http://127.0.0.1:<port>/`. */
  serverPort: number;
  /** Every loopback TCP port the server will bind, signalling port included; each is checked before start. */
  ports: readonly number[];
  readyTimeoutMs?: number;
  stopGraceMs?: number;
  /** Whether the server is ready; the default asks its health endpoint for a 200. */
  probe?: (port: number) => Promise<boolean>;
  /** One line a child wrote to stdout or stderr. */
  log?: (child: PairChild, line: string) => void;
  /** How a child's tree is stopped; tests inject the platform. */
  tree?: TreeHost;
}

export type SupervisorErrorCode = 'port_busy' | 'server_not_ready' | 'spawn_failed';

export class SupervisorError extends Error {
  readonly code: SupervisorErrorCode;
  constructor(code: SupervisorErrorCode, message: string) {
    super(message);
    this.name = 'SupervisorError';
    this.code = code;
  }
}

/** Why the pair ended: `stop` was called, or a child ended on its own (not restarted). */
export type PairEnd =
  | { reason: 'stopped' }
  | { reason: 'crashed'; child: PairChild; code: number | null; signal: NodeJS.Signals | null; message: string };

export interface PairHandle {
  /** Resolves once both children have ended, with why. */
  readonly ended: Promise<PairEnd>;
  stop(): Promise<void>;
}

interface Exit {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: string;
}

interface Running {
  name: PairChild;
  child: ChildProcess;
  exit: Promise<Exit>;
}

/** The free-port check: a port is busy when a loopback listen on it fails with EADDRINUSE. */
export function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.listen({ host: '127.0.0.1', port, exclusive: true }, () => probe.close(() => resolve(true)));
  });
}

async function healthProbe(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1_000) });
    await response.arrayBuffer();
    return response.status === 200;
  } catch {
    return false;
  }
}

function describeExit(name: PairChild, exit: Exit): string {
  const what = name === 'server' ? 'The LiveKit dev server' : 'The voice agent worker';
  if (exit.error !== undefined) return `${what} could not be started (${exit.error}).`;
  if (exit.signal !== null) return `${what} was ended by ${exit.signal}; it was not restarted.`;
  return `${what} exited with code ${exit.code}; it was not restarted.`;
}

function launch(name: PairChild, spec: ChildSpec, log: SupervisorOptions['log']): Running {
  const child = spawn(spec.command, [...spec.args], {
    env: { ...spec.env },
    cwd: spec.cwd,
    ...TREE_SPAWN,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exit = new Promise<Exit>((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
    child.once('error', (error) => resolve({ code: null, signal: null, error: error.message }));
  });
  for (const stream of [child.stdout, child.stderr]) {
    if (stream === null) continue;
    createInterface({ input: stream }).on('line', (line) => log?.(name, line));
  }
  return { name, child, exit };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function endGroup(run: Running, graceMs: number, tree?: TreeHost): Promise<void> {
  const { child } = run;
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  // The whole tree the detached child leads: its process group, or taskkill /T on Windows.
  const signalGroup = (signal: TreeSignal) => signalTree(child.pid as number, signal, tree);
  signalGroup('SIGTERM');
  let timer: NodeJS.Timeout | undefined;
  const ended = await Promise.race([
    run.exit.then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), graceMs);
    }),
  ]);
  clearTimeout(timer);
  if (!ended) {
    signalGroup('SIGKILL');
    await run.exit;
  }
}

/**
 * Starts the server, waits for it to be ready, then starts the worker. Rejects with a SupervisorError
 * naming a busy port, or when the server ends or stays unready past the timeout (nothing is left running).
 */
export async function startVoicePair(opts: SupervisorOptions): Promise<PairHandle> {
  const graceMs = opts.stopGraceMs ?? DEFAULT_STOP_GRACE_MS;
  const probe = opts.probe ?? healthProbe;
  for (const port of opts.ports) {
    if (!(await portIsFree(port))) {
      throw new SupervisorError(
        'port_busy',
        `Port ${port} on 127.0.0.1 is already in use, so the LiveKit dev server cannot start. Stop what is using it or choose other ports.`,
      );
    }
  }

  const server = launch('server', opts.server, opts.log);
  const deadline = Date.now() + (opts.readyTimeoutMs ?? DEFAULT_SERVER_READY_TIMEOUT_MS);
  let serverExit: Exit | undefined;
  void server.exit.then((exit) => {
    serverExit = exit;
  });
  for (;;) {
    if (serverExit !== undefined) {
      throw new SupervisorError(
        serverExit.error === undefined ? 'server_not_ready' : 'spawn_failed',
        describeExit('server', serverExit),
      );
    }
    if (await probe(opts.serverPort)) break;
    if (Date.now() >= deadline) {
      await endGroup(server, graceMs, opts.tree);
      throw new SupervisorError('server_not_ready', 'The LiveKit dev server did not become ready in time.');
    }
    await sleep(PROBE_INTERVAL_MS);
  }

  const worker = launch('worker', opts.worker, opts.log);
  let stopping = false;
  let resolveEnded: (end: PairEnd) => void = () => {};
  const ended = new Promise<PairEnd>((resolve) => {
    resolveEnded = resolve;
  });

  // Reverse order: the worker leaves its rooms before the server goes.
  const shutdown = async () => {
    await endGroup(worker, graceMs, opts.tree);
    await endGroup(server, graceMs, opts.tree);
  };

  for (const run of [server, worker]) {
    void run.exit.then(async (exit) => {
      if (stopping) return;
      stopping = true;
      await shutdown();
      resolveEnded({
        reason: 'crashed',
        child: run.name,
        code: exit.code,
        signal: exit.signal,
        message: describeExit(run.name, exit),
      });
    });
  }

  let stopped: Promise<void> | undefined;
  return {
    ended,
    stop() {
      if (stopped) return stopped;
      if (stopping) {
        stopped = ended.then(() => {});
        return stopped;
      }
      stopping = true;
      stopped = shutdown().then(() => resolveEnded({ reason: 'stopped' }));
      return stopped;
    },
  };
}
