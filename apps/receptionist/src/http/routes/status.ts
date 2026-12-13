import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import { createOperationContext } from '../../operations/context.js';
import { statusGetOperation } from '../../operations/ops/status.js';
import type { AnyOperation, OperationContext } from '../../operations/types.js';

export type StatusEntry = z.infer<typeof statusGetOperation.output>['receptionists'][number];
export interface StatusRouteDeps {
  listReceptionists(): Promise<StatusEntry[]>;
}

/** The authenticated compatibility alias is omitted from the canonical operation inventory. */
export function registerStatusAlias(
  app: FastifyInstance,
  op: AnyOperation,
  deps: Pick<OperationContext, 'home' | 'services'>,
) {
  app.get('/status', { schema: { hide: true, response: { 200: op.output } } }, async () =>
    op.handler(createOperationContext({ ...deps, via: 'api' }), op.input.parse({})),
  );
}

/** Minimal listeners without the control plugin use the same field allowlist. */
export function registerStatusRoute(app: FastifyInstance, deps: StatusRouteDeps): void {
  const entry = statusGetOperation.output.shape.receptionists.element.strip();
  app.get('/api/v1/status', async () => ({
    receptionists: (await deps.listReceptionists()).map((row) => entry.parse(row)),
  }));
}
