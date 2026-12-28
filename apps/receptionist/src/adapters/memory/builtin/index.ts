// `memory.builtin` in the application (R0.6, M5-G). Wraps the engine's `createBuiltinMemory`
// with the application's SQLite `GraphStorage` over the receptionist's own database, runs the
// one-time key-value data move on first open, and fails doctor/startup when SQLite lacks FTS5.
import type { AdapterDescriptor, ScopeStorage } from '@cardea/conversation';
import {
  createBuiltinMemory,
  createMemoryConversationStorage,
  createMemoryGraphStorage,
  memoryBuiltin as engineMemoryBuiltin,
  MEMORY_BUILTIN_ID,
} from '@cardea/conversation/public';
import { registerApplicationKinds } from '../../../knowledge/kinds.js';
import { cleanupKv, withGraphLookup } from './cleanup-kv.js';
import { createSqliteConversationStorage } from './conversation-storage.js';
import { createSqliteGraphStorage, type SqlStore } from './graph-storage.js';
import { moveKvToGraph } from './move-kv.js';

export {
  buildConversationFtsQuery,
  createSqliteConversationStorage,
} from './conversation-storage.js';
export { createSqliteGraphStorage, quoteFtsQuery, type SqliteGraphStorage, type SqlStore } from './graph-storage.js';
export { KV_MOVE_MARKER_KEY, type MoveKvResult, moveKvToGraph } from './move-kv.js';
export { MEMORY_BUILTIN_ID };

const MISSING_FTS5_MESSAGE =
  'memory.builtin requires SQLite FTS5 for full-text search, which is missing in this build.';
const MISSING_FTS5_FIX = 'Use an official Node build that includes SQLite with FTS5.';

/** Host-provided SQLite bridge registered by `store/storage.ts` so this adapter never imports `store/`. */
export interface BuiltinSqliteHost {
  storeForScopeStorage(storage: ScopeStorage): SqlStore | undefined;
  installMemoryForScopeStorage?(storage: ScopeStorage): SqlStore | undefined;
  createInstallScopeStorage?(installStore: SqlStore, adapterId: string): ScopeStorage;
  clearWriteAheadLog(store: SqlStore): Promise<boolean>;
  ensureContactSalt(store: SqlStore): Promise<string>;
  hasFts5(): boolean;
}

let sqliteHost: BuiltinSqliteHost | undefined;

/** Registers the host SQLite bridge (called once by `store/storage.ts`). */
export function registerBuiltinSqliteHost(host: BuiltinSqliteHost): void {
  sqliteHost = host;
}

async function hasTable(store: SqlStore, name: string): Promise<boolean> {
  const row = await store.get("select 1 as found from sqlite_master where type = 'table' and name = ?", [name]);
  return row !== undefined;
}

export interface MemoryBuiltinDescriptorOptions {
  /** Test seam for simulating a SQLite build without FTS5 (M5.15). */
  hasFts5?: () => boolean;
}

/** Builds the `memory.builtin` descriptor wired to SQLite graph storage and FTS5 checks. */
export function createMemoryBuiltinDescriptor(opts: MemoryBuiltinDescriptorOptions = {}): AdapterDescriptor<'memory'> {
  const checkFts5 = (): boolean => (opts.hasFts5 !== undefined ? opts.hasFts5() : (sqliteHost?.hasFts5() ?? true));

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
      const store = sqliteHost?.storeForScopeStorage(scope.storage);
      if (store !== undefined && (await hasTable(store, 'kg_nodes'))) {
        const contactSalt =
          sqliteHost !== undefined && (await hasTable(store, 'meta'))
            ? await sqliteHost.ensureContactSalt(store)
            : undefined;
        const graph = createSqliteGraphStorage(store, contactSalt !== undefined ? { contactSalt } : {});
        await moveKvToGraph(store, graph);
        const host = sqliteHost;
        if (host) await cleanupKv(store, () => host.clearWriteAheadLog(store));
        const installStore = sqliteHost?.installMemoryForScopeStorage?.(scope.storage);
        const installStorage =
          installStore !== undefined && sqliteHost?.createInstallScopeStorage !== undefined
            ? sqliteHost.createInstallScopeStorage(installStore, MEMORY_BUILTIN_ID)
            : undefined;
        const convStore =
          installStore !== undefined && (await hasTable(installStore, 'memory_conversations'))
            ? installStore
            : (await hasTable(store, 'memory_conversations'))
              ? store
              : undefined;
        const conversations =
          convStore !== undefined ? createSqliteConversationStorage(convStore, { graphDb: store }) : undefined;
        return createBuiltinMemory(withGraphLookup(scope.storage, store), {
          graph,
          ...(conversations !== undefined ? { conversations } : {}),
          ...(installStorage !== undefined ? { installStorage } : {}),
        });
      }
      return createBuiltinMemory(scope.storage, {
        graph: createMemoryGraphStorage(),
        conversations: createMemoryConversationStorage(),
      });
    },
  };
  return Object.freeze(descriptor);
}

/** The built-in memory adapter: SQLite knowledge graph + FTS5 in the receptionist's own file. */
export const memoryBuiltin: AdapterDescriptor<'memory'> = createMemoryBuiltinDescriptor();
