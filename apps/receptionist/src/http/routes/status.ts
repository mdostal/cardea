import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

const statusEntry = z.object({
  slug: z.string(),
  brand: z.string(),
  state: z.enum(['ready', 'blocked']),
  reason: z.string().optional(),
});

/** One receptionist as the status route shows it. */
export type StatusEntry = z.infer<typeof statusEntry>;

export interface StatusRouteDeps {
  /** Injected by the composition root, so `http/` imports no store. */
  listReceptionists(): Promise<StatusEntry[]>;
}

/**
 * `GET /api/v1/status`: the receptionists and their state; needs the bearer token (see `auth.ts`).
 * Trust rule: the route reads receptionists only through the injected function, and sends the four
 * status fields and nothing else the function may have returned.
 */
export function registerStatusRoute(app: FastifyInstance, deps: StatusRouteDeps): void {
  app.get('/api/v1/status', async () => ({
    receptionists: (await deps.listReceptionists()).map((entry) => statusEntry.parse(entry)),
  }));
}
