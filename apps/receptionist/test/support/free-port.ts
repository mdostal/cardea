// A loopback port chosen by the test, so nothing depends on the operator default 8752
// being free: a real Cardea may be listening there on the same machine.
import { createServer } from 'node:net';

/** A loopback port nothing listens on: the system hands one out, and it is let go at once. */
export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, resolve);
  });
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (address === null || typeof address === 'string') throw new Error('no port');
  return address.port;
}
