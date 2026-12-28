// The storage an adapter is handed (R0.14, B5.19): a `ScopeStorage` over the `adapter_kv` table of
// one receptionist's own file. Every key is stored as `<adapter-id>/<key>`, so an adapter addresses
// only its own prefix, and the Store reaches only that receptionist's file, so one receptionist's
// adapters never read another's. There is no way to list keys.
import { adapterStorageKey, type ScopeStorage } from '@cardea/conversation';
import { registerBuiltinSqliteHost } from '../adapters/memory/builtin/index.js';
import { registerChannelSaltResolver } from '../channels/kind.js';
import { ensureContactSalt } from './contact-salt.js';
import { clearWriteAheadLog, hasSqliteFts5, type Store } from './sqlite.js';

/** The table the settings migration creates: `adapter_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)`. */
export const ADAPTER_KV_TABLE = 'adapter_kv';

/** True when this receptionist's file has the adapter storage table. */
export async function hasAdapterStorage(store: Store): Promise<boolean> {
  const table = await store.get("select 1 as found from sqlite_master where type = 'table' and name = ?", [
    ADAPTER_KV_TABLE,
  ]);
  return table !== undefined;
}

const STORE_BY_STORAGE = new WeakMap<ScopeStorage, Store>();

/** Returns the underlying receptionist `Store` for a `ScopeStorage` created by `createSqliteScopeStorage`. */
export function storeForScopeStorage(storage: ScopeStorage): Store | undefined {
  return STORE_BY_STORAGE.get(storage);
}

/** Returns the install memory `Store` attached to the receptionist `Store` behind `storage`, if any. */
export function installMemoryForScopeStorage(storage: ScopeStorage): Store | undefined {
  const store = STORE_BY_STORAGE.get(storage) as (Store & { installMemory?: Store }) | undefined;
  return store?.installMemory;
}

/**
 * Records that `scoped` (the sealed copy `createScope` hands an adapter) reaches the same file as
 * `storage`, so the built-in memory finds its receptionist's Store through either handle.
 */
export function linkScopeStorage(scoped: ScopeStorage, storage: ScopeStorage): void {
  const store = STORE_BY_STORAGE.get(storage);
  if (store !== undefined) STORE_BY_STORAGE.set(scoped, store);
}

registerBuiltinSqliteHost({
  storeForScopeStorage,
  installMemoryForScopeStorage,
  createInstallScopeStorage: (installStore, adapterId) => createSqliteScopeStorage(installStore as Store, adapterId),
  clearWriteAheadLog: (store) => clearWriteAheadLog(store as Store),
  ensureContactSalt: (store) => ensureContactSalt(store as Store),
  hasFts5: hasSqliteFts5,
});

registerChannelSaltResolver(async (storage) => {
  const store = storeForScopeStorage(storage);
  return store === undefined ? undefined : ensureContactSalt(store);
});

/** One adapter's storage in one receptionist's file. `store` is that receptionist's own Store. */
export function createSqliteScopeStorage(store: Store, adapterId: string): ScopeStorage {
  // Checked once, here, so a bad adapter id fails before any read or write.
  adapterStorageKey(adapterId, 'check');
  const storage: ScopeStorage = {
    async get(key) {
      const row = await store.get<{ value: string }>('select value from adapter_kv where key = ?', [
        adapterStorageKey(adapterId, key),
      ]);
      return row?.value;
    },
    async set(key, value) {
      if (typeof value !== 'string') throw new TypeError('a stored value must be a string');
      await store.run(
        'insert into adapter_kv (key, value) values (?, ?) on conflict (key) do update set value = excluded.value',
        [adapterStorageKey(adapterId, key), value],
      );
    },
    async delete(key) {
      await store.run('delete from adapter_kv where key = ?', [adapterStorageKey(adapterId, key)]);
    },
  };
  const frozen = Object.freeze(storage);
  STORE_BY_STORAGE.set(frozen, store);
  return frozen;
}
