// The tailscale adapter of the operator address (D92). `tailscale serve` publishes the operator
// listener, and nothing else, to the operator's own tailnet at the machine's ts.net name, with a
// certificate every browser already trusts. The tailnet must have HTTPS certificates on. Funnel, which
// would put the address on the internet, is refused at the port of this address and for the operator listener
// at any port. It may publish other things of this computer, such as the address calls come in at (PANT-4118):
// that one then has port 443, and this address takes another.
//
// The client is the operator's own: the Tailscale app or package, which keeps its daemon running with
// the system's rights. Cardea finds it and signs in through it; it does not download one, since an
// unprivileged process cannot install the daemon a client needs. The commands and JSON fields read here
// are those of the tailscale CLI (`status --json`, `serve status --json`, `serve --bg --https=443`,
// `login`); test/support/fake-tailscale.mjs answers the same shapes.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join, win32 } from 'node:path';
import { createInterface } from 'node:readline';
import {
  OperatorAddressError,
  type OperatorAddressProvider,
  type OperatorListener,
  type PreparedAddress,
} from './port.js';

const HTTPS_PORT = 443;
/** Where the address goes when 443 is on the internet: ports Funnel cannot use. */
const OTHER_PORTS = [8444, 8445, 8446] as const;
const RUN_TIMEOUT_MS = 30_000;
const LOGIN_TIMEOUT_MS = 10 * 60_000;
const CHILD_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const ADMIN_DNS_PAGE = 'https://login.tailscale.com/admin/dns';
const DOWNLOAD_PAGE = 'https://tailscale.com/download';

/** Where the client is looked for after PATH: the macOS app and the usual package locations. */
const KNOWN_LOCATIONS = [
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  '/opt/homebrew/bin/tailscale',
  '/usr/local/bin/tailscale',
  '/usr/bin/tailscale',
];

export interface TailscaleCommand {
  /** The tailscale executable. */
  binary: string;
  /** Arguments placed before the tailscale arguments; tests run the fake script through node with it. */
  prefixArgs?: readonly string[];
  /** HOME for the child; the client reads nothing else from the environment. */
  home?: string;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * The tailscale client found on this machine, or undefined. `exists` and `platform` are seams for tests.
 * On Windows the client is the one the Tailscale installer puts in Program Files (or `tailscale.exe` on
 * PATH): Cardea never downloads one there, because installing Tailscale on Windows needs an administrator.
 */
export function findTailscale(
  env: Record<string, string | undefined>,
  exists: (path: string) => boolean = existsSync,
  platform: string = process.platform,
): string | undefined {
  if (platform === 'win32') {
    const onPath = (env.PATH ?? env.Path ?? '')
      .split(win32.delimiter)
      .filter((dir) => dir !== '')
      .map((dir) => win32.join(dir, 'tailscale.exe'));
    const installed = [env.ProgramFiles, env.ProgramW6432, 'C:\\Program Files']
      .filter((dir): dir is string => dir !== undefined && dir !== '')
      .map((dir) => win32.join(dir, 'Tailscale', 'tailscale.exe'));
    return [...onPath, ...installed].find((path) => exists(path));
  }
  const onPath = (env.PATH ?? '')
    .split(delimiter)
    .filter((dir) => dir !== '')
    .map((dir) => join(dir, 'tailscale'));
  return [...onPath, ...KNOWN_LOCATIONS].find((path) => exists(path));
}

/** The page's form of not signed in: the Tailscale app and the page's own button, no command. */
export const NOT_SIGNED_IN_PAGE =
  'This machine is not signed in to Tailscale. Open the Tailscale app on the computer Cardea runs on, sign in, then press Use Tailscale again.';

export function notInstalled(): OperatorAddressError {
  return new OperatorAddressError(
    'not_installed',
    `Tailscale is not installed on this machine. Install it from ${DOWNLOAD_PAGE}, sign in, and choose Tailscale again.`,
  );
}

/** Runs the client once with no shell and a minimal environment; answers its output. Never throws on a non-zero exit. */
export function runTailscale(
  command: TailscaleCommand,
  args: readonly string[],
  opts: { timeoutMs?: number; onLine?: (line: string) => void; signal?: AbortSignal } = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command.binary, [...(command.prefixArgs ?? []), ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: CHILD_PATH, ...(command.home === undefined ? {} : { HOME: command.home }) },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    if (opts.onLine !== undefined) {
      const onLine = opts.onLine;
      createInterface({ input: child.stdout }).on('line', onLine);
      createInterface({ input: child.stderr }).on('line', onLine);
    }
    const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMs ?? RUN_TIMEOUT_MS);
    // Left to finish by itself: this process may end before it does.
    opts.signal?.addEventListener('abort', () => {
      timer.unref();
      child.unref();
      for (const stream of [child.stdout, child.stderr]) (stream as Partial<{ unref(): void }>).unref?.();
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

export interface TailnetStatus {
  /** `Running` once signed in and connected; `NeedsLogin`, `Stopped` and others otherwise. */
  backendState: string;
  /** This machine's ts.net name without the trailing dot, when it has one. */
  dnsName?: string;
  /** The names the tailnet can issue certificates for; empty while HTTPS certificates are off. */
  certDomains: string[];
}

export interface ServeConfig {
  /** `host:port` entries Funnel publishes to the internet. */
  funnel: string[];
  /** The proxy target of each `host:port` web handler at `/`. */
  web: Record<string, string | undefined>;
  /** Every port something is published at. */
  taken: number[];
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

function parseJson(text: string, what: string): Record<string, unknown> {
  try {
    return record(JSON.parse(text));
  } catch {
    throw new OperatorAddressError('serve_failed', `tailscale ${what} did not answer JSON.`);
  }
}

/** The fields of `tailscale status --json` the adapter uses. */
export function parseStatus(text: string): TailnetStatus {
  const json = parseJson(text, 'status');
  const self = record(json.Self);
  const dnsName = typeof self.DNSName === 'string' ? self.DNSName.replace(/\.$/, '').toLowerCase() : '';
  const certDomains = Array.isArray(json.CertDomains)
    ? json.CertDomains.filter((d): d is string => typeof d === 'string').map((d) => d.toLowerCase())
    : [];
  return {
    backendState: typeof json.BackendState === 'string' ? json.BackendState : 'Unknown',
    ...(dnsName === '' ? {} : { dnsName }),
    certDomains,
  };
}

/** The fields of `tailscale serve status --json` the adapter uses. */
export function parseServeConfig(text: string): ServeConfig {
  const json = text.trim() === '' ? {} : parseJson(text, 'serve status');
  const funnel = Object.entries(record(json.AllowFunnel))
    .filter(([, on]) => on === true)
    .map(([hostPort]) => hostPort.toLowerCase());
  const web: Record<string, string | undefined> = {};
  for (const [hostPort, entry] of Object.entries(record(json.Web))) {
    const proxy = record(record(record(entry).Handlers)['/']).Proxy;
    web[hostPort.toLowerCase()] = typeof proxy === 'string' ? proxy : undefined;
  }
  const taken = [...Object.keys(record(json.TCP)), ...Object.keys(web).map((hostPort) => hostPort.split(':').at(-1))];
  return { funnel, web, taken: [...new Set(taken.map(Number))] };
}

/** The address `tailscale serve` forwards to: the operator listener on loopback. */
export function serveTarget(listener: OperatorListener): string {
  const host =
    listener.host === '0.0.0.0' || listener.host === '::' || listener.host === 'localhost'
      ? '127.0.0.1'
      : listener.host.includes(':')
        ? `[${listener.host}]`
        : listener.host;
  return `http://${host}:${listener.port}`;
}

const sameTarget = (a: string | undefined, b: string): boolean =>
  a !== undefined && a.replace(/\/+$/, '').toLowerCase() === b.toLowerCase();

export interface TailscaleDeps {
  command: TailscaleCommand;
  /**
   * Signs this machine in when the client is not: called with the sign-in address to show the operator.
   * Without it a signed-out client is refused with the command to run.
   */
  onSignInUrl?: (url: string) => void;
}

export function createTailscaleClient(command: TailscaleCommand) {
  const run = async (args: readonly string[]): Promise<RunResult> => {
    try {
      return await runTailscale(command, args);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw notInstalled();
      throw error;
    }
  };
  /** Runs a command that may wait for a person at a web page: its first address, or how it ended without one. */
  const untilLink = (args: readonly string[]): Promise<{ link: string } | RunResult> =>
    new Promise((resolve, reject) => {
      const letGo = new AbortController();
      runTailscale(command, args, {
        timeoutMs: LOGIN_TIMEOUT_MS,
        signal: letGo.signal,
        onLine(line) {
          const link = /https:\/\/login\.tailscale\.com\/\S+/.exec(line)?.[0];
          // The command goes on waiting: Tailscale finishes by itself once the person was there.
          if (link === undefined) return;
          letGo.abort();
          resolve({ link });
        },
      }).then(resolve, (error: NodeJS.ErrnoException) => reject(error.code === 'ENOENT' ? notInstalled() : error));
    });
  return {
    /** Starts a sign-in; the address for the person, or undefined when none was needed. */
    async askLogin(): Promise<string | undefined> {
      const result = await untilLink(['login']);
      return 'link' in result ? result.link : undefined;
    },
    /** Publishes `target` on the internet at `port`, and keeps it so. */
    async funnel(port: number, target: string): Promise<{ link?: string; denied: boolean }> {
      const result = await untilLink(['funnel', '--bg', '--yes', `--https=${port}`, target]);
      if ('link' in result) return { link: result.link, denied: false };
      return { denied: /access denied|operator/i.test(result.stderr) };
    },
    async status(): Promise<TailnetStatus> {
      const result = await run(['status', '--json']);
      // A signed-out client still answers JSON, with a non-zero exit on some versions.
      if (!result.stdout.trim())
        throw new OperatorAddressError('not_signed_in', 'Start the Tailscale daemon on this machine and try again.');
      return parseStatus(result.stdout);
    },
    async serveConfig(): Promise<ServeConfig> {
      const result = await run(['serve', 'status', '--json']);
      if (result.code !== 0) throw new OperatorAddressError('serve_failed', 'tailscale serve status failed.');
      return parseServeConfig(result.stdout);
    },
    async serve(target: string, port: number = HTTPS_PORT): Promise<RunResult> {
      return run(['serve', '--bg', `--https=${port}`, target]);
    },
    async unserve(port: number = HTTPS_PORT): Promise<void> {
      if ((await run(['serve', `--https=${port}`, 'off'])).code !== 0) throw new Error('Could not disable serve');
    },
    /** Runs `tailscale login`, passing the sign-in address it prints to `onUrl`; true once it exits signed in. */
    async login(onUrl: (url: string) => void): Promise<boolean> {
      let shown = false;
      const result = await runTailscale(command, ['login'], {
        timeoutMs: LOGIN_TIMEOUT_MS,
        onLine(line) {
          const url = /https:\/\/\S+/.exec(line)?.[0];
          if (url !== undefined && !shown) {
            shown = true;
            onUrl(url);
          }
        },
      });
      return result.code === 0;
    },
  };
}

/** The tailscale adapter: signs in when it may, checks the tailnet, then serves the operator listener. */
export function tailscaleProvider(deps: TailscaleDeps): OperatorAddressProvider {
  const client = createTailscaleClient(deps.command);
  return {
    id: 'tailscale',
    async prepare(listener): Promise<PreparedAddress> {
      let status = await client.status();
      if (status.backendState !== 'Running' && deps.onSignInUrl !== undefined) {
        await client.login(deps.onSignInUrl);
        status = await client.status();
      }
      if (status.backendState !== 'Running' || status.dnsName === undefined) {
        throw new OperatorAddressError(
          'not_signed_in',
          'This machine is not signed in to Tailscale. Sign in through the wizard (or run tailscale login) and try again.',
          NOT_SIGNED_IN_PAGE,
        );
      }
      const name = status.dnsName;
      if (!/^[a-z0-9.-]+\.ts\.net$/.test(name))
        throw new OperatorAddressError('invalid_url', 'Tailscale did not return a ts.net name.');
      if (!status.certDomains.includes(name)) {
        throw new OperatorAddressError(
          'https_off',
          `HTTPS certificates are off for your tailnet, so ${name} has no certificate a phone trusts. Turn on HTTPS Certificates at ${ADMIN_DNS_PAGE} and try again.`,
        );
      }
      const target = serveTarget(listener);
      const before = await client.serveConfig();
      const at = (one: number) => `${name}:${one}`;
      const port =
        before.funnel.includes(at(HTTPS_PORT)) && !sameTarget(before.web[at(HTTPS_PORT)], target)
          ? (OTHER_PORTS.find((one) => sameTarget(before.web[at(one)], target)) ??
            OTHER_PORTS.find((one) => !before.taken.includes(one)) ??
            HTTPS_PORT)
          : HTTPS_PORT;
      const url = port === HTTPS_PORT ? `https://${name}` : `https://${at(port)}`;
      const hostPort = at(port);
      refuseFunnel(before, hostPort, target);
      const current = before.web[hostPort];
      if (Object.hasOwn(before.web, hostPort) && !sameTarget(current, target)) {
        throw new OperatorAddressError(
          'serve_taken',
          `tailscale serve already publishes something else at ${url}; Cardea does not replace it. Remove it with tailscale serve --https=${port} off, or choose another way.`,
        );
      }
      const added = current === undefined;
      if (added) {
        const result = await client.serve(target, port);
        if (result.code !== 0) {
          throw new OperatorAddressError(
            'serve_failed',
            'tailscale serve could not publish the operator listener to your tailnet. Run tailscale serve status to see why.',
          );
        }
      }
      const undo = async () => {
        if (added) await client.unserve(port);
      };
      // Checked again: Funnel turned on for this name meanwhile would publish the listener.
      try {
        const after = await client.serveConfig();
        refuseFunnel(after, hostPort, target);
        if (!sameTarget(after.web[hostPort], target))
          throw new OperatorAddressError('serve_failed', 'Tailscale did not forward to the operator listener.');
      } catch (error) {
        await undo();
        throw error;
      }
      return { url, undo, ...(added ? { addedTarget: target } : {}) };
    },
  };
}

function refuseFunnel(config: ServeConfig, hostPort: string, target: string): void {
  const open = config.funnel.filter((one) => one === hostPort || sameTarget(config.web[one], target));
  if (open.length > 0) {
    throw new OperatorAddressError(
      'funnel_on',
      `Tailscale Funnel is on for ${open.join(', ')}, which puts that address on the internet. The operator address must stay on your tailnet: turn Funnel off (tailscale funnel reset) and try again.`,
    );
  }
}
