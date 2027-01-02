// M5.48: `memory.mcp` connected to the fixture server passes the full memory conformance suite
// (all ten original cases plus every case for the features it declares).
import { createInMemoryStorage, type MemoryFixture, memoryConformance } from '@cardea/conversation/testing';
import * as vitest from 'vitest';
import { MEMORY_SAMPLES } from '../../../../../packages/conversation/test/support/memory-samples.js';
import {
  CONVERSATION_TOOLS,
  createMcpMemoryAdapter,
  REFERENCE_MEMORY_TOOLS,
} from '../../../src/adapters/memory/mcp/index.js';
import { createFixtureMcpMemoryServer } from '../../support/mcp-memory-fixture.js';

vitest.describe('mcp adapter passes conformance', () => {
  const handles: { close(): Promise<void> }[] = [];

  vitest.afterEach(async () => {
    while (handles.length > 0) {
      await handles
        .pop()!
        .close()
        .catch(() => {});
    }
  });

  memoryConformance(
    {
      id: 'memory.mcp',
      create: async (): Promise<MemoryFixture> => {
        const server = createFixtureMcpMemoryServer();
        const storages = new Map<string, ReturnType<typeof createInMemoryStorage>>();
        return {
          publicEmpty: true,
          async open(scopeId) {
            let s = storages.get(scopeId);
            if (!s) {
              s = createInMemoryStorage();
              storages.set(scopeId, s);
            }
            const client = await server.connect();
            handles.push(client);
            return createMcpMemoryAdapter({
              scopeId,
              client,
              tools: [...REFERENCE_MEMORY_TOOLS, ...CONVERSATION_TOOLS],
              storage: s.forAdapter('memory.mcp'),
            });
          },
          async rewriteStored(scopeId, change) {
            server.rewriteStored(scopeId, change);
          },
        };
      },
    },
    vitest,
    MEMORY_SAMPLES,
  );
});
