// Shared approval gate for the operator API and MCP tool call paths (F6b, D41).
// Any operation in the `approval_required` class (or matching `approvalRequiredWhen`) never runs
// directly over API or MCP: it stores or reuses a pending approval and returns the 202 payload.
import type { Secret } from '@cardea/conversation';
import { RefusedOperationError } from '../../operations/registry.js';
import type { AnyOperation, ApprovalCheck, OperationVia } from '../../operations/types.js';
import type { ApprovalsPort, ApprovalTarget, PendingApproval } from './port.js';

export interface PendingApprovalPayload {
  data: {
    pending_approval: {
      id: string;
      summary: string;
      expires_at: string;
    };
  };
  untrusted: Record<string, never>;
}

export type ApprovalGateResult = { gated: false } | { gated: true; payload: PendingApprovalPayload };

/**
 * True when `op` requires human terminal approval for `input`. When that depends on what is stored
 * and it cannot be read, approval is required.
 */
export async function isApprovalRequired(op: AnyOperation, input: unknown, check?: ApprovalCheck): Promise<boolean> {
  if (op.class === 'approval_required') return true;
  if (op.approvalRequiredWhen === undefined) return false;
  try {
    return await op.approvalRequiredWhen(input, check);
  } catch {
    return true;
  }
}

/**
 * Builds the approval summary from `op.confirm.describe(input)` or a fixed string from the
 * operation name and typed fields (never outside text).
 */
export function buildApprovalSummary(op: AnyOperation, input: unknown): string {
  if (op.confirm !== undefined) return op.confirm.describe(input);
  if (input !== null && typeof input === 'object') {
    const obj = input as Record<string, unknown>;
    const slug = typeof obj.slug === 'string' ? obj.slug : undefined;
    const key = typeof obj.key === 'string' ? obj.key : undefined;
    if (slug && key) return `Run ${op.name} on ${slug} (${key}).`;
    if (slug) return `Run ${op.name} on ${slug}.`;
    if (key) return `Run ${op.name} (${key}).`;
  }
  return `Run ${op.name}.`;
}

/**
 * What the thing `op` would change holds now, for an operation that can say (PANT-3542). Never fails a request:
 * what cannot be read is simply not compared.
 */
export async function readApprovalTarget(
  op: AnyOperation,
  input: unknown,
  check: ApprovalCheck | undefined,
): Promise<ApprovalTarget | undefined> {
  if (op.approvalTarget === undefined || check === undefined) return undefined;
  try {
    const parsed = op.input.safeParse(input);
    if (!parsed.success) return undefined;
    return await op.approvalTarget(check, parsed.data as never);
  } catch {
    return undefined;
  }
}

/** A value a request would change that was changed since it was asked (PANT-3542): both values, as text. */
export interface TargetChange {
  name: string;
  /** What it held when the request was made; null when it was not set. */
  before: string | null;
  /** What it holds now; null when it is not set. */
  now: string | null;
}

/**
 * The value `approval` would change, when it was changed since the request was made. A person sees both values
 * before approving, and nothing is applied without that (PANT-3542). Undefined when it was not changed, or when
 * the operation cannot say.
 */
export async function targetChangedSince(
  op: AnyOperation | undefined,
  approval: PendingApproval,
  check: ApprovalCheck,
): Promise<TargetChange | undefined> {
  if (op === undefined || approval.target == null) return undefined;
  let input: unknown;
  try {
    input = JSON.parse(approval.inputJson);
  } catch {
    return undefined;
  }
  const current = await readApprovalTarget(op, input, check);
  if (current === undefined || current.value === approval.target.value) return undefined;
  return { name: approval.target.name, before: approval.target.value, now: current.value };
}

/** Both values of a changed target in plain words, for the terminal and the browser. */
export function describeTargetChange(change: TargetChange): string {
  const shown = (value: string | null) => (value === null ? 'not set' : JSON.stringify(value));
  return `${change.name} was changed since this was asked: it was ${shown(change.before)} then and is ${shown(change.now)} now.`;
}

function receptionistSlugOf(input: unknown, field = 'slug'): string | null {
  if (input !== null && typeof input === 'object') {
    const slug = (input as Record<string, unknown>)[field];
    if (typeof slug === 'string' && slug !== '') return slug;
  }
  return null;
}

/**
 * Gates an API or MCP call to `op`. If the call is in the `approval_required` class, creates or
 * reuses a pending approval and returns `{ gated: true, payload }`; otherwise `{ gated: false }`.
 */
export async function gateApprovalRequired(opts: {
  op: AnyOperation;
  input: unknown;
  surface: OperationVia;
  approvals: ApprovalsPort;
  /** The stored state a conditional operation may look at. */
  check?: ApprovalCheck;
  /** Protected values that wait with the approval, apart from its input (a browser's calendar link). */
  held?: ReadonlyMap<string, Secret>;
  /** Waits for approval even when the operation's own condition does not ask for it (a browser's ask). */
  always?: boolean;
  /** Who asked, as the surface knows them (`token:<id>`, `ui`, `mcp:<token or client>`); see ApprovalRequest. */
  requester?: string;
}): Promise<ApprovalGateResult> {
  if (opts.always !== true && !(await isApprovalRequired(opts.op, opts.input, opts.check))) return { gated: false };
  if (opts.check !== undefined && opts.op.precheck !== undefined) {
    const problem = await opts.op.precheck(opts.check, opts.op.input.parse(opts.input) as never);
    if (problem !== undefined) throw new RefusedOperationError(problem);
  }
  let summary = (await opts.op.approvalSummary?.(opts.input, opts.check)) ?? buildApprovalSummary(opts.op, opts.input);
  if (opts.op.confirm?.batch) {
    if (!opts.check) throw new Error('Setup needs the wizard services.');
    summary = (await opts.op.confirm.batch(opts.check, opts.op.input.parse(opts.input))).summary;
  }
  const target = await readApprovalTarget(opts.op, opts.input, opts.check);
  const pending = await opts.approvals.request({
    operation: opts.op.name,
    receptionistSlug: receptionistSlugOf(opts.input, opts.op.slugArg),
    input: opts.input,
    summary,
    surface: opts.surface,
    ...(opts.held !== undefined && opts.held.size > 0 ? { held: opts.held } : {}),
    ...(opts.requester === undefined ? {} : { requester: opts.requester }),
    ...(target === undefined ? {} : { target }),
  });
  return {
    gated: true,
    payload: {
      data: {
        pending_approval: {
          id: pending.id,
          summary: pending.summary,
          expires_at: new Date(pending.expiresAt).toISOString(),
        },
      },
      untrusted: {},
    },
  };
}
