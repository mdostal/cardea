import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { statusEntry } from '../../operations/status-schema.js';

export type StatusEntry = z.infer<typeof statusEntry>;
export interface StatusRouteDeps {
  listReceptionists(): Promise<StatusEntry[]>;
}

/** The authenticated compatibility alias is omitted from the canonical operation inventory. */
export function registerStatusAlias(
  app: FastifyInstance,
  output: z.ZodType,
  getStatus: (request: FastifyRequest) => Promise<unknown>,
) {
  app.get('/status', { schema: { hide: true, response: { 200: output } } }, getStatus);
}

/** Minimal listeners without the control plugin use the same field allowlist. */
export function registerStatusRoute(app: FastifyInstance, deps: StatusRouteDeps): void {
  const entry = statusEntry.strip();
  app.get('/api/v1/status', async () => ({
    receptionists: (await deps.listReceptionists()).map((row) => entry.parse(row)),
  }));
}
