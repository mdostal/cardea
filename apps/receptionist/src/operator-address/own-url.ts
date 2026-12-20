// own_url: an https address the operator already runs in front of the operator listener on their own
// network (a reverse proxy with a certificate their devices trust). Cardea changes nothing there; it
// only refuses an address that is not https, has a path, or resolves to a public IP (D92): an operator
// address is never on the internet.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { OperatorAddressError, type OperatorAddressProvider } from './port.js';
import { isPrivateAddress } from './private-ip.js';

/** Every address a host name resolves to; the default asks the system resolver. */
export type Resolver = (host: string) => Promise<string[]>;

export const systemResolver: Resolver = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((entry) => entry.address);

/** `input` as an https origin (`https://name[:port]`), or an `invalid_url` error saying why not. */
export function parseOperatorUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new OperatorAddressError('invalid_url', 'The address is not a web address like https://cardea.home.example.');
  }
  if (url.protocol !== 'https:') {
    throw new OperatorAddressError(
      'invalid_url',
      'The address must start with https://, so a phone treats it as a secure site.',
    );
  }
  if (url.username !== '' || url.password !== '') {
    throw new OperatorAddressError('invalid_url', 'The address must not hold a user name or password.');
  }
  if ((url.pathname !== '/' && url.pathname !== '') || url.search !== '' || url.hash !== '') {
    throw new OperatorAddressError(
      'invalid_url',
      'The address must be the bare https address (no path, query or #part): the operator listener is served at its root.',
    );
  }
  return url.origin;
}

/**
 * Refuses `url` unless every address its host resolves to is private to the operator's network. An IP
 * literal is judged as it is; a name that does not resolve is refused, since nothing could be checked.
 */
export async function assertPrivateAddress(url: string, resolve: Resolver = systemResolver): Promise<void> {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  let addresses: string[];
  if (isIP(host) !== 0) {
    addresses = [host];
  } else {
    try {
      addresses = await resolve(host);
    } catch {
      addresses = [];
    }
  }
  if (addresses.length === 0) {
    throw new OperatorAddressError(
      'unresolved',
      `${host} does not resolve from this machine, so Cardea cannot tell whether it stays on your network.`,
    );
  }
  const exposed = addresses.find((address) => !isPrivateAddress(address));
  if (exposed !== undefined) {
    throw new OperatorAddressError(
      'public_ip',
      `${host} resolves to the public address ${exposed}. The operator address must stay on your own network, never on the internet; use an address that resolves to a private one, or Tailscale.`,
    );
  }
}

/** The own_url adapter: checks the address and changes nothing, so there is nothing to undo. */
export function ownUrlProvider(input: string, resolve: Resolver = systemResolver): OperatorAddressProvider {
  return {
    id: 'own_url',
    async prepare() {
      const url = parseOperatorUrl(input);
      await assertPrivateAddress(url, resolve);
      return { url };
    },
  };
}
