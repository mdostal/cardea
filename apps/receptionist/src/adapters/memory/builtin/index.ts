// `memory.builtin` in the application (R0.6, M5-G). Wraps the engine's `createBuiltinMemory`
// with the application's SQLite `GraphStorage` over the receptionist's own database, runs the
// one-time key-value data move on first open, and fails doctor/startup when SQLite lacks FTS5.
import type { AdapterDescriptor } from '@cardea/conversation';
import {
  createBuiltinMemory,
  createMemoryGraphStorage,
  MEMORY_BUILTIN_ID,
  memoryBuiltin as engineMemoryBuiltin,
} from '@cardea/conversation/public';
import { registerApplicationKinds } from '../../../knowledge/kinds.js';
import { ensureContactSalt } from '../../../store/contact-salt.js';
import { hasSqliteFts5, type Store } from '../../../store/sqlite.js';
import { storeForScopeStorage } from '../../../store/storage.js';
import { createSqliteGraphStorage } from './graph-storage.js';
import { moveKvToGraph } from './move-kv.js';

export { MEMORY_BUILTIN_ID };
export { createSqliteGraphStorage, quoteFtsQuery, type SqliteGraphStorage } from './graph-storage.js';
export { KV_MOVE_MARKER_KEY, type MoveKvResult, moveKvToGraph } from './move-kv.js';

const MISSING_FTS5_MESSAGE =
  'memory.builtin requires SQLite FTS5 for full-text search, which is missing in this build.';
const MISSING_FTS5_FIX = 'Use an official Node build that includes SQLite with FTS5.';

async function hasTable(store: Store, name: string): Promise<boolean> {
  const row = await store.get("select 1 as found from sqlite_master where type = 'table' and name = ?", [name]);
  return row !== undefined;
}

export interface MemoryBuiltinDescriptorOptions {
  /** Test seam for simulating a SQLite build without FTS5 (M5.15). */
  hasFts5?: () => boolean;
}

/** Builds the `memory.builtin` descriptor wired to SQLite graph storage and FTS5 checks. */
export function createMemoryBuiltinDescriptor(
  opts: MemoryBuiltinDescriptorOptions = {},
): AdapterDescriptor<'memory'> {
  const checkFts5 = opts.hasFts5 ?? hasSqliteFts5;

  const descriptor: AdapterDescriptor<'memory'> = {
    descriptorVersion: engineMemoryBuiltin.descriptorVersion,
    id: MEMORY_BUILTIN_ID,
    capability: 'memory',
    title: engineMemoryBuiltin.title,
    summary: engineMemoryBuiltin.summary,
    firstParty: true,
    needsStorage: true,
    settingsVersion: engineMemoryBuiltin.settingsVersion,
    settingsSchema: engineMemoryBuiltin.settingsSchema,
    secrets: engineMemoryBuiltin.secrets,
    wizardSteps: engineMemoryBuiltin.wizardSteps,
    doctor: async () => {
      if (!checkFts5()) {
        return [{ level: 'fail', message: MISSING_FTS5_MESSAGE, fix: MISSING_FTS5_FIX }];
      }
      return [{ level: 'ok', message: `${MEMORY_BUILTIN_ID} keeps memory in the receptionist's own file (FTS5 ok)` }];
    },
    create: async (scope) => {
      registerApplicationKinds();
      if (scope.storage === undefined) {
        throw new Error(`${MEMORY_BUILTIN_ID} needs adapter storage, and the host gave none`);
      }
      if (!checkFts5()) {
        throw new Error(MISSING_FTS5_MESSAGE);
      }
      const store = storeForScopeStorage(scope.storage);
      if (store !== undefined && (await hasTable(store, 'kg_nodes'))) {
        const contactSalt = (await hasTable(store, 'meta')) ? await ensureContactSalt(store) : undefined;
        const graph = createSqliteGraphStorage(store, contactSalt !== undefined ? { contactSalt } : {});
        await moveKvToGraph(store, graph);
        return createBuiltinMemory(scope.storage, { graph });
      }
      return createBuiltinMemory(scope.storage, { graph: createMemoryGraphStorage() });
    },
  };
  return Object.freeze(descriptor);
}

/** The built-in memory adapter: SQLite knowledge graph + FTS5 in the receptionist's own file. */
export const memoryBuiltin: AdapterDescriptor<'memory'> = createMemoryBuiltinDescriptor();
