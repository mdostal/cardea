import { get } from 'node:https';
import { isIP } from 'node:net';
import Fastify from 'fastify';
import type { HomePath } from '../home/resolve.js';
import type { Fetcher } from '../tunnel/check.js';
import { addressCheckMount } from './check.js';
import { systemResolver } from './own-url.js';
import type { OperatorListener } from './port.js';
import { isPrivateAddress } from './private-ip.js';

// Resolve once per connection and pin the socket to a private answer. Keep the original
// hostname for certificate verification and Host. Never follow redirects or reuse a socket.
export const privateProbe: Fetcher = async (url, { signal }) => {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : await systemResolver(host);
  const address = addresses[0];
  if (!address || !addresses.every(isPrivateAddress)) throw new Error('Expected a private address');
  return new Promise((resolve, reject) => {
    get(
      url,
      {
        agent: false,
        signal,
        autoSelectFamily: false,
        lookup: (_host, _opts, done) => done(null, address, isIP(address)),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('error', reject);
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 1024) res.destroy(new Error('Oversized address check'));
          else chunks.push(chunk);
        });
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 500,
            text: async () => Buffer.concat(chunks).toString(),
            arrayBuffer: async () => Uint8Array.from(Buffer.concat(chunks)).buffer,
          }),
        );
      },
    ).on('error', reject);
  });
};

// During first setup the service does not run yet. Bind only its nonce route, on the same
// operator port, for the duration of the probe. Never substitute the public listener.
export async function withCheckListener<T>(
  home: HomePath,
  listener: OperatorListener,
  run: () => Promise<T>,
): Promise<T> {
  const server = Fastify({ exposeHeadRoutes: false });
  addressCheckMount(home).register(server);
  try {
    await server.listen({
      host: listener.host === '0.0.0.0' || listener.host === '::' ? '127.0.0.1' : listener.host,
      port: listener.port,
    });
    return await run();
  } finally {
    await server.close();
  }
}
