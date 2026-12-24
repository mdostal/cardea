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

import { formatStarted } from '../../cli/output.js';
import { createPairing, formatCode, PAIRING_TTL_MS } from '../../control/ui/pairing.js';
import { type PrepareResult, prepareInstance } from '../../core/init.js';
import { type HomePath, resolveHome } from '../../home/resolve.js';
import type { RunningService } from '../commander.js';
import type { OperationServices } from '../types.js';

/** The start page of a new install, under the operator UI: set up by chatting or step by step (PANT-3394). */
export const SETUP_WIZARD_PATH = '/ui/start';

export interface SetupBrowserIo {
  env: NodeJS.ProcessEnv;
  /** True when stdout and stdin are a terminal. */
  isTerminal: boolean;
  services: Pick<OperationServices, 'listReceptionists'>;
  /** Starts the service on the home and leaves it running (`CliRuntime.startService`). */
  startService?(home: HomePath): Promise<RunningService>;
  /** Prepares the home; tests leave it out. */
  prepare?(home: HomePath): Promise<PrepareResult>;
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

export async function runSetupBrowser(opts: { home?: string }, io: SetupBrowserIo): Promise<void> {
  if (!io.isTerminal) {
    throw new Error(
      'Refusing to print a pairing code: standard output is not a terminal, so the code could end up in a file or a log. ' +
        'Run `cardea setup browser` in an interactive terminal.',
    );
  }
  if (io.startService === undefined) throw new Error('This program cannot start the service.');
  const home = resolveHome({ flag: opts.home, env: io.env });
  const prepared = await (io.prepare ?? prepareInstance)(home);
  if (!prepared.ok) throw new Error(prepared.reason);

  const service = await io.startService(home);
  io.write(
    service.receptionists.length === 0
      ? `Cardea is running at ${service.operatorUrl}\nNo receptionist yet: the page in your browser sets up the first one.\n`
      : formatStarted(service),
  );

  // Read after the start, so the session reaches exactly the receptionists there are now.
  const receptionists = (await io.services.listReceptionists(home)).map((r) => String(r.slug));
  const { url, everyAddress } = wizardAddress(service.operatorUrl);
  const code = createPairing(home, { receptionists, name: null });
  io.write(
    `\nOpen ${url} and sign in with this code:\n\n    ${formatCode(code)}\n\n` +
      `It works once, within ${PAIRING_TTL_MS / 60_000} minutes. If it runs out, run \`cardea ui pair\` in another terminal window for a new one.\n` +
      (everyAddress
        ? "The operator listener answers on every address: from another device, use this machine's network address instead of 127.0.0.1.\n"
        : '') +
      'Where the page needs a key, it shows the command to type; run it in another terminal window.\n' +
      'Keep this window open while you use Cardea: it runs here. Ctrl-C stops it; `cardea start` runs it again.\n',
  );
}
