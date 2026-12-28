import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Readable, Writable } from 'node:stream';
import { version } from '../../core/version.js';
import { createDeniedAuditLimiter, sanitizeClientName } from '../../log/audit.js';
import { BEFORE_PREPARED } from '../../operations/ops/setup-guide.js';
import { assertSlugArgWrapped, bindOperations, type TokenBinding } from '../../operations/registry.js';
import type { AnyOperation, OperationRegistry, OperationScope } from '../../operations/types.js';
import { recordDeniedAudit } from '../audit.js';
import { EXCLUSIONS } from '../exclusions.js';
import { operationsForScopes } from '../guards.js';
import { MCP_INSTRUCTIONS, MCP_PROMPTS, MCP_RESOURCES } from './guides.js';
import { noteMcpUse } from './last-use.js';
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
  /**
   * Whether the home holds an instance now (stdio, PANT-3396). While it does not, only the tools that
   * need none are offered; the rest appear once it does. Left out, the home is prepared.
   */
  prepared?: () => boolean;
}

/** What a call to any other tool says on a home that is not prepared yet. */
export const NOT_PREPARED =
  'This home holds no Cardea instance yet. Call setup.prepare first (it needs write access), then try again.';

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
  const sdk = createMcpSdkServer({ name: 'cardea', version, instructions: MCP_INSTRUCTIONS });
  const handlers = new Map<string, (input: unknown) => Promise<McpToolResult>>();
  const deniedLimiter = deps.deniedAuditLimiter ?? createDeniedAuditLimiter();
  let recordedClientName: string | undefined;

  const offered = (name: string): boolean => opts.prepared?.() !== false || BEFORE_PREPARED.has(name);
  for (const prompt of MCP_PROMPTS) sdk.registerPrompt(prompt);
  for (const resource of MCP_RESOURCES) sdk.registerResource(resource);

  for (const op of allowed) {
    // "Works with your AI" shows when an assistant last used it (PANT-3534); a home with no instance gets nothing.
    const noteUse = () => opts.prepared?.() !== false && noteMcpUse(deps.home, scope);
    const tool = operationToMcpTool(op, effectiveOps, deps, grantedScopes, noteUse, {
      getClientName: () => recordedClientName,
      ...(opts.token?.id !== undefined ? { tokenId: opts.token.id } : {}),
      ...(opts.token !== undefined ? { token: opts.token } : {}),
      deniedLimiter,
    });
    handlers.set(op.name, tool.handler);
    sdk.registerTool(opts.prepared === undefined ? tool : { ...tool, available: () => offered(op.name) });
  }

  return {
    scope,
    grantedScopes,
    operations: Object.freeze([...allowed]),
    get lastClientName() {
      return recordedClientName;
    },
    async callTool(name: string, input: unknown, meta?: { clientName?: string }): Promise<McpToolResult> {
      if (meta?.clientName !== undefined) recordedClientName = sanitizeClientName(meta.clientName);
      const handler = handlers.get(name);
      if (handler === undefined) {
        const op = ops.get(name);
        const excluded = EXCLUSIONS.some((e) => e.name === name && !e.mcp);
        const client = sanitizeClientName(recordedClientName);
        const tokenId = opts.token?.id;
        if (excluded || (op !== undefined && !op.surfaces.mcp)) {
          await recordDeniedAudit(deniedLimiter, {
            home: deps.home,
            bucketKey: tokenId ?? client ?? 'mcp',
            via: 'mcp',
            deniedCode: 'unsupported_surface',
            ...(op !== undefined ? { operation: op.name } : {}),
            ...(client !== undefined ? { client } : {}),
            ...(tokenId !== undefined ? { tokenId } : {}),
          });
          return mcpErrorResult('unsupported_surface', `Operation ${name} is not available over MCP.`);
        }
        await recordDeniedAudit(deniedLimiter, {
          home: deps.home,
          bucketKey: tokenId ?? client ?? 'mcp',
          via: 'mcp',
          deniedCode: 'forbidden',
          ...(op !== undefined ? { operation: op.name } : {}),
          ...(client !== undefined ? { client } : {}),
          ...(tokenId !== undefined ? { tokenId } : {}),
        });
        return mcpErrorResult('forbidden', `Operation ${name} is not allowed for MCP scope ${scope}.`);
      }
      if (!offered(name)) return mcpErrorResult('invalid_input', NOT_PREPARED);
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
