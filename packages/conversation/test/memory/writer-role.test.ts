import { describe, expect, it } from 'vitest';
import type { KnowledgeNodeInput, MemoryProvenance, MemoryWriter } from '../../src/index.js';
import { createBuiltinMemory, createMemoryGraphStorage } from '../../src/public.js';
import { createInMemoryStorage } from '../../src/testing/index.js';

describe('M5.91 writer role provenance', () => {
  it('provenance comes from the writer role', async () => {
    const kv = createInMemoryStorage().forAdapter('memory.builtin');
    const memory = createBuiltinMemory(kv, { graph: createMemoryGraphStorage() });

    const cases: Array<[MemoryWriter, MemoryProvenance, string]> = [
      ['operator', 'operator', 'external'],
      ['import', 'external', 'operator'],
      ['system', 'summary', 'operator'],
    ];

    for (const [role, expected, forged] of cases) {
      const g = memory.graph?.(role);
      if (g === undefined) throw new Error('expected graph');
      const input = {
        id: `node-${role}`,
        kind: 'note',
        title: `Node from ${role}`,
        provenance: forged,
      } as unknown as KnowledgeNodeInput;

      const written = await g.upsertNode(input);
      expect(written.provenance).toBe(expected);

      const readBack = await g.getNode(`node-${role}`);
      expect(readBack?.provenance).toBe(expected);
    }
  });
});
