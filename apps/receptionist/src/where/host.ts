// Where Cardea runs (s11-where-it-runs, D75): the one seam through which this machine or the
// operator's own server is changed. A `HostShell` runs one command, given as an argument list, on
// one host: `localShell` here, `sshShell` on a host the operator already reaches over SSH. Nothing
// is passed through a shell on this machine, and over SSH every argument is quoted for the remote
// shell. Tests give a fake in place of both; no test reaches a real host.
import { spawn } from 'node:child_process';

export interface HostResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface HostRunOptions {
  /** Written to the command's standard input, then closed. */
  input?: string | Uint8Array;
  /** Stopped after this long; the result then has code 124. Default ten minutes. */
  timeoutMs?: number;
}

export interface HostShell {
  /** Where the commands run, for messages: `this machine` or the SSH host. */
  readonly where: string;
  run(argv: readonly string[], opts?: HostRunOptions): Promise<HostResult>;
}

const DEFAULT_TIMEOUT_MS = 10 * 60_000;
/** Kept of each stream: enough for a version line or an error, never a whole build log. */
const OUTPUT_CAP = 64 * 1024;

/** Runs commands on this machine with no shell: argv[0] is the program, found on PATH. */
export function localShell(env: NodeJS.ProcessEnv = process.env): HostShell {
  return {
    where: 'this machine',
    run(argv, opts = {}) {
      const [program, ...args] = argv;
      if (program === undefined) return Promise.resolve({ code: 127, stdout: '', stderr: 'no command' });
      return new Promise((resolve) => {
        let stdout = '';
        let stderr = '';
        const keep = (current: string, chunk: Buffer) =>
          current.length >= OUTPUT_CAP ? current : (current + chunk.toString('utf8')).slice(0, OUTPUT_CAP);
        const child = spawn(program, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill('SIGTERM');
        }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
        child.stdout.on('data', (chunk: Buffer) => {
          stdout = keep(stdout, chunk);
        });
        child.stderr.on('data', (chunk: Buffer) => {
          stderr = keep(stderr, chunk);
        });
        child.on('error', (error) => {
          clearTimeout(timer);
          resolve({ code: 127, stdout, stderr: `${program}: ${error.message}` });
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          resolve({ code: timedOut ? 124 : (code ?? 1), stdout, stderr });
        });
        child.stdin.on('error', () => undefined);
        if (opts.input !== undefined) child.stdin.end(opts.input);
        else child.stdin.end();
      });
    },
  };
}

/**
 * A shell that runs nothing and says so: what the services use under `CARDEA_TEST=1`, so no test can
 * write a unit file, start a service or reach a host. Tests that exercise the shells pass their fakes.
 */
export function inertShell(where = 'this machine'): HostShell {
  return {
    where,
    run: async () => ({ code: 127, stdout: '', stderr: 'host commands are refused under CARDEA_TEST=1' }),
  };
}

/** One argument quoted for a POSIX shell: inside single quotes, with each single quote closed and escaped. */
export function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** A host name from the operator's SSH config, or `user@host`: never an option, never a space. */
const SSH_HOST = /^(?:[A-Za-z0-9._-]{1,64}@)?[A-Za-z0-9_][A-Za-z0-9._-]{0,252}$/;

export const SSH_HOST_RULE =
  'the SSH host must be a name from your SSH config or user@host: letters, digits, ".", "_" and "-", not starting with "-"';

/** Why `host` cannot name an SSH host, or `undefined` when it can. */
export function sshHostProblem(host: string): string | undefined {
  return SSH_HOST.test(host) ? undefined : SSH_HOST_RULE;
}

/** The exit code `ssh` gives when it could not connect or log in. */
export const SSH_CONNECT_FAILED = 255;

/**
 * Runs commands on `host` through the `ssh` of this machine, as the operator's own SSH set-up allows:
 * their config, keys and agent. BatchMode means no password prompt: a host that needs one is
 * reported as unreachable. The host key must already be known.
 */
export function sshShell(host: string, local: HostShell = localShell()): HostShell {
  const problem = sshHostProblem(host);
  if (problem !== undefined) throw new Error(problem);
  return {
    where: host,
    run(argv, opts) {
      const remote = argv.map(shQuote).join(' ');
      return local.run(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '--', host, remote], opts);
    },
  };
}
