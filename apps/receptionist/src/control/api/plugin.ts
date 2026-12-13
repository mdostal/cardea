import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { type BearerCaller, callerOf } from '../../http/auth.js';
import { registerStatusAlias } from '../../http/routes/status.js';
import { createDeniedAuditLimiter, type DeniedAuditLimiter } from '../../log/audit.js';
import { createOperationContext } from '../../operations/context.js';
import {
  assertSlugArgWrapped,
  bindOperations,
  ConfirmationRequiredError,
  ForbiddenOperationError,
  RefusedOperationError,
  type TokenBinding,
} from '../../operations/registry.js';
import {
  type AnyOperation,
  OPERATION_SCOPES,
  type OperationContext,
  type OperationRegistry,
  type OperationScope,
} from '../../operations/types.js';
import { gateApprovalRequired } from '../approvals/gate.js';
import type { ApprovalsPort } from '../approvals/port.js';
import { createTerminalApprovals } from '../approvals/terminal.js';
import { recordDeniedAudit } from '../audit.js';
import { checkSurfaceConfirm, extendInputWithConfirm } from '../confirm.js';
import { EXCLUSIONS } from '../exclusions.js';
import { operationsForScopes } from '../guards.js';
import { buildUntrustedEnvelope, envelopeResponseSchema } from '../untrusted.js';
import { apiError } from './errors.js';
import { registerOpenApi } from './openapi.js';

type ApiDeps = Pick<OperationContext, 'home' | 'services'> & {
  approvals?: ApprovalsPort;
  deniedAuditLimiter?: DeniedAuditLimiter;
};

function tokenBindingFor(caller: BearerCaller): TokenBinding {
  if (caller.kind === 'operator') {
    return { id: caller.id ?? 'operator', scopes: OPERATION_SCOPES, receptionists: 'all' };
  }
  return {
    id: caller.id,
    scopes: caller.scopes as readonly OperationScope[],
    receptionists: caller.receptionists,
  };
}

/** Encapsulate the compilers, Swagger inventory and fallback under the operator API prefix. */
export function createApiPlugin(ops: OperationRegistry, deps: ApiDeps): FastifyPluginAsync {
  assertSlugArgWrapped(ops);
  const approvals = deps.approvals ?? createTerminalApprovals({ home: deps.home, ops, services: deps.services });
  const deniedLimiter = deps.deniedAuditLimiter ?? createDeniedAuditLimiter();
  return async (server) => {
    await server.register(
      async (app) => {
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.setNotFoundHandler(async (request, reply) => {
          const caller = callerOf(request);
          const tokenId = caller ? tokenBindingFor(caller).id : undefined;
          await recordDeniedAudit(deniedLimiter, {
            home: deps.home,
            bucketKey: tokenId ?? request.ip ?? 'unknown',
            via: 'api',
            deniedCode: 'unsupported_surface',
            ...(tokenId !== undefined ? { tokenId } : {}),
          });
          return apiError(reply, 'unsupported_surface');
        });
        app.setErrorHandler((_error, _request, reply) => apiError(reply, 'invalid_input'));
        await registerOpenApi(app);

        for (const op of ops.operations) {
          if (!op.surfaces.api || EXCLUSIONS.some((e) => e.name === op.name && !e.api)) continue;
          if (op.name === 'status.get') {
            registerStatusAlias(app, op.output, async () =>
              op.handler(createOperationContext({ ...deps, via: 'api' }), op.input.parse({})),
            );
          }
          app.post(
            `/operations/${op.name}`,
            {
              bodyLimit: 64 * 1024,
              schema: {
                operationId: op.name,
                description: op.description,
                body: extendInputWithConfirm(op),
                response: { 200: envelopeResponseSchema },
              },
              preValidation: checkCaller(ops, op, deps.home, deniedLimiter),
            },
            async (request, reply) => {
              const caller = callerOf(request);
              if (!caller) {
                await recordDeniedAudit(deniedLimiter, {
                  home: deps.home,
                  bucketKey: request.ip ?? 'unknown',
                  via: 'api',
                  deniedCode: 'unauthorized',
                  operation: op.name,
                });
                return apiError(reply, 'unauthorized');
              }
              const binding = tokenBindingFor(caller);
              const bound = bindOperations(ops, binding);
              const ctx = createOperationContext({
                ...deps,
                via: 'api',
                actor: 'operator',
                tokenId: binding.id,
                ...(caller.kind === 'ui' || caller.kind === 'token'
                  ? { scopes: caller.scopes as readonly OperationScope[] }
                  : {}),
              });
              // Strip surface confirm before approval gating so `approval_required` operations
              // always create a pending approval even when `confirm` is supplied (B6b.8).
              const rawBody = request.body;
              const bodyWithoutConfirm =
                rawBody !== null && typeof rawBody === 'object' && !Array.isArray(rawBody) && 'confirm' in rawBody
                  ? (() => {
                      const { confirm: _c, ...rest } = rawBody as Record<string, unknown>;
                      return rest;
                    })()
                  : rawBody;
              const gated = await gateApprovalRequired({
                op,
                input: bodyWithoutConfirm,
                surface: 'api',
                approvals,
              });
              if (gated.gated) {
                return (reply as FastifyReply).code(202).send(gated.payload);
              }
              const confirmCheck = checkSurfaceConfirm(op, rawBody);
              if (!confirmCheck.ok) {
                await recordDeniedAudit(deniedLimiter, {
                  home: deps.home,
                  bucketKey: binding.id,
                  via: 'api',
                  deniedCode: 'confirm_required',
                  operation: op.name,
                  tokenId: binding.id,
                });
                if (caller.kind === 'ui') return browserConfirmation(reply, confirmCheck.expected);
                return apiError(reply, 'confirm_required', `Confirmation required: ${confirmCheck.expected}`);
              }
              try {
                const parsed = await bound.invoke(ctx, op.name, confirmCheck.input, {
                  confirmed: confirmCheck.confirmed,
                });
                return buildUntrustedEnvelope(op.output, parsed, {
                  ...(op.outputByteCap !== undefined ? { maxOutputBytes: op.outputByteCap } : {}),
                });
              } catch (error) {
                if (error instanceof ForbiddenOperationError) {
                  await recordDeniedAudit(deniedLimiter, {
                    home: deps.home,
                    bucketKey: binding.id,
                    via: 'api',
                    deniedCode: 'forbidden',
                    operation: op.name,
                    tokenId: binding.id,
                  });
                  return apiError(reply, 'forbidden');
                }
                if (error instanceof ConfirmationRequiredError) {
                  await recordDeniedAudit(deniedLimiter, {
                    home: deps.home,
                    bucketKey: binding.id,
                    via: 'api',
                    deniedCode: 'confirm_required',
                    operation: op.name,
                    tokenId: binding.id,
                  });
                  if (caller.kind === 'ui') return browserConfirmation(reply, error.description);
                  return apiError(reply, 'confirm_required', `Confirmation required: ${error.description}`);
                }
                if (error instanceof RefusedOperationError) return apiError(reply, 'invalid_input', error.message);
                throw error;
              }
            },
          );
        }
      },
      { prefix: '/api/v1' },
    );
  };
}

// A browser session retains its two session operations and its existing approval prompt;
// a scoped token is checked against `operationsForScopes`.
function checkCaller(
  ops: OperationRegistry,
  op: AnyOperation,
  home: OperationContext['home'],
  deniedLimiter: DeniedAuditLimiter,
) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
    const caller = callerOf(request);
    if (!caller) {
      await recordDeniedAudit(deniedLimiter, {
        home,
        bucketKey: request.ip ?? 'unknown',
        via: 'api',
        deniedCode: 'unauthorized',
        operation: op.name,
      });
      return apiError(reply, 'unauthorized');
    }
    if (caller.kind === 'operator') return;
    if (caller.kind === 'token') {
      if (!operationsForScopes(ops, caller.scopes, 'api').some((allowed) => allowed.name === op.name)) {
        await recordDeniedAudit(deniedLimiter, {
          home,
          bucketKey: caller.id,
          via: 'api',
          deniedCode: 'forbidden',
          operation: op.name,
          tokenId: caller.id,
        });
        return apiError(reply, 'forbidden');
      }
      return;
    }
    if (op.scopes.includes('admin')) {
      await recordDeniedAudit(deniedLimiter, {
        home,
        bucketKey: caller.id,
        via: 'api',
        deniedCode: 'forbidden',
        operation: op.name,
        tokenId: caller.id,
      });
      return reply.code(403).send({
        error: { code: 'approval_required', message: 'This needs the operator to approve it at the terminal.' },
      });
    }
    if (
      !['ui.sessions.list', 'ui.sessions.revoke'].includes(op.name) ||
      !op.scopes.every((scope) => caller.scopes.includes(scope))
    ) {
      await recordDeniedAudit(deniedLimiter, {
        home,
        bucketKey: caller.id,
        via: 'api',
        deniedCode: 'forbidden',
        operation: op.name,
        tokenId: caller.id,
      });
      return apiError(reply, 'forbidden');
    }
  };
}

function browserConfirmation(reply: FastifyReply, confirm: string) {
  return reply.code(409).send({ error: { code: 'confirm_required', message: 'Confirmation required', confirm } });
}
