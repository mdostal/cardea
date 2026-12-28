// Whether a port of this computer is free (PANT-3663 follow-up): another program may hold the port the next Cardea
// would get, and a service given it never answers. The list of Cardea services alone does not show that.
import { createServer } from 'node:net';

export type PortFree = (port: number) => Promise<boolean>;

/** Tries to listen on 127.0.0.1 for a moment. Under CARDEA_TEST=1 every port counts as free unless a test says. */
export const portFree: PortFree = (port) => (process.env.CARDEA_TEST === '1' ? Promise.resolve(true) : probePort(port));

export function probePort(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen({ port, host: '127.0.0.1', exclusive: true }, () => server.close(() => resolve(true)));
  });
}
