// `cardea character flayr link` (s20-flayr-link): links the install's Flayr account with a device code. It is no
// operation (written exclusion `character.flayr.link`): a person starts it, here at a terminal or in the signed-in
// browser's own route, never an API token or a model. It prints the short code and Flayr's link page, opens that
// page when it can, and waits until Flayr hands over the key, which goes to the install's secrets and is never
// printed.
import { execFile } from 'node:child_process';
import { type FlayrLinkClock, linkFlayr } from '../../character/flayr-link.js';
import { resolveHome } from '../../home/resolve.js';

export interface FlayrLinkIo {
  env: NodeJS.ProcessEnv;
  /** True when stdout and stdin are a terminal. */
  isTerminal: boolean;
  write(text: string): void;
  /** Opens Flayr's link page; absent: the page is printed only. */
  open?(url: string): void;
  clock?: FlayrLinkClock;
  signal?: AbortSignal;
}

/** Opens `url` in the default browser, best effort; a failure leaves the printed address. */
export function openInBrowser(url: string): void {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
  try {
    execFile(command, [url], { timeout: 10_000 }, () => undefined).unref();
  } catch {
    // The address is printed; the person opens it.
  }
}

const ENDS = {
  linked: 'Linked. The Flayr key is stored for this install; it is never shown. Next: cardea character list',
  expired: 'The code expired before it was approved. Nothing was stored. Run cardea character flayr link again.',
  denied: 'The link was turned down on Flayr. Nothing was stored.',
} as const;

export async function runFlayrLink(opts: { home?: string }, io: FlayrLinkIo): Promise<'linked' | 'expired' | 'denied'> {
  if (!io.isTerminal) {
    throw new Error(
      'Refusing to start a Flayr link: standard input and output are not a terminal. A person starts a link, ' +
        'here or with "Link Flayr" in the operator UI. To give a key instead, run `cardea init` and paste it.',
    );
  }
  const home = resolveHome({ flag: opts.home, env: io.env });
  const end = await linkFlayr(
    home,
    (code) => {
      io.write(
        `Approve Cardea on Flayr with this code: ${code.user_code}\n` +
          `Open ${code.verification_uri_complete}\n` +
          'Check that Flayr shows the same code. The code lasts ten minutes. Waiting for Flayr...\n',
      );
      io.open?.(code.verification_uri_complete);
    },
    { ...(io.clock ? { clock: io.clock } : {}), ...(io.signal ? { signal: io.signal } : {}) },
  );
  io.write(`${ENDS[end]}\n`);
  return end;
}
