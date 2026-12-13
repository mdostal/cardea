import { z } from 'zod';
import { createOperationContext } from '../../operations/context.js';
import { ConfirmationRequiredError, ForbiddenOperationError, OperationError } from '../../operations/registry.js';
import type { AnyOperation, OperationContext, OperationRegistry, OperationScope } from '../../operations/types.js';
import { gateApprovalRequired } from '../approvals/gate.js';
import type { ApprovalsPort } from '../approvals/port.js';
import { createTerminalApprovals } from '../approvals/terminal.js';
import { buildUntrustedEnvelope, envelopeResponseSchema, formatMcpEnvelope } from '../untrusted.js';
import type { McpToolDefinition, McpToolResult } from './sdk.js';

export type McpDeps = Pick<OperationContext, 'home' | 'services'> & { approvals?: ApprovalsPort };

/** Fixed error response for MCP tool calls; never includes outside text. */
export function mcpErrorResult(
  code: 'unauthorized' | 'forbidden' | 'confirm_required' | 'invalid_input' | 'rate_limited' | 'unsupported_surface',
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
): McpToolDefinition {
  const approvals = deps.approvals ?? createTerminalApprovals({ home: deps.home, ops, services: deps.services });
  return {
    name: op.name,
    description: op.description,
    inputSchema: op.input,
    outputSchema: envelopeResponseSchema,
    handler: async (rawInput: unknown): Promise<McpToolResult> => {
      onInvoke?.(op.name);
      const ctx = createOperationContext({
        ...deps,
        via: 'mcp',
        actor: 'operator',
        scopes: [...grantedScopes],
      });
      try {
        const parsed = op.input.parse(rawInput);
        const gated = await gateApprovalRequired({
          op,
          input: parsed,
          surface: 'mcp',
          approvals,
        });
        if (gated.gated) {
          return {
            content: [{ type: 'text', text: JSON.stringify(gated.payload) }],
            structuredContent: { ...gated.payload },
          };
        }
        const output = await ops.invoke(ctx, op.name, parsed);
        const envelope = buildUntrustedEnvelope(op.output, output, {
          ...(op.outputByteCap !== undefined ? { maxOutputBytes: op.outputByteCap } : {}),
        });
        return {
          content: [{ type: 'text', text: formatMcpEnvelope(envelope) }],
          structuredContent: { ...envelope },
        };
      } catch (error) {
        if (error instanceof ForbiddenOperationError) {
          return mcpErrorResult('forbidden', error.message);
        }
        if (error instanceof ConfirmationRequiredError) {
          return mcpErrorResult('confirm_required', `Confirmation required: ${error.description}`);
        }
        if (error instanceof z.ZodError) {
          return mcpErrorResult('invalid_input', 'Invalid tool input.');
        }
        if (error instanceof OperationError) {
          return mcpErrorResult('invalid_input', error.message);
        }
        return mcpErrorResult('invalid_input', 'Operation failed.');
      }
    },
  };
}
