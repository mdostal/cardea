// Shared set-up for the public-knowledge tests: one migrated receptionist file, its built-in memory
// and the reader a conversation uses. Fixture text is invented: no real names, numbers or domains.
import type { MemoryCapability } from '@cardea/conversation';
import type { KnowledgeGraph, MemoryWriter } from '@cardea/conversation/public';
import { memoryBuiltin } from '../../src/adapters/memory/builtin/index.js';
import { publicKnowledgeFor } from '../../src/knowledge/public-knowledge.js';
import type { ReceptionistStore } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { createSqliteScopeStorage } from '../../src/store/storage.js';
import { homeWith } from '../calls-store/fixtures.js';

export interface Knowledge {
  fixture: Awaited<ReturnType<typeof homeWith>>;
  store: ReceptionistStore;
  memory: MemoryCapability;
  graph(writer?: MemoryWriter): KnowledgeGraph;
  /** What a conversation reads. A fresh reader per call, as a new call would get. */
  reader(): ReturnType<typeof publicKnowledgeFor>;
}

/** The built-in memory over one receptionist's own file. */
export async function builtinMemoryOf(store: ReceptionistStore, slug: string): Promise<MemoryCapability> {
  return (await memoryBuiltin.create(
    {
      id: slug,
      displayName: slug,
      dir: `receptionists/${slug}/adapters/memory.builtin`,
      secrets: { get: async () => undefined, set: async () => {}, delete: async () => {} },
      storage: createSqliteScopeStorage(store, memoryBuiltin.id),
    },
    {},
  )) as MemoryCapability;
}

export async function knowledgeOf(slug = 'studio'): Promise<Knowledge> {
  const fixture = await homeWith([slug]);
  const store = await fixture.stores.get(fixture.slugs[slug] as Slug);
  const memory = await builtinMemoryOf(store, slug);
  return {
    fixture,
    store,
    memory,
    graph: (writer = 'operator') => {
      const graph = memory.graph?.(writer);
      if (graph === undefined) throw new Error('the built-in memory has no graph');
      return graph;
    },
    reader: () => publicKnowledgeFor(store),
  };
}

/** Everything the reader answers for the given ids and queries: what a caller could hear. */
export async function heard(k: Knowledge, ids: readonly string[], queries: readonly string[]) {
  const reader = k.reader();
  return {
    list: await reader.list(),
    get: await Promise.all(ids.map((id) => reader.get(id))),
    search: await Promise.all(queries.map((query) => reader.search(query))),
  };
}
