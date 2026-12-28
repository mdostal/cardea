// M5.13: At 5,000 nodes and 10,000 edges, lookup, search and depth-3 neighbours return the
// expected rows, EXPLAIN QUERY PLAN shows index searches with no full table scan of kg_nodes,
// kg_node_keys or kg_edges, and the recursive CTE terminates on a cycle.
import { describe, expect, it } from 'vitest';
import { createSqliteGraphStorage, quoteFtsQuery } from '../../src/adapters/memory/builtin/index.js';
import { migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS } from '../../src/store/receptionist-store.js';
import { openStore } from '../../src/store/sqlite.js';

interface PlanRow {
  detail: string;
}

function assertNoFullScan(plan: readonly PlanRow[], forbiddenTables: readonly string[]): void {
  for (const row of plan) {
    for (const table of forbiddenTables) {
      expect(row.detail).not.toMatch(new RegExp(`\\bSCAN\\s+${table}\\b`, 'i'));
    }
  }
}

describe('M5.13 scale and index usage', () => {
  it('expected size uses the indexes', async () => {
    const store = await openStore(':memory:');
    try {
      await migrate(store, RECEPTIONIST_MIGRATIONS);
      const storage = createSqliteGraphStorage(store);
      const now = '2026-02-01T00:00:00.000Z';

      // Seed 5,000 nodes and 10,000 edges in one transaction for speed.
      await store.transaction(async (tx) => {
        for (let i = 0; i < 5000; i++) {
          const id = `n-${i}`;
          const title = i === 4242 ? 'Needleperson Quasar' : `Node ${i}`;
          const body = i === 4242 ? 'Unique quasar needle body text' : `Body for node ${i}`;
          await tx.run(
            `insert into kg_nodes (id, kind, title, body, props_json, visibility, provenance, contact_id, created_at, updated_at)
             values (?, 'person', ?, ?, '{}', 'private', 'operator', null, ?, ?)`,
            [id, title, body, now, now],
          );
          if (i === 4242) {
            await tx.run(
              `insert into kg_node_keys (kind, normalised, node_id, value, contact_id)
               values ('email', 'needle@example.com', ?, 'needle@example.com', null)`,
              [id],
            );
            await tx.run('insert into kg_fts (node_id, title, body) values (?, ?, ?)', [id, title, body]);
          }
        }
        // 10,000 edges: two edges per node, plus a cycle n-0 -> n-1 -> n-2 -> n-0 and n-2 -> n-3.
        for (let i = 0; i < 5000; i++) {
          const next1 = `n-${(i + 1) % 5000}`;
          const next2 = `n-${(i + 2) % 5000}`;
          await tx.run(
            `insert into kg_edges (from_id, to_id, rel, valid_from, valid_to, visibility, provenance)
             values (?, ?, 'about', null, null, 'private', 'operator')`,
            [`n-${i}`, next1],
          );
          await tx.run(
            `insert into kg_edges (from_id, to_id, rel, valid_from, valid_to, visibility, provenance)
             values (?, ?, 'works_at', null, null, 'private', 'operator')`,
            [`n-${i}`, next2],
          );
        }
        // Explicit 3-node cycle on rel='referred_by': n-0 -> n-1 -> n-2 -> n-0, plus n-2 -> n-3.
        await tx.run(
          `insert into kg_edges (from_id, to_id, rel, valid_from, valid_to, visibility, provenance)
           values ('n-0', 'n-1', 'referred_by', null, null, 'private', 'operator'),
                  ('n-1', 'n-2', 'referred_by', null, null, 'private', 'operator'),
                  ('n-2', 'n-0', 'referred_by', null, null, 'private', 'operator'),
                  ('n-2', 'n-3', 'referred_by', null, null, 'private', 'operator')`,
        );
      });

      // 1. lookup
      const lookupIds = await storage.findNodesByKey('email', 'needle@example.com');
      expect(lookupIds).toEqual(['n-4242']);
      const lookupPlan = await store.all<PlanRow>(
        'explain query plan select node_id from kg_node_keys where kind = ? and normalised = ? order by node_id asc',
        ['email', 'needle@example.com'],
      );
      assertNoFullScan(lookupPlan, ['kg_nodes', 'kg_node_keys', 'kg_edges']);
      expect(lookupPlan.some((p) => /SEARCH.*kg_node_keys/i.test(p.detail))).toBe(true);

      // 2. search
      const searchHits = await storage.searchText('all', 'quasar', 5);
      expect(searchHits.map((h) => h.id)).toEqual(['n-4242']);
      const searchPlan = await store.all<PlanRow>(
        'explain query plan select node_id, bm25(kg_fts) as rank from kg_fts where kg_fts match ? order by rank asc limit ?',
        [quoteFtsQuery('quasar'), 5],
      );
      assertNoFullScan(searchPlan, ['kg_nodes', 'kg_node_keys', 'kg_edges']);

      // 3. depth-3 neighbours with cycle
      const neighbours = await storage.neighbours!('n-0', { rel: 'referred_by', depth: 3, at: now });
      expect(neighbours.map((n) => n.id).sort()).toEqual(['n-1', 'n-2', 'n-3']);

      const neighboursPlan = await store.all<PlanRow>(
        `explain query plan
         with recursive reach(node_id, depth) as (
           select e.to_id, 1
           from kg_edges e
           where e.from_id = ?
             and e.rel = ?
             and (e.valid_from is null or e.valid_from <= ?)
             and (e.valid_to is null or e.valid_to >= ?)
           union
           select e.to_id, r.depth + 1
           from reach r
           join kg_edges e on e.from_id = r.node_id
           where r.depth < ?
             and e.rel = ?
             and (e.valid_from is null or e.valid_from <= ?)
             and (e.valid_to is null or e.valid_to >= ?)
         )
         select distinct n.id from reach r cross join kg_nodes n on n.id = r.node_id where r.node_id != ?`,
        ['n-0', 'referred_by', now, now, 3, 'referred_by', now, now, 'n-0'],
      );
      assertNoFullScan(neighboursPlan, ['kg_nodes', 'kg_node_keys', 'kg_edges']);
      expect(
        neighboursPlan.some((p) => /SEARCH.*kg_edges/i.test(p.detail)),
        JSON.stringify(neighboursPlan),
      ).toBe(true);
      expect(
        neighboursPlan.some((p) => /SEARCH.*(kg_nodes|\bn\b)/i.test(p.detail)),
        JSON.stringify(neighboursPlan),
      ).toBe(true);
    } finally {
      await store.close();
    }
  });
});
