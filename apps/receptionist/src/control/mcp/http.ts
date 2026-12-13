import type { FastifyPluginAsync } from 'fastify';
import { type BearerCaller, callerOf } from '../../http/auth.js';
import type { OperationRegistry } from '../../operations/types.js';
import { apiError } from '../api/errors.js';
import { type OriginPolicy, validatedHost } from '../guards.js';
import { createMcpServer, type McpScope, type McpServerHandle } from './server.js';
import type { McpDeps } from './tools.js';

/**
 * Maps the authenticated HTTP caller's token record to an MCP scope:
 * `read` unless the record holds `write` (serves `write`) or `admin` (serves `full`).
 */
export function mcpScopeForCaller(caller: BearerCaller): McpScope {
  if (caller.kind === 'operator') return 'full';
  if (caller.scopes.includes('admin')) return 'full';
  if (caller.scopes.includes('write')) return 'write';
  return 'read';
}

export interface McpHttpPluginOptions {
  policy: OriginPolicy;
}

/**
 * Mounts Streamable HTTP MCP at `/mcp` on the operator listener only when `CARDEA_MCP_HTTP=1`.
 * Enforces Host validation and bearer auth, and serves the same tools as stdio for the caller's scope (B6b.14).
 */
export function createMcpHttpPlugin(
  ops: OperationRegistry,
  deps: McpDeps,
  opts: McpHttpPluginOptions,
): FastifyPluginAsync {
  return async (server) => {
    const servers = new Map<McpScope, McpServerHandle>();
    const serverFor = (scope: McpScope): McpServerHandle => {
      let handle = servers.get(scope);
      if (handle === undefined) {
        handle = createMcpServer(ops, deps, { scope });
        servers.set(scope, handle);
      }
      return handle;
    };

    server.addHook('onClose', async () => {
      for (const handle of servers.values()) {
        await handle.close();
      }
      servers.clear();
    });

    server.all('/mcp', async (request, reply) => {
      if (validatedHost(request, opts.policy) === undefined) {
        return apiError(reply, 'forbidden');
      }
      const caller = callerOf(request);
      if (caller === undefined) {
        return apiError(reply, 'unauthorized');
      }
      const scope = mcpScopeForCaller(caller);
      reply.hijack();
      await serverFor(scope).handleStreamableHttpRequest(request.raw, reply.raw, request.body);
    });
  };
}
