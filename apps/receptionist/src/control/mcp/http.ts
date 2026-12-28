import type { FastifyPluginAsync } from 'fastify';
import { type BearerCaller, callerOf } from '../../http/auth.js';
import type { TokenBinding } from '../../operations/registry.js';
import type { OperationRegistry, OperationScope } from '../../operations/types.js';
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
 * Enforces Host validation and bearer auth, refuses browser sessions, and serves the same tools as stdio for the caller's scope (B6b.14).
 */
export function createMcpHttpPlugin(
  ops: OperationRegistry,
  deps: McpDeps,
  opts: McpHttpPluginOptions,
): FastifyPluginAsync {
  return async (server) => {
    const servers = new Map<string, McpServerHandle>();
    const serverFor = (caller: BearerCaller): McpServerHandle => {
      const scope = mcpScopeForCaller(caller);
      if (caller.kind === 'operator') {
        let handle = servers.get(`operator:${scope}`);
        if (handle === undefined) {
          handle = createMcpServer(ops, deps, { scope });
          servers.set(`operator:${scope}`, handle);
        }
        return handle;
      }
      const token: TokenBinding = {
        id: caller.id,
        scopes: caller.scopes as readonly OperationScope[],
        receptionists: caller.receptionists,
      };
      const key = `${caller.kind}:${caller.id}:${[...token.scopes].sort().join(',')}:${
        token.receptionists === 'all' ? 'all' : [...token.receptionists].sort().join(',')
      }`;
      let handle = servers.get(key);
      if (handle === undefined) {
        handle = createMcpServer(ops, deps, { scope, token });
        servers.set(key, handle);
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
      // A browser session is for the operator UI, which uses the operator API. Here it would reach
      // every tool its scopes allow, past the list of what a browser may call.
      if (caller.kind === 'ui') {
        return apiError(reply, 'forbidden');
      }
      reply.hijack();
      await serverFor(caller).handleStreamableHttpRequest(request.raw, reply.raw, request.body);
    });
  };
}
