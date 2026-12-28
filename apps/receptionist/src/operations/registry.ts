import { z } from 'zod';
import { recordOperationAudit } from '../control/audit.js';
import { denyListedUnmarkedFields, untrustedPaths as extractUntrustedPaths } from '../control/untrusted.js';
import {
  type AnyOperation,
  type ApprovalCheck,
  type InvokeOptions,
  OPERATION_SCOPES,
  type OperationConfirm,
  type OperationContext,
  type OperationRegistry,
  type OperationScope,
} from './types.js';

/** Lower-case segments of a-z, 0-9, "-" and "_", joined by dots: `init`, `receptionist.add`, `messages.mark_read`. */
const OPERATION_NAME = /^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)*$/;

/** Internal brand proving a registry was built by `createOperationRegistry` or `bindOperations`. */
const REGISTRY_WRAPPED = Symbol.for('cardea.operationRegistry.wrapped');

/** Token record shape consumed by `bindOperations` (compatible with `home/token.ts` `TokenRecord`). */
export interface TokenBinding {
  readonly id: string;
  readonly scopes: readonly OperationScope[];
  readonly receptionists: 'all' | readonly string[];
}

/** A failure the caller can fix; the message names the fix and never holds a secret. */
export class OperationError extends Error {
  override name = 'OperationError';
}

/**
 * The operation needs what only the running service holds (its live calls), and this process could not
 * ask it. The parity test fails an operation that throws this on a surface it is exposed on (PANT-2787).
 */
export class ServiceOnlyError extends OperationError {
  override name = 'ServiceOnlyError';
}

/**
 * A refusal whose message is fixed text: no input, no outside text and no secret in it. The operator
 * API returns the message of these and of no other failure.
 */
export class RefusedOperationError extends OperationError {
  override name = 'RefusedOperationError';
}

/**
 * An approved call that can no longer apply as approved (D93): its base revision moved on (`stale`),
 * or a check against what is stored now failed (`invalid`). The approval is closed as rejected and
 * never applies; the message is fixed text with no outside text in it.
 */
export class RejectedApprovalError extends OperationError {
  override name = 'RejectedApprovalError';
  constructor(
    readonly reason: 'stale' | 'invalid',
    message: string,
  ) {
    super(message);
  }
}

/** The token lacks a required scope or is not permitted to act on the addressed receptionist (B6b.26). */
export class ForbiddenOperationError extends OperationError {
  override name = 'ForbiddenOperationError';
  constructor(
    readonly operation: string,
    readonly slug?: string,
  ) {
    super(`Operation ${operation} is forbidden for this token.`);
  }
}

/** The operation needs a confirmation the call did not carry. */
export class ConfirmationRequiredError extends OperationError {
  override name = 'ConfirmationRequiredError';
  constructor(
    readonly operation: string,
    readonly description: string,
    readonly scriptable: boolean,
  ) {
    super(`${operation} needs confirmation: ${description}`);
  }
}

/** Whether a script (`--yes`, an API or MCP call) may give the confirmation `confirm` asks for this input. */
export function isScriptable<I>(confirm: OperationConfirm<I>, input: I): boolean {
  return typeof confirm.scriptable === 'function' ? confirm.scriptable(input) : confirm.scriptable;
}

function invalid(op: { name?: unknown }, problem: string): Error {
  const name = typeof op.name === 'string' ? JSON.stringify(op.name) : '<unnamed>';
  return new Error(`Operation ${name} ${problem}`);
}

function check(op: AnyOperation): void {
  if (typeof op.name !== 'string' || !OPERATION_NAME.test(op.name)) {
    throw invalid(op, 'needs a dotted lower-case name such as "receptionist.add"');
  }
  if (typeof op.description !== 'string' || op.description.trim() === '') {
    throw invalid(op, 'needs a static, non-empty description');
  }
  if (!(op.input instanceof z.ZodType) || !(op.output instanceof z.ZodType)) {
    throw invalid(op, 'needs Zod input and output schemas');
  }
  if (!Array.isArray(op.scopes) || op.scopes.length === 0) {
    throw invalid(op, 'has an empty scope list; declare read, read_sensitive, write or admin');
  }
  for (const scope of op.scopes) {
    if (!(OPERATION_SCOPES as readonly string[]).includes(scope)) {
      throw invalid(op, `has an unknown scope ${JSON.stringify(scope)}; use read, read_sensitive, write or admin`);
    }
  }
  if (typeof op.mutates !== 'boolean') {
    throw invalid(op, 'needs an explicit boolean mutates flag');
  }
  if (op.mutates && !op.scopes.includes('write') && !op.scopes.includes('admin')) {
    throw invalid(op, 'mutates state and must declare write or admin scope');
  }
  if (!op.surfaces.cli && !op.surfaces.api && !op.surfaces.mcp) {
    throw invalid(op, 'has no surface enabled; set at least one of cli, api or mcp to true');
  }
  if (typeof op.handler !== 'function') throw invalid(op, 'needs a handler');
  if (op.slugArg !== undefined) {
    if (typeof op.slugArg !== 'string' || op.slugArg.trim() === '') {
      throw invalid(op, 'has an empty slugArg; name the input field that carries the receptionist slug');
    }
    if (op.input instanceof z.ZodObject && !(op.slugArg in op.input.shape)) {
      throw invalid(op, `declares slugArg ${JSON.stringify(op.slugArg)} which is not a field of its input schema`);
    }
  }
  const unmarked = denyListedUnmarkedFields(op.output);
  if (unmarked.length > 0) {
    throw invalid(op, `has unmarked deny-listed output field(s): ${unmarked.join(', ')}; mark with untrusted(...)`);
  }
}

/**
 * Fails the build/registration when any operation declares `slugArg` but `registry` was constructed
 * outside `createOperationRegistry` / `bindOperations` (B6b.26).
 */
export function assertSlugArgWrapped(registry: OperationRegistry): void {
  if ((registry as unknown as Record<symbol, unknown>)[REGISTRY_WRAPPED] === true) return;
  for (const op of registry.operations) {
    if (op.slugArg !== undefined) {
      throw new Error(
        `Operation ${JSON.stringify(op.name)} declares slugArg ${JSON.stringify(op.slugArg)} but is registered without the registry wrapper.`,
      );
    }
  }
}

/**
 * Throws `ForbiddenOperationError` when `raw` names a receptionist the token is not limited to. The
 * bound registry does this before the handler; a surface that stores a pending approval does it first.
 */
export function assertReceptionistAllowed(
  op: AnyOperation,
  raw: unknown,
  token: Omit<TokenBinding, 'id' | 'scopes'>,
): void {
  if (token.receptionists === 'all') return;
  if (op.installWide === true) throw new ForbiddenOperationError(op.name);
  if (op.slugArg === undefined) return;
  const input = op.input.parse(raw) as Record<string, unknown>;
  const slug = input[op.slugArg];
  if (typeof slug !== 'string' || !token.receptionists.includes(slug)) {
    throw new ForbiddenOperationError(op.name, typeof slug === 'string' ? slug : undefined);
  }
  const other = op.alsoReaches?.(input as never).find((one) => !token.receptionists.includes(one));
  if (other !== undefined) throw new ForbiddenOperationError(op.name, other);
}

/** Why a waiting approval of `op` can never apply as it was asked; undefined while it still may. */
export async function outdatedReason(
  op: AnyOperation | undefined,
  check: ApprovalCheck,
  raw: unknown,
): Promise<string | undefined> {
  if (op?.outdated === undefined) return undefined;
  const input = op.input.safeParse(raw);
  if (!input.success) return undefined;
  try {
    return await op.outdated(check, input.data as never);
  } catch {
    // What cannot be looked at now may still apply later.
    return undefined;
  }
}

/**
 * Wraps `registry` for a specific token record (B6b.26): enforces the token's scopes and
 * `receptionists` restriction for every operation that declares `slugArg` before the handler runs.
 */
export function bindOperations(registry: OperationRegistry, token: TokenBinding): OperationRegistry {
  assertSlugArgWrapped(registry);
  const heldScopes = new Set<OperationScope>(token.scopes);

  const bound: OperationRegistry = {
    operations: registry.operations,
    get: (name) => registry.get(name),
    untrustedPaths: (operationName) => registry.untrustedPaths(operationName),
    async invoke(ctx: OperationContext, name: string, raw: unknown, opts: InvokeOptions = {}) {
      const op = registry.get(name);
      if (op === undefined) {
        return registry.invoke(ctx, name, raw, opts);
      }
      if (!op.scopes.every((s) => heldScopes.has(s))) {
        throw new ForbiddenOperationError(op.name);
      }
      assertReceptionistAllowed(op, raw, token);
      return registry.invoke(
        {
          ...ctx,
          scopes: token.scopes,
          ...(token.receptionists === 'all' ? {} : { receptionists: token.receptionists }),
        },
        name,
        raw,
        opts,
      );
    },
  };
  Object.defineProperty(bound, REGISTRY_WRAPPED, { value: true });
  return bound;
}

/** Returns every operation in the `approval_required` class (whole or conditional), sorted by name. */
export function approvalRequiredList(registry: OperationRegistry): Array<{ operation: string; when: string }> {
  const entries: Array<{ operation: string; when: string }> = [];
  for (const op of registry.operations) {
    if (op.class === 'approval_required') {
      entries.push({ operation: op.name, when: 'always' });
    } else if (op.approvalRequiredWhen !== undefined) {
      entries.push({ operation: op.name, when: op.approvalRequiredWhenLabel ?? 'conditional' });
    }
  }
  return entries.sort((a, b) => a.operation.localeCompare(b.operation));
}

/** Builds the one registry. Throws, naming the operation, on a duplicate name, an empty scope list or a malformed entry. */
export function createOperationRegistry(ops: readonly AnyOperation[]): OperationRegistry {
  const byName = new Map<string, AnyOperation>();
  for (const op of ops) {
    check(op);
    if (byName.has(op.name)) throw invalid(op, 'is registered twice; operation names must be unique');
    byName.set(op.name, op);
  }
  const operations = Object.freeze([...byName.values()]);

  const registry: OperationRegistry = {
    operations,
    get: (name) => byName.get(name),
    untrustedPaths: (operationName) => {
      const op = byName.get(operationName);
      return op ? extractUntrustedPaths(op.output) : [];
    },
    async invoke(ctx: OperationContext, name: string, raw: unknown, opts: InvokeOptions = {}) {
      const op = byName.get(name);
      if (op === undefined) throw new OperationError(`There is no operation ${JSON.stringify(name)}.`);
      const input = op.input.parse(raw);
      const refused = op.refuse?.(input);
      if (refused !== undefined) throw new RefusedOperationError(refused);
      if (op.confirm?.required(input) && opts.confirmed !== true) {
        throw new ConfirmationRequiredError(op.name, op.confirm.describe(input), isScriptable(op.confirm, input));
      }
      const outdated = (operation: string, asked: unknown) => outdatedReason(byName.get(operation), ctx, asked);
      const output = op.output.parse(await op.handler({ ...ctx, outdated }, input));
      // `init` and `receptionist.add` already write `receptionist_created` / `receptionist_recovered`
      // with `via` in `system_audit` (and a no-op second `init` must leave `instance.db` untouched).
      if (op.mutates && op.name !== 'init' && op.name !== 'receptionist.add') {
        await recordOperationAudit({
          home: ctx.home,
          operation: op.name,
          via: ctx.via,
          ...(ctx.client !== undefined ? { client: ctx.client } : {}),
          ...(ctx.tokenId !== undefined ? { tokenId: ctx.tokenId } : {}),
        });
      }
      return output;
    },
  };
  Object.defineProperty(registry, REGISTRY_WRAPPED, { value: true });
  return registry;
}
