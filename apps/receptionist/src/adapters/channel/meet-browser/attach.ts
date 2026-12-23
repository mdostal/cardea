// Attach mode for Google Meet (PANT-2851). Google turns away browsers that are under test control
// ("You can't join this video call"), so for Meet Cardea starts a normal Google Chrome on the
// receptionist's own profile and steers its tab over the DevTools protocol.
//
// Rules.
// - The command line carries no automation or test switch: no --enable-automation, no headless, no
//   --remote-debugging-pipe, no --no-sandbox, no fake media devices. Fake mic and camera stay in the page.
// - The debugging port is chosen by Chrome and bound to a loopback address; any other address is refused
//   before Chrome starts, and Cardea only ever connects to the loopback address it asked for.
// - The port lives as long as the meeting: closing quits that Chrome, which closes the port.
// - D102: only the hidden sign-in driver may enter a scoped password. Never copy a profile.
// - Chrome draws on the service's hidden display (display.ts), never on the operator's desktop unless the
//   operator chose `desktop` at the terminal. It starts with an environment written out in full (that
//   display's DISPLAY and an allowlist), on X11, muted, with the profile's own password store and no
//   notifications, so it shows nothing, plays nothing and asks nothing on the desktop. A hidden display is
//   not headless mode: it is the same ordinary Chrome, drawing where nobody looks.
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core';
import { ChromeMissingError, chromeForScope, profileOf } from './chrome.js';
import { type DisplayHold, NoDisplayError } from './display.js';

export const DEBUG_ADDRESS = '127.0.0.1';
/** Chrome writes the port it chose, and the browser's path, to this file in the profile. */
export const PORT_FILE = 'DevToolsActivePort';
const START_MS = 30_000;
const STOP_MS = 5_000;
const PROBE_MS = 1_500;
const MEET = 'https://meet.google.com';

/** Thrown for a debugging address that is not this machine's loopback. It names the rule, never the address. */
export class NotLoopbackDebuggingError extends Error {
  constructor() {
    super('the Chrome debugging port must be on a loopback address of this machine (127.0.0.1)');
    this.name = 'NotLoopbackDebuggingError';
  }
}

/** Chrome handed the window to a copy of itself that was already open on the profile without a port. */
export class ProfileInUseError extends Error {
  constructor() {
    super("the receptionist's Chrome profile is open in another window; close that window and try again");
    this.name = 'ProfileInUseError';
  }
}

/** A literal loopback address: 127.0.0.0/8 or ::1. Names are refused: they resolve elsewhere. */
export function isLoopbackAddress(address: string): boolean {
  return (isIP(address) === 4 && address.startsWith('127.')) || address === '::1';
}

export interface AttachOptions {
  /** The Chrome program. Production uses `google-chrome-stable` from PATH. */
  binary: string;
  ownedOnly?: boolean;
  /** Where the debugging port listens. Loopback only. */
  address?: string;
  /**
   * The whole environment Chrome starts with: its display's (`chromeEnv`). Required, so no caller can let
   * Chrome inherit the service's DISPLAY, WAYLAND_DISPLAY or session bus.
   */
  env: NodeJS.ProcessEnv;
  /** Test seam: extra switches placed before the start page. Production passes none. */
  extraArgs?: readonly string[];
}

/**
 * Switches that keep Chrome off the operator's desktop: X11 only (its own display), no sound
 * on the operator's speakers (the meeting's audio is read from its tracks, not heard), no keyring prompt,
 * no notifications, no first-run or default-browser windows.
 */
export const DESKTOP_SAFE_SWITCHES = [
  '--ozone-platform=x11',
  '--mute-audio',
  '--password-store=basic',
  '--disable-notifications',
  '--no-first-run',
  '--no-default-browser-check',
] as const;

/** The program and arguments of the Chrome that Cardea attaches to. */
export function attachCommand(dir: string, opts: Omit<AttachOptions, 'env'>): { binary: string; args: string[] } {
  const address = opts.address ?? DEBUG_ADDRESS;
  if (!isLoopbackAddress(address)) throw new NotLoopbackDebuggingError();
  return {
    binary: opts.binary,
    args: [
      `--user-data-dir=${profileOf(dir)}`,
      `--remote-debugging-address=${address}`,
      // Chrome picks a free port and writes it to DevToolsActivePort in the profile.
      '--remote-debugging-port=0',
      ...DESKTOP_SAFE_SWITCHES,
      '--autoplay-policy=no-user-gesture-required',
      '--window-size=1280,900',
      '--lang=en-US',
      ...(opts.extraArgs ?? []),
      'about:blank',
    ],
  };
}

interface Endpoint {
  port: number;
  path: string;
}

function readEndpoint(dir: string): Endpoint | undefined {
  try {
    const [port, path] = readFileSync(join(profileOf(dir), PORT_FILE), 'utf8').split('\n');
    const number = Number(port);
    if (!Number.isInteger(number) || number < 1 || number > 65_535) return undefined;
    if (!path || !/^\/devtools\/browser\/[A-Za-z0-9-]+$/.test(path)) return undefined;
    return { port: number, path };
  } catch {
    return undefined;
  }
}

const hostOf = (address: string) => (address.includes(':') ? `[${address}]` : address);

/** True when a Chrome answers at `endpoint` with that same browser path. */
async function answers(address: string, endpoint: Endpoint): Promise<boolean> {
  try {
    const response = await fetch(`http://${hostOf(address)}:${endpoint.port}/json/version`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(PROBE_MS),
    });
    if (!response.ok) return false;
    const { webSocketDebuggerUrl } = (await response.json()) as { webSocketDebuggerUrl?: unknown };
    return typeof webSocketDebuggerUrl === 'string' && new URL(webSocketDebuggerUrl).pathname === endpoint.path;
  } catch {
    return false;
  }
}

/**
 * False when the kernel lists a listening socket on `port` at an address other than loopback (Linux,
 * /proc/net). Elsewhere nothing is listed, and the address Cardea asked Chrome for stands.
 */
export function loopbackOnly(port: number): boolean {
  const hex = `:${port.toString(16).toUpperCase().padStart(4, '0')}`;
  for (const [file, loopback] of [
    ['/proc/net/tcp', (address: string) => address.endsWith('7F')],
    ['/proc/net/tcp6', (address: string) => address === '00000000000000000000000001000000'],
  ] as const) {
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf8').split('\n').slice(1)) {
      const [, local, , state] = line.trim().split(/\s+/);
      if (state !== '0A' || !local?.endsWith(hex)) continue;
      if (!loopback(local.slice(0, -hex.length))) return false;
    }
  }
  return true;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const gone = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

function exited(child: ChildProcess, ms: number): Promise<boolean> {
  if (gone(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(gone(child)), ms);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

async function started(dir: string, child: ChildProcess, address: string): Promise<Endpoint> {
  const until = Date.now() + START_MS;
  while (Date.now() < until) {
    const endpoint = readEndpoint(dir);
    if (endpoint && (await answers(address, endpoint))) return endpoint;
    // A copy already open on the profile takes the window over and this one exits at once.
    if (gone(child)) throw child.exitCode === 0 ? new ProfileInUseError() : new Error('Chrome did not start');
    await sleep(100);
  }
  throw new Error('Chrome did not open its debugging port in time');
}

export interface AttachedChrome {
  /** The tab the meeting runs in. */
  newPage(): Promise<Page>;
  /** Quits this Chrome, which closes the debugging port. */
  close(): Promise<void>;
  readonly port: number;
  readonly context: BrowserContext;
  /** True when Cardea started this Chrome; false when it found one already open on the profile. */
  readonly started: boolean;
  /** The process of the Chrome Cardea started; absent when it attached to one already open. */
  readonly pid?: number;
}

/**
 * Finds the Chrome that is already open on the receptionist's profile with a debugging port, or starts
 * one, and attaches to it over the DevTools protocol on the loopback address.
 */
export async function attachChrome(dir: string, opts: AttachOptions): Promise<AttachedChrome> {
  const { binary, args } = attachCommand(dir, opts);
  const address = opts.address ?? DEBUG_ADDRESS;
  let child: ChildProcess | undefined;
  let endpoint = readEndpoint(dir);
  if (endpoint && (await answers(address, endpoint))) {
    if (opts.ownedOnly) throw new ProfileInUseError();
  } else {
    // A file left by a Chrome that is gone names a port somebody else may have now.
    rmSync(join(profileOf(dir), PORT_FILE), { force: true });
    // The environment is the display's, in full: nothing of the service's is inherited.
    child = spawn(binary, args, { env: opts.env, stdio: 'ignore' });
    child.on('error', () => {});
    try {
      endpoint = await started(dir, child, address);
    } catch (error) {
      child.kill('SIGKILL');
      throw error;
    }
  }
  const { port, path } = endpoint;
  // A Chrome found open on the profile may have been started by hand on another address.
  if (!loopbackOnly(port)) {
    child?.kill('SIGKILL');
    throw new NotLoopbackDebuggingError();
  }

  let browser: Browser;
  try {
    browser = await chromium.connectOverCDP(`ws://${hostOf(address)}:${port}${path}`, { timeout: START_MS });
  } catch (error) {
    child?.kill('SIGKILL');
    throw error;
  }
  const context = browser.contexts()[0];

  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= (async () => {
      try {
        const cdp = await browser.newBrowserCDPSession();
        await cdp.send('Browser.close');
      } catch {
        // Already gone, or the connection is: the process is stopped below.
      }
      await browser.close().catch(() => {});
      if (child) {
        if (!(await exited(child, STOP_MS))) {
          child.kill('SIGTERM');
          if (!(await exited(child, STOP_MS))) child.kill('SIGKILL');
        }
      } else {
        const until = Date.now() + STOP_MS;
        while (Date.now() < until && (await answers(address, endpoint))) await sleep(100);
      }
      rmSync(join(profileOf(dir), PORT_FILE), { force: true });
    })();
    return closing;
  };

  if (!context) {
    await close();
    throw new Error('Chrome has no window to attach to');
  }
  // Meet asks for the microphone and camera; both are the page's own streams (meet-page.ts).
  await context.grantPermissions(['microphone', 'camera'], { origin: MEET }).catch(() => {});

  return {
    port,
    context,
    started: child !== undefined,
    ...(child?.pid === undefined ? {} : { pid: child.pid }),
    close,
    async newPage() {
      const blank = context.pages().find((page) => page.url() === 'about:blank');
      return blank ?? context.newPage();
    },
  };
}

/** Attach mode as Cardea uses it: Google Chrome Stable on the dedicated profile, on the display. */
export async function openAttachedChrome(dir: string, display: DisplayHold): Promise<AttachedChrome> {
  const binary = chromeForScope(dir);
  if (process.env.CARDEA_TEST === '1') throw new Error('Meet profile unavailable');
  if (!binary) throw new ChromeMissingError();
  const { env, adapter } = await display.acquire();
  if (adapter === 'desktop') {
    throw new NoDisplayError(
      'account sign-in needs a hidden display, and the display is set to desktop.',
      'Set display to auto, then run cardea doctor again.',
    );
  }
  return attachChrome(dir, { binary, env, ownedOnly: true });
}

/**
 * Proves a display by starting Chrome on it: `binary` on a throwaway profile under the service's TMPDIR,
 * attached and closed again, the profile deleted. Touches no receptionist's profile. True when it ran.
 */
export async function proveDisplay(binary: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-display-proof-'));
  try {
    const chrome = await attachChrome(dir, { binary, env });
    await chrome.close();
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Connect to the operator's already running Chrome. No launch, grants, navigation or Browser.close. */
export async function connectObserver(dir: string): Promise<Browser> {
  const endpoint = readEndpoint(dir);
  if (
    process.env.CARDEA_TEST === '1' ||
    !endpoint ||
    !loopbackOnly(endpoint.port) ||
    !(await answers(DEBUG_ADDRESS, endpoint))
  )
    throw new Error('No local Chrome session');
  const browser = await chromium.connectOverCDP(`ws://${DEBUG_ADDRESS}:${endpoint.port}${endpoint.path}`, {
    timeout: START_MS,
    noDefaults: true,
  });
  try {
    const session = await browser.newBrowserCDPSession();
    const version = await session.send('Browser.getVersion');
    // Chrome exposes the command line only when launched with --enable-automation.
    const automated = await session.send('Browser.getBrowserCommandLine').then(
      () => true,
      () => false,
    );
    await session.detach();
    if (automated || !version.product.startsWith('Chrome/') || version.userAgent.includes('HeadlessChrome'))
      throw new Error();
    return browser;
  } catch {
    await browser.close();
    throw new Error('Ordinary Chrome required');
  }
}
