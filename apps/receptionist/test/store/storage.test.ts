// B5.19: the SQLite `ScopeStorage` stores every key as `<adapter-id>/<key>`, so an adapter reaches
// only its own prefix, and it lives in one receptionist's own file. The `adapter_kv` table is
// created by the settings migration (f5-settings-model); this test creates the same table by hand.
import { describe, expect, it } from 'vitest';
import { openStore, type Store } from '../../src/store/sqlite.js';
import { ADAPTER_KV_TABLE, createSqliteScopeStorage, hasAdapterStorage } from '../../src/store/storage.js';
import { onCleanup } from './fixtures.js';

/** The exact statement of the settings migration. */
const CREATE_ADAPTER_KV = 'CREATE TABLE adapter_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)';

async function receptionistFile(): Promise<Store> {
  const store = await openStore(':memory:');
  onCleanup(() => store.close());
  await store.exec(CREATE_ADAPTER_KV);
  return store;
}

const rows = (store: Store) =>
  store.all<{ key: string; value: string }>('select key, value from adapter_kv order by key');

describe('R0.14 adapter storage', () => {
  it('adapter keys are namespaced per adapter', async () => {
    const store = await receptionistFile();
    // Two adapters of the same capability share one receptionist's storage.
    const x = createSqliteScopeStorage(store, 'memory.builtin');
    const y = createSqliteScopeStorage(store, 'memory.other');

    await y.set('k', 'the value of Y');
    await x.set('k', 'the value of X');
    // Y's own `k` is unchanged by X's write, and neither reads the other's.
    expect(await y.get('k')).toBe('the value of Y');
    expect(await x.get('k')).toBe('the value of X');
    expect(await rows(store)).toEqual([
      { key: 'memory.builtin/k', value: 'the value of X' },
      { key: 'memory.other/k', value: 'the value of Y' },
    ]);

    // A key only X wrote is nothing to Y.
    await x.set('only-x', '1');
    expect(await y.get('only-x')).toBeUndefined();

    // Deleting through X leaves Y's row.
    await x.delete('k');
    expect(await x.get('k')).toBeUndefined();
    expect(await y.get('k')).toBe('the value of Y');
  });

  it('a key cannot reach into another adapter prefix', async () => {
    const store = await receptionistFile();
    const x = createSqliteScopeStorage(store, 'memory.builtin');
    const y = createSqliteScopeStorage(store, 'memory.other');
    await y.set('k', 'the value of Y');

    // Whatever X names, the stored key starts with X's own prefix.
    for (const key of [
      'memory.other/k',
      '../memory.other/k',
      '/memory.other/k',
      "k' or '1'='1",
      '%',
      'memory.other/%',
    ]) {
      expect(await x.get(key), key).toBeUndefined();
      await x.set(key, 'written by X');
      await x.delete(key);
      await x.set(key, 'written by X');
    }
    expect(await y.get('k')).toBe('the value of Y');
    const stored = await rows(store);
    expect(stored.filter((row) => !row.key.startsWith('memory.builtin/'))).toEqual([
      { key: 'memory.other/k', value: 'the value of Y' },
    ]);
    expect(stored).toHaveLength(7);

    // An adapter id that could close the prefix early is refused, as is an empty key.
    for (const id of ['', 'memory/other', 'memory.other/']) {
      expect(() => createSqliteScopeStorage(store, id), id).toThrow(TypeError);
    }
    await expect(x.get('')).rejects.toThrow(TypeError);
    await expect(x.set('', 'v')).rejects.toThrow(TypeError);
  });

  it('set overwrites, delete removes, and there is no way to list keys', async () => {
    const store = await receptionistFile();
    const storage = createSqliteScopeStorage(store, 'memory.builtin');
    expect(await storage.get('k')).toBeUndefined();
    await storage.set('k', 'one');
    await storage.set('k', 'two');
    expect(await storage.get('k')).toBe('two');
    await storage.delete('k');
    await storage.delete('k');
    expect(await storage.get('k')).toBeUndefined();
    expect(await rows(store)).toEqual([]);

    expect(Object.keys(storage).sort()).toEqual(['delete', 'get', 'set']);
    expect(Object.isFrozen(storage)).toBe(true);
    await expect(storage.set('k', 7 as unknown as string)).rejects.toThrow(TypeError);
  });

  it('two receptionists do not share storage', async () => {
    const a = await receptionistFile();
    const b = await receptionistFile();
    const inA = createSqliteScopeStorage(a, 'memory.builtin');
    const inB = createSqliteScopeStorage(b, 'memory.builtin');
    await inA.set('k', 'only in A');
    expect(await inB.get('k')).toBeUndefined();
    await inB.set('k', 'only in B');
    expect(await inA.get('k')).toBe('only in A');
    expect(await rows(b)).toEqual([{ key: 'memory.builtin/k', value: 'only in B' }]);
  });

  it('reports whether a file has the adapter storage table', async () => {
    const without = await openStore(':memory:');
    onCleanup(() => without.close());
    expect(ADAPTER_KV_TABLE).toBe('adapter_kv');
    expect(await hasAdapterStorage(without)).toBe(false);
    expect(await hasAdapterStorage(await receptionistFile())).toBe(true);
  });
});
