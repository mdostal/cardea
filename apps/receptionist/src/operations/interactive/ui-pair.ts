// `cardea ui pair [--receptionist <slug>]… [--name <label>]` (ui-auth-session, UI.28). It prints the
// operator UI address and a one-time pairing code, so it is not an operation and has no API or MCP
// form; it is listed in operations/exclusions.ts. Trust rules: it runs only when stdout and stdin are
// a terminal, so the code never lands in a file or a log; the code is printed once and only its
// digest is stored; a new code replaces an unused one.

import { createPairing, formatCode, PAIRING_TTL_MS } from '../../control/ui/pairing.js';
import { approveView } from '../../control/ui/view-approval.js';
import { resolveListenConfig } from '../../core/listen-config.js';
import { resolveHome } from '../../home/resolve.js';
import { UI_DEVICE_LABEL } from '../../home/token.js';
import type { OperationServices } from '../types.js';

export interface UiPairIo {
  env: NodeJS.ProcessEnv;
  /** True when stdout and stdin are a terminal. */
  isTerminal: boolean;
  services: Pick<OperationServices, 'listReceptionists'>;
  write(text: string): void;
}

const WILDCARDS = new Set(['0.0.0.0', '::']);

/** The address the browser opens: the operator listener's `/ui/`. */
export function uiAddress(env: NodeJS.ProcessEnv): { url: string; everyAddress: boolean } {
  const { host, port } = resolveListenConfig(env).operator;
  const everyAddress = WILDCARDS.has(host);
  const name = everyAddress ? '127.0.0.1' : host.includes(':') ? `[${host}]` : host;
  return { url: `http://${name}:${port}/ui/`, everyAddress };
}

export async function runUiPair(
  opts: { home?: string; approveJoinerSignIn?: string; receptionist?: string[]; name?: string },
  io: UiPairIo,
): Promise<void> {
  if (!io.isTerminal) {
    throw new Error(
      'Refusing to print a pairing code: standard output is not a terminal, so the code could end up in a file or a log. ' +
        'Run `cardea ui pair` in an interactive terminal.',
    );
  }
  if (opts.name !== undefined && !UI_DEVICE_LABEL.test(opts.name)) {
    throw new Error('--name must be 1 to 64 printable characters.');
  }
  const home = resolveHome({ flag: opts.home, env: io.env });
  const known = (await io.services.listReceptionists(home)).map((r) => String(r.slug));
  if (opts.approveJoinerSignIn !== undefined) {
    const slug = opts.approveJoinerSignIn;
    if (opts.name || opts.receptionist || !known.includes(slug))
      throw new Error('Specify one known receptionist with --approve-joiner-sign-in alone.');
    io.write(
      `Approve one remote Google sign-in for ${slug}. Enter this code only in the signed-in operator UI within five minutes.\n${approveView(home, slug)}\n`,
    );
    return;
  }
  const chosen =
    opts.receptionist === undefined || opts.receptionist.length === 0 ? known : [...new Set(opts.receptionist)];
  const unknown = chosen.filter((slug) => !known.includes(slug));
  if (unknown.length > 0) {
    throw new Error(`No receptionist ${unknown.join(', ')}. Run \`cardea receptionist list\` to see them.`);
  }
  const { url, everyAddress } = uiAddress(io.env);
  const code = createPairing(home, { receptionists: chosen, name: opts.name ?? null });
  io.write(
    `Open ${url} and sign in with this code:\n\n    ${formatCode(code)}\n\n` +
      `It works once, within ${PAIRING_TTL_MS / 60_000} minutes, for ${chosen.length === 0 ? 'no receptionist' : chosen.join(', ')}.\n` +
      (everyAddress
        ? "The operator listener answers on every address: from another device, use this machine's network address instead of 127.0.0.1.\n"
        : ''),
  );
}
