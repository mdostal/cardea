// An in-memory host for `ScopeStorage`, for tests and for hosts with nothing
// to persist. It keeps the rule of every host: keys are stored as
// `<adapter-id>/<key>`, so an adapter reaches only its own prefix.
import { adapterStorageKey, type ScopeStorage } from '../capabilities/scope.js';

/** One scope's storage in memory. */
export interface InMemoryStorage {
  /** The storage one adapter is handed: its own key prefix and nothing else. */
  forAdapter(adapterId: string): ScopeStorage;
  /** A copy of everything stored, by stored key (`<adapter-id>/<key>`). */
  dump(): Record<string, string>;
  /** Rewrites every stored value in place, as someone with write access to the file could. */
  rewrite(change: (value: string, storedKey: string) => string): void;
}

export function createInMemoryStorage(): InMemoryStorage {
  const rows = new Map<string, string>();
  return {
    forAdapter(adapterId) {
      // Checked once, here, so a bad adapter id fails before any read or write.
      adapterStorageKey(adapterId, 'check');
      return Object.freeze({
        get: async (key: string) => rows.get(adapterStorageKey(adapterId, key)),
        set: async (key: string, value: string) => {
          if (typeof value !== 'string') throw new TypeError('a stored value must be a string');
          rows.set(adapterStorageKey(adapterId, key), value);
        },
        delete: async (key: string) => {
          rows.delete(adapterStorageKey(adapterId, key));
        },
      });
    },
    dump: () => Object.fromEntries(rows),
    rewrite(change) {
      for (const [storedKey, value] of [...rows]) rows.set(storedKey, change(value, storedKey));
    },
  };
}
