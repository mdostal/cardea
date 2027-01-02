import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { version } from '../../core/version.js';
import { type BearerCaller, callerOf } from '../../http/auth.js';
import { registerStatusAlias } from '../../http/routes/status.js';
import { createDeniedAuditLimiter, type DeniedAuditLimiter } from '../../log/audit.js';
import { createOperationContext } from '../../operations/context.js';
import {
  assertReceptionistAllowed,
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
import { isStoreFailure } from '../../store/sqlite.js';
import { updateStatus } from '../../update/status.js';
import { gateApprovalRequired } from '../approvals/gate.js';
import type { ApprovalsPort } from '../approvals/port.js';
import { createTerminalApprovals } from '../approvals/terminal.js';
import { recordDeniedAudit } from '../audit.js';
import { checkSurfaceConfirm, extendInputWithConfirm } from '../confirm.js';
import { EXCLUSIONS } from '../exclusions.js';
import { operationsForScopes } from '../guards.js';
import {
  BROWSER_ASKS_AS,
  browserAsksOnly,
  browserDecides,
  browserMayCall,
  browserRefusal,
  heldCalendarLink,
  holdsProtectedValue,
  NO_SECRETS_FROM_A_BROWSER,
} from '../ui/browser-operations.js';
import { buildUntrustedEnvelope, envelopeResponseSchema } from '../untrusted.js';
import { apiError } from './errors.js';
import { registerOpenApi } from './openapi.js';

/** Operations whose `preview` data URL is answered as the image's own bytes to `Accept: image/*`. */
const IMAGE_OPERATIONS = new Set(['character.gallery', 'character.flayr.still']);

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

/**
 * A browser session that reaches every receptionist holds the install (D110), as it does when it decides an
 * approval: it may ask for an install-wide change, or one that names no receptionist (a library character).
 * One paired for some receptionists still may not.
 */
async function withInstallReach(
  binding: TokenBinding,
  caller: BearerCaller,
  op: AnyOperation,
  body: unknown,
  deps: ApiDeps,
): Promise<TokenBinding> {
  if (caller.kind !== 'ui' || binding.receptionists === 'all') return binding;
  // The whole list of assistants too, so a copy not yet on a role is seen by who made it (PANT-3532).
  const whole = op.installWide === true || op.name === 'assistants.list';
  if (op.name !== 'calls.show' && !whole && !namesNoReceptionist(op, body)) return binding;
  const reach = binding.receptionists;
  if (
    op.name === 'calls.show' &&
    (!body ||
      typeof body !== 'object' ||
      !('slug' in body) ||
      typeof body.slug !== 'string' ||
      !reach.includes(body.slug))
  )
    return binding;
  const slugs = (await deps.services.listReceptionists(deps.home)).map((row) => row.slug);
  return slugs.every((slug) => reach.includes(slug)) ? { ...binding, receptionists: 'all' } : binding;
}

function namesNoReceptionist(op: AnyOperation, body: unknown): boolean {
  if (op.slugArg === undefined || body === null || typeof body !== 'object') return false;
  return (body as Record<string, unknown>)[op.slugArg] === undefined;
}

/** Encapsulate the compilers, Swagger inventory and fallback under the operator API prefix. */
export function createApiPlugin(ops: OperationRegistry, deps: ApiDeps): FastifyPluginAsync {
  assertSlugArgWrapped(ops);
  const approvals = deps.approvals ?? createTerminalApprovals({ home: deps.home, ops, services: deps.services });
  const deniedLimiter = deps.deniedAuditLimiter ?? createDeniedAuditLimiter();
  return async (server) => {
    server.get('/.well-known/pantheon-update', async () => {
      const settings = await deps.services.update?.settings(deps.home);
      return updateStatus(deps.home, version, !!settings && settings.mode !== 'off', settings?.available);
    });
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
        // A write the database refused is not the caller's mistake; what the database said stays here.
        app.setErrorHandler((error, _request, reply) =>
          apiError(reply, isStoreFailure(error) ? 'internal_error' : 'invalid_input'),
        );
        await registerOpenApi(app);

        for (const op of ops.operations) {
          if (!op.surfaces.api || EXCLUSIONS.some((e) => e.name === op.name && !e.api)) continue;
          if (op.name === 'status.get') {
            registerStatusAlias(app, op.output, async (request) => {
              const caller = callerOf(request);
              const ctx = createOperationContext({ ...deps, via: 'api' });
              return caller === undefined
                ? op.handler(ctx, op.input.parse({}))
                : bindOperations(ops, tokenBindingFor(caller)).invoke(ctx, op.name, {});
            });
          }
          app.post(
            `/operations/${op.name}`,
            {
              bodyLimit: op.inputByteCap ?? 64 * 1024,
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
              const binding = await withInstallReach(tokenBindingFor(caller), caller, op, request.body, deps);
              const bound = bindOperations(ops, binding);
              // A new receptionist's calendar link is the one protected value a browser may send (D41):
              // it leaves the answers here and only waits with the calendar's pending approval.
              const calendarLink =
                caller.kind === 'ui' ? heldCalendarLink(op, request.body, deps.services.wizard?.registry) : undefined;
              const held = calendarLink?.held;
              const ctx = createOperationContext({
                ...deps,
                via: 'api',
                actor: 'operator',
                tokenId: binding.id,
                ...(caller.kind === 'ui' || caller.kind === 'token'
                  ? { scopes: caller.scopes as readonly OperationScope[] }
                  : {}),
                ...(held !== undefined && held.size > 0 ? { secrets: held } : {}),
              });
              // Strip surface confirm before approval gating so `approval_required` operations
              // always create a pending approval even when `confirm` is supplied (B6b.8).
              const rawBody = calendarLink?.input ?? request.body;
              const bodyWithoutConfirm =
                rawBody !== null && typeof rawBody === 'object' && !Array.isArray(rawBody) && 'confirm' in rawBody
                  ? (() => {
                      const { confirm: _c, ...rest } = rawBody as Record<string, unknown>;
                      return rest;
                    })()
                  : rawBody;
              // Before anything is stored, also as a pending approval: a token limited to some
              // receptionists names one of them, and a browser sends no protected value.
              try {
                assertReceptionistAllowed(op, bodyWithoutConfirm, binding);
              } catch (error) {
                if (!(error instanceof ForbiddenOperationError)) throw error;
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
              if (caller.kind === 'ui' && holdsProtectedValue(op, bodyWithoutConfirm, deps.services.wizard?.registry)) {
                return apiError(reply, 'invalid_input', NO_SECRETS_FROM_A_BROWSER);
              }
              const notFromABrowser = caller.kind === 'ui' ? browserRefusal(op, bodyWithoutConfirm) : undefined;
              if (notFromABrowser !== undefined) return apiError(reply, 'invalid_input', notFromABrowser);
              // A fixed refusal comes before an approval is created for what it refuses (PANT-3021).
              const refused = op.refuse?.(bodyWithoutConfirm as never);
              if (refused !== undefined) return apiError(reply, 'invalid_input', refused);
              // Answers that could not work are refused with the reason, before a person is asked (PANT-3396).
              // From a browser, an operation that only stores another's pending approval is asked as that one.
              const askedAs = caller.kind === 'ui' ? BROWSER_ASKS_AS[op.name] : undefined;
              const gateOp = (askedAs !== undefined ? ops.get(askedAs) : undefined) ?? op;
              let gated: Awaited<ReturnType<typeof gateApprovalRequired>>;
              try {
                gated =
                  caller.kind === 'ui' && browserDecides(op)
                    ? { gated: false }
                    : await gateApprovalRequired({
                        op: gateOp,
                        input: bodyWithoutConfirm,
                        surface: 'api',
                        approvals,
                        check: { home: deps.home, services: deps.services },
                        ...(held !== undefined ? { held } : {}),
                        ...(caller.kind === 'ui' && browserAsksOnly(op) ? { always: true } : {}),
                        // Who asked, so a person can approve several from one helper together (PANT-3542).
                        requester: caller.kind === 'ui' ? 'ui' : `token:${binding.id}`,
                      });
              } catch (error) {
                if (error instanceof RefusedOperationError) return apiError(reply, 'invalid_input', error.message);
                throw error;
              }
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
                // The call card needs only the count. Keep entry metadata and marked text off the wire.
                if (caller.kind === 'ui' && op.name === 'knowledge.list') {
                  const { entries } = parsed as { entries: unknown[] };
                  return { data: { count: entries.length }, untrusted: {} };
                }
                // Content negotiation happens after the usual scope, slug and session checks.
                if (IMAGE_OPERATIONS.has(op.name) && request.headers.accept === 'image/*') {
                  const { preview } = parsed as { preview: string | null };
                  const mime = preview?.match(/^data:(image\/(?:png|jpeg|webp));base64,/)?.[1];
                  if (!preview || !mime) return (reply as FastifyReply).code(404).send();
                  return reply
                    .header('x-content-type-options', 'nosniff')
                    .type(mime)
                    .send(Buffer.from(preview.slice(preview.indexOf(',') + 1), 'base64'));
                }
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

// A browser session may call what `BROWSER_OPERATIONS` names; of the rest, an `admin` operation answers
// that it needs the terminal. A scoped token is checked against `operationsForScopes`.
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
    if (
      (op.name === 'dm.intake' || op.name === 'desk.intake') &&
      !/^(?:127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/.test(request.ip)
    )
      return apiError(reply, 'forbidden');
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
    if (browserMayCall(op, caller.scopes)) return;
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
    await recordDeniedAudit(deniedLimiter, {
      home,
      bucketKey: caller.id,
      via: 'api',
      deniedCode: 'forbidden',
      operation: op.name,
      tokenId: caller.id,
    });
    return apiError(reply, 'forbidden');
  };
}

function browserConfirmation(reply: FastifyReply, confirm: string) {
  return reply.code(409).send({ error: { code: 'confirm_required', message: 'Confirmation required', confirm } });
}
