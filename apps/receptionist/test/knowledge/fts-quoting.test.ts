// M5.12: Search text containing FTS5 operators, quotes, column filters and NEAR expressions
// never raises a SQL or FTS error and is matched as plain words.
import type { MemoryCapability } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { memoryBuiltin, quoteFtsQuery } from '../../src/adapters/memory/builtin/index.js';
import { migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS } from '../../src/store/receptionist-store.js';
import { openStore } from '../../src/store/sqlite.js';
import { createSqliteScopeStorage } from '../../src/store/storage.js';

describe('M5.12 FTS5 query quoting', () => {
  it('query text is never syntax', async () => {
    const store = await openStore(':memory:');
    try {
      await migrate(store, RECEPTIONIST_MIGRATIONS);
      const storage = createSqliteScopeStorage(store, memoryBuiltin.id);
      const memory = (await memoryBuiltin.create(
        {
          id: 'studio',
          displayName: 'Studio',
          dir: 'receptionists/studio/adapters/memory.builtin',
          secrets: { get: async () => undefined, set: async () => {}, delete: async () => {} },
          storage,
        },
        {},
      )) as MemoryCapability;

      const graph = memory.graph!('operator');
      await graph.upsertNode({
        id: 'doc-1',
        kind: 'info',
        title: 'Pricing guide',
        body: 'Standard alpha and beta advisory rates.',
      });
      await memory.put(
        'pub-1',
        {
          id: 'pub-1',
          kind: 'faq',
          title: 'Public pricing',
          body: 'Standard alpha and beta advisory rates.',
          updated_at: '2026-02-01',
        },
        { visibility: 'public', provenance: 'operator' },
      );

      const hostileQueries = [
        'alpha NEAR/3 beta',
        'title:secret OR body:"unterminated',
        '"alpha" AND NOT (beta OR *)',
        '^^^ --- ((( ))) ::: """',
        'nonexistent_col:alpha',
        'alpha* OR NEAR(alpha beta, 2)',
      ];

      for (const q of hostileQueries) {
        const privHits = await graph.search(q);
        const pubHits = await memory.public().search!(q);
        expect(Array.isArray(privHits)).toBe(true);
        expect(Array.isArray(pubHits)).toBe(true);
      }

      // Plain word matching works even inside a hostile-looking query.
      const hits = await graph.search('title:alpha NEAR/2 "beta"');
      // The public entry is a node too, so the operator's own search finds both.
      expect(hits.map((h) => h.node.id).sort()).toEqual(['doc-1', 'pub-1']);
      const pubHits = await memory.public().search!('title:alpha NEAR/2 "beta"');
      expect(pubHits.map((e) => e.id)).toEqual(['pub-1']);

      // Punctuation-only query quotes to empty string and returns empty results safely.
      expect(quoteFtsQuery('""" ::: () *')).toBe('');
      expect(await graph.search('""" ::: () *')).toEqual([]);
    } finally {
      await store.close();
    }
  });
});
