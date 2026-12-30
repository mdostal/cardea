// `cardea setup browser` (PANT-3320): the first setup in the browser on a brand-new install. One
// command prepares the instance home (the home directory, the registry and the operator token, and no
// receptionist), starts the service, and prints the address of the browser wizard with a one-time
// pairing code. The wizard creates the first receptionist; where it needs a key it shows the command
// to type at a terminal, as it does for any setup (D41).
//
// It owns the process like `start` and prints a pairing code like `ui pair`, so it is not an
// operation and has no API or MCP form; it is listed in operations/exclusions.ts. Trust rules are
// those of `ui pair`: it runs only when stdout and stdin are a terminal, and refuses before it creates
// anything otherwise; the code is printed once and only its digest is stored; the session it grants
// reaches the install's receptionists, none on a new install, and the ones the wizard creates.
//
// PANT-3410: on a normal install the service of this home already runs in the background. When it
// answers with this home's operator token, the command starts nothing and prints the start page of
// that service with a code, as `cardea ui pair` does. A port held by anything else is not taken for
// this home's service, so starting still fails with the reason. When it does start the service, the
// service's log goes to a file in the home, so no log line lands above the address.
//
// PANT-3603: with `--open`, which `scripts/install` passes, it opens the page in the person's own browser, where it
// comes up signed in (D133), and shows no code. Without a desktop to open it on (a server, an SSH session) it prints
// the address and the code as before. Nothing else opens a browser. There it also runs Cardea in the background, as
// the user service of `cardea where service install`, so closing the window does not stop it. It only ever adds that
// service: when this machine already has one, of whatever home, or it does not come up, Cardea runs in the window.
//
// PANT-3695: without a terminal (Install Cardea.app) it only opens the page of this home's running service, with
// --open on a desktop, where no code is printed; it prepares and starts nothing.

import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { formatStarted } from '../../cli/output.js';
import { createPairing, formatCode, PAIRING_TTL_MS } from '../../control/ui/pairing.js';
import { type PrepareResult, prepareInstance } from '../../core/init.js';
import { askService } from '../../home/ask-service.js';
import { type HomePath, resolveHome } from '../../home/resolve.js';
import { runningService } from '../../home/run-file.js';
import type { RunningService, ServiceStartOptions } from '../commander.js';
import type { OperationServices } from '../types.js';

/** The start page of a new install, under the operator UI: set up by chatting or step by step (PANT-3394). */
export const SETUP_WIZARD_PATH = '/ui/start';

/** The file in the home that holds the log of a service `setup browser` started. */
export const SETUP_BROWSER_LOG = 'setup-browser.log';

/** How long the running service has to answer before it is taken for not being this home's. */
const OWN_SERVICE_MS = 5000;

/** How long a new background service has to answer before Cardea runs in the window instead. */
const BACKGROUND_MS = 60_000;

export interface SetupBrowserIo {
  env: NodeJS.ProcessEnv;
  /** The operating system to judge a desktop by; this process's own when left out. Tests set it. */
  platform?: NodeJS.Platform;
  /** True when stdout and stdin are a terminal. */
  isTerminal: boolean;
  services: Pick<OperationServices, 'listReceptionists' | 'where'>;
  /** Starts the service on the home and leaves it running (`CliRuntime.startService`). */
  startService?(home: HomePath, opts?: ServiceStartOptions): Promise<RunningService>;
  /** Prepares the home; tests leave it out. */
  prepare?(home: HomePath): Promise<PrepareResult>;
  /** The operator address of this home's service when it runs and answers with this home's token; tests replace it. */
  ownService?(home: HomePath): Promise<string | undefined>;
  /** Opens the page in the person's browser; used with `--open` only. */
  openPage?(url: string): void;
  /** How long the background service has to answer; tests shorten it. */
  backgroundMs?: number;
  write(text: string): void;
}

const WILDCARDS = new Set(['0.0.0.0', '[::]']);

/**
 * The wizard's address on the running operator listener. A listener on every address is opened at
 * 127.0.0.1 on this machine; `everyAddress` says so, so the operator is told how to reach it from
 * another device.
 */
export function wizardAddress(operatorUrl: string): { url: string; everyAddress: boolean } {
  const url = new URL(operatorUrl);
  const everyAddress = WILDCARDS.has(url.hostname);
  if (everyAddress) url.hostname = '127.0.0.1';
  url.pathname = SETUP_WIZARD_PATH;
  return { url: url.toString(), everyAddress };
}

/**
 * The operator address of the service of `home` when one runs and accepts this home's operator token.
 * A service of another home, or another program on the port, does not accept it.
 */
export async function ownRunningService(home: HomePath): Promise<string | undefined> {
  const service = runningService(home);
  if (service === undefined) return undefined;
  try {
    const answer = await askService(home, 'receptionist.list', {}, OWN_SERVICE_MS);
    return answer?.ok === true ? service.operatorUrl : undefined;
  } catch {
    return undefined;
  }
}

/** Whether this terminal has a desktop whose browser is on this same computer. */
export function hasDesktop(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): boolean {
  if (env.CARDEA_TEST || env.CARDEA_UI_SIGN_IN === 'code' || env.SSH_CONNECTION || env.SSH_TTY) return false;
  return platform === 'darwin' || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

/**
 * Runs `home` as this machine's background service and returns its address once it answers. Undefined, with nothing
 * left behind, when there is a service already, the machine has none to offer, or it did not come up.
 */
async function runInBackground(home: HomePath, io: SetupBrowserIo): Promise<string | undefined> {
  const where = io.services.where;
  if (where === undefined) return undefined;
  try {
    if ((await where.serviceState(home)) !== null) return undefined;
  } catch {
    return undefined;
  }
  try {
    await where.installService(home, 'systemd');
    const until = Date.now() + (io.backgroundMs ?? BACKGROUND_MS);
    do {
      const url = await (io.ownService ?? ownRunningService)(home);
      if (url !== undefined) return url;
      await sleep(500);
    } while (Date.now() < until);
  } catch {
    // Falls through to taking away what was made here; there was no service before.
  }
  await where.removeService(home).catch(() => undefined);
  return undefined;
}

/** Opens the start page when asked to and it can; otherwise prints its address and a one-time code. */
async function showPage(
  home: HomePath,
  operatorUrl: string,
  opts: { open?: boolean },
  io: SetupBrowserIo,
  howToStop: string,
): Promise<void> {
  if (opts.open !== true || io.openPage === undefined || !hasDesktop(io.env, io.platform)) {
    return await printPairing(home, operatorUrl, io, howToStop);
  }
  const { url } = wizardAddress(operatorUrl);
  io.write(`\nOpening Cardea in your browser. If nothing opens, go to:\n\n    ${url}\n\n${howToStop}`);
  io.openPage(url);
}

/** The start page address and a one-time code, for the receptionists there are now. */
async function printPairing(home: HomePath, operatorUrl: string, io: SetupBrowserIo, howToStop: string): Promise<void> {
  const receptionists = (await io.services.listReceptionists(home)).map((r) => String(r.slug));
  const { url, everyAddress } = wizardAddress(operatorUrl);
  const code = createPairing(home, { receptionists, name: null });
  io.write(
    `\nOpen ${url}\n\nOn this computer the page opens signed in. If it asks for a code, or from another device, use this one:\n\n    ${formatCode(code)}\n\n` +
      `It works once, within ${PAIRING_TTL_MS / 60_000} minutes. If it runs out, run \`cardea ui pair\` in another terminal window for a new one.\n` +
      (everyAddress
        ? "The operator listener answers on every address: from another device, use this machine's network address instead of 127.0.0.1.\n"
        : '') +
      howToStop,
  );
}

export async function runSetupBrowser(opts: { home?: string; open?: boolean }, io: SetupBrowserIo): Promise<void> {
  // PANT-3695: Install Cardea.app has no terminal. With --open on a desktop no code is ever printed, so the page of a
  // Cardea that already runs in the background may be opened from there; starting one is still for a terminal.
  const opensOnly = opts.open === true && io.openPage !== undefined && hasDesktop(io.env, io.platform);
  if (!io.isTerminal && !opensOnly) {
    throw new Error(
      'Refusing to print a pairing code: standard output is not a terminal, so the code could end up in a file or a log. ' +
        'Run `cardea setup browser` in an interactive terminal.',
    );
  }
  const home = resolveHome({ flag: opts.home, env: io.env });

  // A normal install already runs the service: pair a browser with it and start nothing.
  const running = await (io.ownService ?? ownRunningService)(home);
  if (running !== undefined) {
    io.write(`Cardea is already running at ${running}.\n`);
    await showPage(home, running, opts, io, 'Cardea keeps running in the background; nothing was started here.\n');
    return;
  }

  if (!io.isTerminal) {
    throw new Error(
      'Cardea is not running in the background, so there is no page to open and nothing was started. ' +
        'Run `cardea setup browser` in a terminal.',
    );
  }
  if (io.startService === undefined) throw new Error('This program cannot start the service.');
  const prepared = await (io.prepare ?? prepareInstance)(home);
  if (!prepared.ok) throw new Error(prepared.reason);

  if (opts.open === true && hasDesktop(io.env, io.platform)) {
    const url = await runInBackground(home, io);
    if (url !== undefined) {
      const stays =
        'Cardea runs in the background and starts again when you log in. You can close this window.\n' +
        'To stop it for good: cardea where service remove\n';
      await showPage(home, url, opts, io, stays);
      return;
    }
  }

  const logFile = join(home, SETUP_BROWSER_LOG);
  const service = await io.startService(home, { logFile });
  io.write(
    service.receptionists.length === 0
      ? `Cardea is running at ${service.operatorUrl}\nNo receptionist yet: the page in your browser sets up the first one.\n`
      : formatStarted(service),
  );
  // Read after the start, so the session reaches exactly the receptionists there are now.
  await showPage(
    home,
    service.operatorUrl,
    opts,
    io,
    `Keep this window open while you use Cardea: it runs here, and its log is in ${logFile}. Ctrl-C stops it; \`cardea start\` runs it again.\n`,
  );
}
