// The operator's own https address as a public-address provider: no process, the address is the input.

import { TunnelError, type TunnelHandle, type TunnelProvider } from './port.js';

/**
 * Validates an own public address and returns it without a trailing slash. The rules: the URL parses, uses
 * https, and carries no credentials, query or fragment. Throws a TunnelError (`invalid_own_url`) naming the
 * rule that failed.
 */
export function validateOwnUrl(input: string): string {
  const reject = (rule: string) =>
    new TunnelError('invalid_own_url', `The public address must ${rule}; got an address that does not.`);
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw reject('be an absolute https URL');
  }
  if (url.protocol !== 'https:') throw reject('use https');
  if (url.username !== '' || url.password !== '') throw reject('not contain credentials (user or password)');
  if (url.search !== '' || input.includes('?')) throw reject('not contain a query');
  if (url.hash !== '' || input.includes('#')) throw reject('not contain a fragment');
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** A provider that returns the validated own address; starting and stopping it do nothing. */
export function ownUrlProvider(input: string): TunnelProvider {
  const publicUrl = validateOwnUrl(input);
  return {
    id: 'own_url',
    async start(): Promise<TunnelHandle> {
      return {
        publicUrl,
        onUrlChange() {
          // A fixed address never changes.
        },
        async stop() {},
      };
    },
  };
}
