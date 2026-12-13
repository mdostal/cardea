import { describe, expect, it } from 'vitest';
import { createBuiltinMemory, createMemoryGraphStorage } from '../../src/public.js';
import { createInMemoryStorage } from '../../src/testing/index.js';

describe('M5.3 graph visibility', () => {
  it('private by default and on tamper', async () => {
    const kv = createInMemoryStorage().forAdapter('memory.builtin');
    const graphStorage = createMemoryGraphStorage();
    const memory = createBuiltinMemory(kv, { graph: graphStorage });
    const g = memory.graph?.('operator');
    if (g === undefined) throw new Error('expected graph');

    const defaultNode = await g.upsertNode({
      id: 'default-priv',
      kind: 'note',
      title: 'Default visibility note',
      body: 'Contains raretoken123.',
    });
    expect(defaultNode.visibility).toBe('private');

    await g.upsertNode({
      id: 'tampered-node',
      kind: 'note',
      title: 'Initially public note',
      body: 'Contains raretoken123.',
      visibility: 'public',
    });
    expect((await g.getNode('tampered-node'))?.visibility).toBe('public');

    // Alter stored visibility to an unknown value.
    graphStorage.rewriteRaw((raw) => {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed.id === 'tampered-node') parsed.visibility = 'everyone';
      return JSON.stringify(parsed);
    });

    expect((await g.getNode('default-priv'))?.visibility).toBe('private');
    expect((await g.getNode('tampered-node'))?.visibility).toBe('private');
    expect(await memory.public().list()).toEqual([]);
    expect(await memory.public().get('default-priv')).toBeUndefined();
    expect(await memory.public().get('tampered-node')).toBeUndefined();
    expect(await memory.public().search?.('raretoken123')).toEqual([]);
  });
});
