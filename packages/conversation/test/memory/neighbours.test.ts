import { describe, expect, it } from 'vitest';
import { createBuiltinMemory, createMemoryGraphStorage } from '../../src/public.js';
import { createInMemoryStorage } from '../../src/testing/index.js';

describe('M5.5 graph neighbours', () => {
  it('validity window and cycle', async () => {
    const kv = createInMemoryStorage().forAdapter('memory.builtin');
    const memory = createBuiltinMemory(kv, { graph: createMemoryGraphStorage() });
    const g = memory.graph?.('operator');
    if (g === undefined) throw new Error('expected graph');

    for (const id of ['n-a', 'n-b', 'n-c', 'n-expired']) {
      await g.upsertNode({ id, kind: 'note', title: id });
    }

    // Cycle of three nodes: n-a -> n-b -> n-c -> n-a
    await g.link({ from: 'n-a', to: 'n-b', rel: 'relates_to_operator', visibility: 'private', provenance: 'operator' });
    await g.link({ from: 'n-b', to: 'n-c', rel: 'relates_to_operator', visibility: 'private', provenance: 'operator' });
    await g.link({ from: 'n-c', to: 'n-a', rel: 'relates_to_operator', visibility: 'private', provenance: 'operator' });

    // Edge valid for last year only
    await g.link({
      from: 'n-a',
      to: 'n-expired',
      rel: 'relates_to_operator',
      valid_from: '2025-01-01T00:00:00.000Z',
      valid_to: '2025-12-31T23:59:59.000Z',
      visibility: 'private',
      provenance: 'operator',
    });

    const today = '2026-12-13T12:00:00.000Z';
    const reached = await g.neighbours('n-a', { rel: 'relates_to_operator', depth: 3, at: today });
    expect(reached.map((n) => n.id)).toEqual(['n-b', 'n-c']);
  });
});
