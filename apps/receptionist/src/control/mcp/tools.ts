import { z } from 'zod';
import { createDeniedAuditLimiter, type DeniedAuditLimiter, sanitizeClientName } from '../../log/audit.js';
import { createOperationContext } from '../../operations/context.js';
import {
  assertReceptionistAllowed,
  ConfirmationRequiredError,
  ForbiddenOperationError,
  OperationError,
  RefusedOperationError,
  type TokenBinding,
} from '../../operations/registry.js';
import type { AnyOperation, OperationContext, OperationRegistry, OperationScope } from '../../operations/types.js';
import { isStoreFailure } from '../../store/sqlite.js';
import { gateApprovalRequired } from '../approvals/gate.js';
import type { ApprovalsPort } from '../approvals/port.js';
import { createTerminalApprovals } from '../approvals/terminal.js';
import { recordDeniedAudit } from '../audit.js';
import { checkSurfaceConfirm, extendInputWithConfirm } from '../confirm.js';
import { buildUntrustedEnvelope, envelopeResponseSchema, formatMcpEnvelope } from '../untrusted.js';
import type { McpToolDefinition, McpToolResult } from './sdk.js';

export type McpDeps = Pick<OperationContext, 'home' | 'services'> & {
  approvals?: ApprovalsPort;
  deniedAuditLimiter?: DeniedAuditLimiter;
};

/** Fixed error response for MCP tool calls; never includes outside text. */
export function mcpErrorResult(
  code:
    | 'unauthorized'
    | 'forbidden'
    | 'confirm_required'
    | 'invalid_input'
    | 'rate_limited'
    | 'unsupported_surface'
    | 'internal_error',
  message?: string,
): McpToolResult {
  const payload = { error: { code, message: message ?? code.replaceAll('_', ' ') } };
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(payload) }],
  };
}

/**
 * Maps one registry operation to an MCP tool definition.
 * Tool name is the operation name; description is the static registry string and never changes with data (B6b.11).
 */
export function operationToMcpTool(
  op: AnyOperation,
  ops: OperationRegistry,
  deps: McpDeps,
  grantedScopes: ReadonlySet<OperationScope>,
  onInvoke?: (opName: string) => void,
  meta?: {
    getClientName?: () => string | undefined;
    tokenId?: string;
    /** The limited token's binding: a pending approval is stored only for what it may reach. */
    token?: Omit<TokenBinding, 'id' | 'scopes'>;
    deniedLimiter?: DeniedAuditLimiter;
  },
): McpToolDefinition {
  const approvals = deps.approvals ?? createTerminalApprovals({ home: deps.home, ops, services: deps.services });
  const deniedLimiter = meta?.deniedLimiter ?? deps.deniedAuditLimiter ?? createDeniedAuditLimiter();
  return {
    name: op.name,
    title: op.name
      .split(/[._-]/)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' '),
    // Conservatively mark every mutation as potentially destructive, including approval requests.
    // Hints describe the operation; scopes and approval gates remain the authority.
    annotations: { readOnlyHint: !op.mutates, destructiveHint: op.mutates },
    description: op.description,
    inputSchema: extendInputWithConfirm(op),
    outputSchema: envelopeResponseSchema,
    handler: async (rawInput: unknown): Promise<McpToolResult> => {
      onInvoke?.(op.name);
      const client = sanitizeClientName(meta?.getClientName?.());
      const tokenId = meta?.tokenId;
      const ctx = createOperationContext({
        ...deps,
        via: 'mcp',
        actor: 'operator',
        scopes: [...grantedScopes],
        ...(client !== undefined ? { client } : {}),
        ...(tokenId !== undefined ? { tokenId } : {}),
      });
      try {
        const opDeclaresConfirm = op.input instanceof z.ZodObject && 'confirm' in op.input.shape;
        const cleanForGate =
          !opDeclaresConfirm &&
          rawInput !== null &&
          typeof rawInput === 'object' &&
          !Array.isArray(rawInput) &&
          'confirm' in rawInput
            ? (() => {
                const { confirm: _c, ...rest } = rawInput as Record<string, unknown>;
                return rest;
              })()
            : rawInput;
        const parsedForGate = op.input.parse(cleanForGate);
        // Before anything is stored, also as a pending approval: a limited token reaches only its own.
        if (meta?.token !== undefined) assertReceptionistAllowed(op, parsedForGate, meta.token);
        // A fixed refusal comes before an approval is created for what it refuses (PANT-3021).
        const refused = op.refuse?.(parsedForGate as never);
        if (refused !== undefined) throw new RefusedOperationError(refused);
        const gated = await gateApprovalRequired({
          op,
          input: parsedForGate,
          surface: 'mcp',
          approvals,
          check: { home: deps.home, services: deps.services },
          // Who asked, so a person can approve several from one helper together (PANT-3542).
          requester: `mcp:${tokenId ?? client ?? 'stdio'}`,
        });
        if (gated.gated) {
          return {
            content: [{ type: 'text', text: JSON.stringify(gated.payload) }],
            structuredContent: { ...gated.payload },
          };
        }
        const confirmCheck = checkSurfaceConfirm(op, rawInput);
        if (!confirmCheck.ok) {
          await recordDeniedAudit(deniedLimiter, {
            home: deps.home,
            bucketKey: tokenId ?? client ?? 'mcp',
            via: 'mcp',
            deniedCode: 'confirm_required',
            operation: op.name,
            ...(client !== undefined ? { client } : {}),
            ...(tokenId !== undefined ? { tokenId } : {}),
          });
          return mcpErrorResult('confirm_required', `Confirmation required: ${confirmCheck.expected}`);
        }
        const output = await ops.invoke(ctx, op.name, confirmCheck.input, { confirmed: confirmCheck.confirmed });
        const envelope = buildUntrustedEnvelope(op.output, output, {
          ...(op.outputByteCap !== undefined ? { maxOutputBytes: op.outputByteCap } : {}),
        });
        return {
          content: [{ type: 'text', text: formatMcpEnvelope(envelope) }],
          structuredContent: { ...envelope },
        };
      } catch (error) {
        if (error instanceof ForbiddenOperationError) {
          await recordDeniedAudit(deniedLimiter, {
            home: deps.home,
            bucketKey: tokenId ?? client ?? 'mcp',
            via: 'mcp',
            deniedCode: 'forbidden',
            operation: op.name,
            ...(client !== undefined ? { client } : {}),
            ...(tokenId !== undefined ? { tokenId } : {}),
          });
          return mcpErrorResult('forbidden', error.message);
        }
        if (error instanceof ConfirmationRequiredError) {
          await recordDeniedAudit(deniedLimiter, {
            home: deps.home,
            bucketKey: tokenId ?? client ?? 'mcp',
            via: 'mcp',
            deniedCode: 'confirm_required',
            operation: op.name,
            ...(client !== undefined ? { client } : {}),
            ...(tokenId !== undefined ? { tokenId } : {}),
          });
          return mcpErrorResult('confirm_required', `Confirmation required: ${error.description}`);
        }
        if (error instanceof z.ZodError) {
          return mcpErrorResult('invalid_input', 'Invalid tool input.');
        }
        if (error instanceof OperationError) {
          return mcpErrorResult('invalid_input', error.message);
        }
        return isStoreFailure(error)
          ? mcpErrorResult('internal_error', 'The operation could not be saved or read; try again.')
          : mcpErrorResult('invalid_input', 'Operation failed.');
      }
    },
  };
}
