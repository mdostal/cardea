// M6.01: memoryConformance runs on an adapter with `conversations` (memory.builtin over SQLite)
// and on one without (memoryTestAdapter), and both pass; two contacts whose calls hold the same
// words never see each other's passages.
import type { MemoryCapability } from '@cardea/conversation';
import {
  type MemoryFixture,
  memoryConformance,
  memoryTestAdapter,
  memoryUnderTest,
} from '@cardea/conversation/testing';
import * as vitest from 'vitest';
import { MEMORY_SAMPLES } from '../../../../../packages/conversation/test/support/memory-samples.js';
import { memoryBuiltin } from '../../../src/adapters/memory/builtin/index.js';
import { migrate } from '../../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS } from '../../../src/store/receptionist-store.js';
import { openStore, type Store } from '../../../src/store/sqlite.js';
import { createSqliteScopeStorage } from '../../../src/store/storage.js';

function sqliteFixture(): MemoryFixture & { dispose(): Promise<void> } {
  const stores = new Map<string, Promise<Store>>();
  const storeOf = (scopeId: string): Promise<Store> => {
    let store = stores.get(scopeId);
    if (store === undefined) {
      store = openStore(':memory:').then(async (opened) => {
        await migrate(opened, RECEPTIONIST_MIGRATIONS);
        return opened;
      });
      stores.set(scopeId, store);
    }
    return store;
  };
  return {
    async open(scopeId) {
      const storage = createSqliteScopeStorage(await storeOf(scopeId), memoryBuiltin.id);
      const scope = {
        id: scopeId,
        displayName: scopeId,
        dir: `receptionists/${scopeId}/adapters/${memoryBuiltin.id}`,
        secrets: { get: async () => undefined, set: async () => {}, delete: async () => {} },
        storage,
      };
      return (await memoryBuiltin.create(scope, {})) as MemoryCapability;
    },
    async rewriteStored(scopeId, change) {
      const store = await storeOf(scopeId);
      for (const row of await store.all<{ key: string; value: string }>('select key, value from adapter_kv')) {
        await store.run('update adapter_kv set value = ? where key = ?', [change(row.value), row.key]);
      }
      for (const row of await store.all<{ id: string; visibility: string }>('select id, visibility from kg_nodes')) {
        const updated = JSON.parse(change(JSON.stringify({ visibility: row.visibility }))) as {
          visibility?: unknown;
        };
        const vis = typeof updated.visibility === 'string' ? updated.visibility : '';
        await store.run('update kg_nodes set visibility = ? where id = ?', [
          vis === 'public' ? 'public' : 'private',
          row.id,
        ]);
      }
    },
    async dispose() {
      for (const store of stores.values()) await (await store).close();
    },
  };
}

// Adapter with `conversations` enabled (SQLite memory.builtin):
memoryConformance({ id: 'memory.builtin.sqlite', create: async () => sqliteFixture() }, vitest, MEMORY_SAMPLES);

// Adapter without `conversations`:
memoryConformance(memoryUnderTest(memoryTestAdapter()), vitest, MEMORY_SAMPLES);
