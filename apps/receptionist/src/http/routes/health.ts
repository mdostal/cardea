import type { FastifyInstance } from 'fastify';

/** `GET /health`: liveness with the application version; needs no token. */
export function registerHealthRoute(server: FastifyInstance, version: string): void {
  const body = { status: 'ok', service: 'cardea', version } as const;
  server.get('/health', async () => body);
}
