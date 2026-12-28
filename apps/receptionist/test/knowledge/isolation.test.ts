// M5.10: Each receptionist has its own SQLite knowledge graph file and never reads another's
// across lookup, search, public().search, and neighbours.
import type { MemoryCapability } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import type { ChooseAdapter } from '../../src/core/adapters.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import { RECEPTIONIST_APPLICATION_ID } from '../../src/store/receptionist-store.js';
import { openStore } from '../../src/store/sqlite.js';
import { receptionistDbPath } from '../store/fixtures.js';
import { homeWith } from '../support/adapter-home.js';

const chooseBuiltin: ChooseAdapter = (_scopeId, capability) =>
  capability === 'memory' ? { adapterId: 'memory.builtin', settings: {}, revision: 1 } : null;

async function memoryOf(runtime: ReturnType<ReturnType<typeof createAdapterMechanism>['open']>, slug: string) {
  const resolved = await runtime.resolver.get(slug, 'memory');
  if (!resolved.ok) throw new Error(resolved.reason);
  return resolved.instance as MemoryCapability;
}

describe('M5.10 receptionist knowledge graph isolation', () => {
  it('two receptionists never read each other', async () => {
    const home = await homeWith('alpha', 'beta');
    const runtime = createAdapterMechanism({ env: {}, choose: chooseBuiltin }).open(home);
    try {
      const alpha = await memoryOf(runtime, 'alpha');
      const beta = await memoryOf(runtime, 'beta');
      const alphaGraph = alpha.graph!('operator');
      const betaGraph = beta.graph!('operator');

      const sharedEmail = 'person@example.com';
      const rareWord = 'xylophonist';

      await alphaGraph.upsertNode({ id: 'person-alpha', kind: 'person', title: 'Alpha Contact' });
      await alphaGraph.setKeys('person-alpha', [{ kind: 'email', value: sharedEmail }]);
      await alphaGraph.upsertNode({
        id: 'note-alpha',
        kind: 'info',
        title: `Alpha ${rareWord}`,
        body: `Alpha private ${rareWord} body`,
      });
      await alphaGraph.link({
        from: 'person-alpha',
        to: 'note-alpha',
        rel: 'about',
        visibility: 'private',
        provenance: 'operator',
      });
      await alpha.put(
        'pub-alpha',
        {
          id: 'pub-alpha',
          kind: 'faq',
          title: `Alpha public ${rareWord}`,
          body: `Alpha public answer about ${rareWord}`,
          updated_at: '2026-01-01',
        },
        { visibility: 'public', provenance: 'operator' },
      );

      await betaGraph.upsertNode({ id: 'person-beta', kind: 'person', title: 'Beta Contact' });
      await betaGraph.setKeys('person-beta', [{ kind: 'email', value: sharedEmail }]);
      await betaGraph.upsertNode({
        id: 'note-beta',
        kind: 'info',
        title: `Beta ${rareWord}`,
        body: `Beta private ${rareWord} body`,
      });
      await betaGraph.link({
        from: 'person-beta',
        to: 'note-beta',
        rel: 'about',
        visibility: 'private',
        provenance: 'operator',
      });
      await beta.put(
        'pub-beta',
        {
          id: 'pub-beta',
          kind: 'faq',
          title: `Beta public ${rareWord}`,
          body: `Beta public answer about ${rareWord}`,
          updated_at: '2026-01-01',
        },
        { visibility: 'public', provenance: 'operator' },
      );

      // lookup
      const alphaLookup = await alphaGraph.lookup('email', sharedEmail);
      const betaLookup = await betaGraph.lookup('email', sharedEmail);
      expect(alphaLookup.map((n) => n.id)).toEqual(['person-alpha']);
      expect(betaLookup.map((n) => n.id)).toEqual(['person-beta']);

      // search
      const alphaSearch = await alphaGraph.search(rareWord);
      const betaSearch = await betaGraph.search(rareWord);
      // Operator search sees the receptionist's own nodes, its public entries among them, and never the other's.
      expect(alphaSearch.map((h) => h.node.id).sort()).toEqual(['note-alpha', 'pub-alpha']);
      expect(betaSearch.map((h) => h.node.id).sort()).toEqual(['note-beta', 'pub-beta']);

      // public().search
      const alphaPublic = await alpha.public().search!(rareWord);
      const betaPublic = await beta.public().search!(rareWord);
      expect(alphaPublic.map((e) => e.id)).toEqual(['pub-alpha']);
      expect(betaPublic.map((e) => e.id)).toEqual(['pub-beta']);

      // neighbours
      const alphaNeighbours = await alphaGraph.neighbours('person-alpha', { depth: 2 });
      const betaNeighbours = await betaGraph.neighbours('person-beta', { depth: 2 });
      expect(alphaNeighbours.map((n) => n.id)).toEqual(['note-alpha']);
      expect(betaNeighbours.map((n) => n.id)).toEqual(['note-beta']);
    } finally {
      await runtime.close();
    }

    // Verify on disk that the two database files share no row.
    const alphaStore = await openStore(receptionistDbPath(home, 'alpha'), {
      applicationId: RECEPTIONIST_APPLICATION_ID,
    });
    const betaStore = await openStore(receptionistDbPath(home, 'beta'), {
      applicationId: RECEPTIONIST_APPLICATION_ID,
    });
    try {
      const alphaIds = (await alphaStore.all<{ id: string }>('select id from kg_nodes')).map((r) => r.id);
      const betaIds = (await betaStore.all<{ id: string }>('select id from kg_nodes')).map((r) => r.id);
      expect(alphaIds.some((id) => betaIds.includes(id))).toBe(false);
    } finally {
      await alphaStore.close();
      await betaStore.close();
    }
  });
});
