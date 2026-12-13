import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Readable, Writable } from 'node:stream';
import { version } from '../../core/version.js';
import { assertSlugArgWrapped, bindOperations, type TokenBinding } from '../../operations/registry.js';
import type { AnyOperation, OperationRegistry, OperationScope } from '../../operations/types.js';
import { EXCLUSIONS } from '../exclusions.js';
import { operationsForScopes } from '../guards.js';
import { createMcpSdkServer, type McpStdioHandle, type McpToolResult } from './sdk.js';
import { type McpDeps, mcpErrorResult, operationToMcpTool } from './tools.js';

export type McpScope = 'read' | 'write' | 'full';

export const MCP_SCOPES: Record<McpScope, readonly OperationScope[]> = {
  read: ['read'],
  write: ['read', 'write'],
  full: ['read', 'read_sensitive', 'write', 'admin'],
};

export function isMcpScope(value: string): value is McpScope {
  return value === 'read' || value === 'write' || value === 'full';
}

export function grantedScopesForMcp(scope: McpScope): ReadonlySet<OperationScope> {
  return new Set(MCP_SCOPES[scope]);
}

export interface CreateMcpServerOptions {
  scope?: McpScope;
  /** Optional token binding; when provided, enforces the token's exact scopes and receptionist restrictions. */
  token?: TokenBinding;
}

export interface McpServerHandle {
  readonly scope: McpScope;
  readonly grantedScopes: ReadonlySet<OperationScope>;
  readonly operations: readonly AnyOperation[];
  readonly lastClientName: string | undefined;
  callTool(name: string, input: unknown, meta?: { clientName?: string }): Promise<McpToolResult>;
  connectStdio(streams?: { stdin?: Readable; stdout?: Writable }): Promise<McpStdioHandle>;
  handleStreamableHttpRequest(req: IncomingMessage, res: ServerResponse, parsedBody?: unknown): Promise<void>;
  close(): Promise<void>;
}

/**
 * Builds an MCP server over the operations registry for the requested scope (default `read`).
 * Only operations allowed by `operationsForScopes(ops, grantedScopes, 'mcp')` are registered;
 * direct calls to operations outside that list are refused with `forbidden`.
 */
export function createMcpServer(
  ops: OperationRegistry,
  deps: McpDeps,
  opts: CreateMcpServerOptions = {},
): McpServerHandle {
  assertSlugArgWrapped(ops);
  const scope: McpScope = opts.scope ?? 'read';
  const effectiveOps = opts.token ? bindOperations(ops, opts.token) : ops;
  const grantedScopes: ReadonlySet<OperationScope> = opts.token
    ? new Set<OperationScope>(opts.token.scopes)
    : grantedScopesForMcp(scope);
  const allowed = operationsForScopes(effectiveOps, grantedScopes, 'mcp');
  const sdk = createMcpSdkServer({ name: 'cardea', version });
  const handlers = new Map<string, (input: unknown) => Promise<McpToolResult>>();
  let recordedClientName: string | undefined;

  for (const op of allowed) {
    const tool = operationToMcpTool(op, effectiveOps, deps, grantedScopes);
    handlers.set(op.name, tool.handler);
    sdk.registerTool(tool);
  }

  return {
    scope,
    grantedScopes,
    operations: Object.freeze([...allowed]),
    get lastClientName() {
      return recordedClientName;
    },
    async callTool(name: string, input: unknown, meta?: { clientName?: string }): Promise<McpToolResult> {
      if (meta?.clientName !== undefined) recordedClientName = meta.clientName;
      const handler = handlers.get(name);
      if (handler === undefined) {
        const op = ops.get(name);
        const excluded = EXCLUSIONS.some((e) => e.name === name && !e.mcp);
        if (excluded || (op !== undefined && !op.surfaces.mcp)) {
          return mcpErrorResult('unsupported_surface', `Operation ${name} is not available over MCP.`);
        }
        return mcpErrorResult('forbidden', `Operation ${name} is not allowed for MCP scope ${scope}.`);
      }
      return handler(input);
    },
    connectStdio(streams) {
      return sdk.connectStdio(streams);
    },
    handleStreamableHttpRequest(req, res, parsedBody) {
      return sdk.handleStreamableHttpRequest(req, res, parsedBody);
    },
    close() {
      return sdk.close();
    },
  };
}
