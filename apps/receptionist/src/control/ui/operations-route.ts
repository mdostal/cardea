// `POST /api/v1/operations/:name` for the operator UI (ui-auth-session). This is an interim slice of
// the operator API the operator-ui plan expects from f6b: it serves the operations listed in
// `UI_API_OPERATIONS` only (today the browser-session ones), with the envelope the UI client reads
// (`{data, untrusted}`; `{error:{code, message, confirm?}}`). Trust rules: the bearer check runs first
// (registerBearerAuth); the operator token holds every scope, a `ui` token only its record's; an
// `admin` operation is never run for a `ui` token (`approval_required`, nothing changes; the pending
// approval form comes with f6b-approvals); a confirmation is given only by sending back its exact text.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import type { HomePath } from '../../home/resolve.js';
import type { BearerCaller } from '../../http/auth.js';
import { createOperationContext } from '../../operations/context.js';
import { ConfirmationRequiredError, OperationError } from '../../operations/registry.js';
import type { OperationRegistry, OperationScope, OperationServices } from '../../operations/types.js';

export const OPERATIONS_ROUTE = '/api/v1/operations/:name';

/** The operations this interim route serves. */
export const UI_API_OPERATIONS = ['ui.sessions.list', 'ui.sessions.revoke'] as const;

function fail(reply: FastifyReply, status: number, code: string, message: string, confirm?: string) {
  return reply.code(status).send({ error: { code, message, ...(confirm === undefined ? {} : { confirm }) } });
}

export interface OperationsRouteDeps {
  home: HomePath;
  registry: OperationRegistry;
  services: OperationServices;
  /** The caller the bearer check recorded. */
  callerOf(request: unknown): BearerCaller | undefined;
}

export function registerOperationsRoute(app: FastifyInstance, deps: OperationsRouteDeps): void {
  const served = new Set<string>(UI_API_OPERATIONS);
  app.post(OPERATIONS_ROUTE, { bodyLimit: 64 * 1024 }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const caller = deps.callerOf(request);
    if (caller === undefined) return fail(reply, 401, 'unauthorized', 'Sign in again.');
    const { name } = request.params as { name: string };
    const op = deps.registry.get(name);
    const held: readonly OperationScope[] | undefined =
      caller.kind === 'operator' ? undefined : (caller.scopes as readonly OperationScope[]);
    // Checked before whether this route serves it, so a `ui` token never learns more about an
    // approval-required operation than that it needs the terminal.
    if (held !== undefined && op?.scopes.includes('admin')) {
      return fail(reply, 403, 'approval_required', 'This needs the operator to approve it at the terminal.');
    }
    if (op === undefined || !served.has(name)) return fail(reply, 404, 'not_found', 'There is no such operation here.');
    if (held !== undefined && !op.scopes.every((scope) => held.includes(scope))) {
      return fail(reply, 403, 'forbidden', 'This session may not do that.');
    }
    const input = (request.body ?? {}) as Record<string, unknown>;
    const ctx = createOperationContext({
      home: deps.home,
      via: 'api',
      services: deps.services,
      ...(held === undefined ? {} : { scopes: held }),
    });
    try {
      const data = await deps.registry.invoke(ctx, name, input, { confirmed: false });
      return reply.send({ data, untrusted: {} });
    } catch (error) {
      if (error instanceof ConfirmationRequiredError) {
        return fail(reply, 409, 'confirm_required', error.message, error.description);
      }
      if (error instanceof ZodError) return fail(reply, 400, 'invalid_input', 'The input was not valid.');
      if (error instanceof OperationError) return fail(reply, 400, 'operation_failed', error.message);
      throw error;
    }
  });
}
