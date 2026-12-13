import { describe, expect, it } from 'vitest';
import {
  createBuiltinMemory,
  createMemoryGraphStorage,
  type PublicEntry,
  PublicEntrySchema,
} from '../../src/public.js';
import { createInMemoryStorage } from '../../src/testing/index.js';

describe('M5.4 public search isolation', () => {
  it('private text never changes a public result', async () => {
    const kv = createInMemoryStorage().forAdapter('memory.builtin');
    const memory = createBuiltinMemory(kv, { graph: createMemoryGraphStorage() });
    const rare = 'narwhal7392';

    const entry: PublicEntry = {
      id: 'faq-narwhal',
      kind: 'faq',
      title: `About ${rare}`,
      body: `Public details for ${rare}.`,
      updated_at: '2026-03-01',
    };
    await memory.put('faq-narwhal', entry, { visibility: 'public', provenance: 'operator' });

    const g = memory.graph?.('operator');
    const pubSearch = memory.public().search;
    if (g === undefined || pubSearch === undefined) throw new Error('expected graph and search');
    await g.upsertNode({
      id: 'private-narwhal',
      kind: 'note',
      title: `Secret ${rare} ${rare} ${rare}`,
      body: `Private notes about ${rare}.`,
      visibility: 'private',
    });

    const beforeDelete = await pubSearch(rare, { limit: 5 });
    expect(beforeDelete).toEqual([entry]);
    expect(PublicEntrySchema.safeParse(beforeDelete[0]).success).toBe(true);

    await g.removeNode('private-narwhal');
    const afterDelete = await pubSearch(rare, { limit: 5 });
    expect(afterDelete).toEqual(beforeDelete);
  });
});
