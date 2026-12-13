// M5.50: features follow the tools the server lists.
import { createInMemoryStorage } from '@cardea/conversation/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { createMcpMemoryAdapter } from '../../../src/adapters/memory/mcp/index.js';
import { createFixtureMcpMemoryServer } from '../../support/mcp-memory-fixture.js';

describe('M5.50 MCP feature detection', () => {
  const handles: { close(): Promise<void> }[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      await handles
        .pop()!
        .close()
        .catch(() => {});
    }
  });

  it("features follow the server's tools", async () => {
    // Server lists only search and read tools: no delete, no full graph write tools.
    const server = createFixtureMcpMemoryServer({
      tools: ['search_nodes', 'open_nodes', 'read_graph'],
    });
    const client = await server.connect();
    handles.push(client);
    const listed = (await client.listTools()).map((t) => t.name);

    const adapter = createMcpMemoryAdapter({
      scopeId: 'studio',
      client,
      tools: listed,
      storage: createInMemoryStorage().forAdapter('memory.mcp'),
    });

    expect(adapter.features()).toEqual({
      graph: false,
      search: true,
      erase: false,
      export: true,
    });
    expect(adapter.graph).toBeUndefined();
    expect(adapter.forget).toBeUndefined();
    expect(adapter.export).toBeDefined();
  });
});
