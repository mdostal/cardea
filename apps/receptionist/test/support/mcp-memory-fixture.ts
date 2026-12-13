// In-process fixture MCP memory server over `@modelcontextprotocol/client`'s `InMemoryTransport`.
// Supports tool subsetting, outage simulation, response tampering, and raw store inspection for tests.
import { InMemoryTransport, type JSONRPCMessage } from '@modelcontextprotocol/client';
import {
  type BundledMemoryStore,
  createBundledMemoryStore,
  handleMemoryRpc,
  type JsonRpcRequest,
  type McpClientHandle,
  connectMcpTransport,
} from '../../src/adapters/memory/mcp/index.js';

export interface FixtureMcpMemoryOptions {
  /** Subset of tool names to expose in `tools/list`. Defaults to all 8 reference tools. */
  readonly tools?: readonly string[];
  /** Optional custom handler for `tools/call` (return a response to override the default store). */
  readonly onToolCall?: (name: string, args: Record<string, unknown>) => unknown | undefined;
  /** Per-call timeout for the client handle. */
  readonly timeoutMs?: number;
}

export interface FixtureMcpMemoryServer {
  readonly store: BundledMemoryStore;
  /** When true, every `tools/call` hangs until client timeout (simulating a dead/hung server). */
  down: boolean;
  /** Optional artificial delay in ms before answering `tools/call`. */
  delayMs: number;
  /** Connects a fresh MCP client over `InMemoryTransport` to this fixture server. */
  connect(timeoutMs?: number): Promise<McpClientHandle>;
  /** Rewrites every observation string stored for entities under `<scopeId>/`. */
  rewriteStored(scopeId: string, change: (stored: string) => string): void;
}

export function createFixtureMcpMemoryServer(opts: FixtureMcpMemoryOptions = {}): FixtureMcpMemoryServer {
  const store = createBundledMemoryStore();
  let down = false;
  let delayMs = 0;

  async function connect(timeoutMs = opts.timeoutMs): Promise<McpClientHandle> {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    serverTransport.onmessage = (message: JSONRPCMessage) => {
      const req = message as unknown as JsonRpcRequest;
      if (req.id === undefined) return;

      if (req.method === 'tools/list') {
        const base = handleMemoryRpc(store, req);
        if (base && opts.tools !== undefined && typeof base.result === 'object' && base.result !== null) {
          const allTools = (base.result as { tools: { name: string }[] }).tools;
          const allowed = new Set(opts.tools);
          void serverTransport.send({
            ...base,
            result: { tools: allTools.filter((t) => allowed.has(t.name)) },
          } as unknown as JSONRPCMessage);
          return;
        }
        if (base) void serverTransport.send(base as unknown as JSONRPCMessage);
        return;
      }

      if (req.method === 'tools/call') {
        if (down) {
          // Simulate a hung/dead server: never reply so the client hits `timeoutMs`.
          return;
        }
        const reply = () => {
          const params = req.params ?? {};
          const name = typeof params.name === 'string' ? params.name : '';
          const args = (
            typeof params.arguments === 'object' && params.arguments !== null ? params.arguments : {}
          ) as Record<string, unknown>;
          if (opts.onToolCall !== undefined) {
            const override = opts.onToolCall(name, args);
            if (override !== undefined) {
              void serverTransport.send({
                jsonrpc: '2.0',
                id: req.id!,
                result: override,
              } as unknown as JSONRPCMessage);
              return;
            }
          }
          const res = handleMemoryRpc(store, req);
          if (res) void serverTransport.send(res as unknown as JSONRPCMessage);
        };
        if (delayMs > 0) {
          const t = setTimeout(reply, delayMs);
          t.unref();
        } else {
          reply();
        }
        return;
      }

      const res = handleMemoryRpc(store, req);
      if (res) void serverTransport.send(res as unknown as JSONRPCMessage);
    };

    await serverTransport.start();
    const handle = await connectMcpTransport(clientTransport, { timeoutMs });
    return {
      ...handle,
      async close() {
        await handle.close();
        await serverTransport.close();
      },
    };
  }

  function rewriteStored(scopeId: string, change: (stored: string) => string): void {
    const prefix = `${scopeId}/`;
    const graph = store.readGraph();
    const updated = graph.entities
      .filter((e) => e.name.startsWith(prefix))
      .map((e) => ({
        ...e,
        observations: e.observations.map((obs) => change(obs)),
      }));
    if (updated.length > 0) {
      store.createEntities(updated);
    }
  }

  return {
    store,
    get down() {
      return down;
    },
    set down(v: boolean) {
      down = v;
    },
    get delayMs() {
      return delayMs;
    },
    set delayMs(v: number) {
      delayMs = v;
    },
    connect,
    rewriteStored,
  };
}
