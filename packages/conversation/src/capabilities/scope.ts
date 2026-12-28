import type { DoctorContext } from '../doctor-types.js';
import type { ScopedSecrets } from './secrets.js';

/**
 * Small key-value storage for one adapter in one receptionist. The host
 * namespaces every key by adapter id, so an adapter reaches only its own
 * keys; there is no list or enumeration method.
 */
export interface ScopeStorage {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/**
 * The per-receptionist handle an adapter is created with: a frozen object of
 * closures. It names one receptionist only and exposes no list, registry,
 * resolver or other scope. `storage` is present only when the descriptor sets
 * `needsStorage`.
 */
export interface Scope {
  readonly id: string;
  readonly displayName: string;
  readonly secrets: ScopedSecrets;
  /** The adapter's own directory under this receptionist. */
  readonly dir: string;
  readonly storage?: ScopeStorage;
}

/** A frozen, prototype-less object holding exactly the given own properties. */
function sealed<T extends object>(fields: T): T {
  return Object.freeze(Object.assign(Object.create(null) as T, fields));
}

/**
 * Wraps a secrets handle in fresh closures, so the adapter cannot reach the
 * backing object (its class, fields or other methods) through the scope.
 */
function wrapSecrets(secrets: ScopedSecrets): ScopedSecrets {
  return sealed<ScopedSecrets>({
    get: (name) => secrets.get(name),
    set: (name, value) => secrets.set(name, value),
    delete: (name) => secrets.delete(name),
  });
}

function wrapStorage(storage: ScopeStorage): ScopeStorage {
  return sealed<ScopeStorage>({
    get: (key) => storage.get(key),
    set: (key, value) => storage.set(key, value),
    delete: (key) => storage.delete(key),
  });
}

/**
 * Builds the handle one adapter is created with in one scope. The result and
 * its `secrets` and `storage` are frozen, prototype-less objects of closures
 * over the given handles: no list or enumeration method, no registry, no
 * resolver, no other capability and no other scope is reachable from them.
 * `storage` is set only when given.
 */
export function createScope(opts: {
  id: string;
  displayName: string;
  dir: string;
  secrets: ScopedSecrets;
  storage?: ScopeStorage;
}): Scope {
  const fields: { -readonly [K in keyof Scope]: Scope[K] } = {
    id: opts.id,
    displayName: opts.displayName,
    dir: opts.dir,
    secrets: wrapSecrets(opts.secrets),
  };
  if (opts.storage !== undefined) fields.storage = wrapStorage(opts.storage);
  return sealed<Scope>(fields);
}

/**
 * Builds the read-only view an adapter's `doctor` gets of one scope: a
 * frozen, prototype-less object of closures. It says whether a declared
 * secret is set, never its value, and reads environment variables through the
 * host's `env`, so the engine never touches `process`.
 */
export function createDoctorContext(opts: {
  scopeId: string;
  displayName: string;
  dir: string;
  hasSecret(name: string): Promise<boolean>;
  env(name: string): string | undefined;
}): DoctorContext {
  return sealed<DoctorContext>({
    scopeId: opts.scopeId,
    displayName: opts.displayName,
    dir: opts.dir,
    hasSecret: (name) => opts.hasSecret(name),
    env: (name) => opts.env(name),
  });
}

/**
 * The stored form of one adapter's storage key: `<adapter-id>/<key>`. An
 * adapter id holds no `/`, so the first `/` always ends the prefix and one
 * adapter's keys can never fall inside another's. Every `ScopeStorage` a host
 * hands out goes through this, so an adapter addresses only its own prefix.
 */
export function adapterStorageKey(adapterId: string, key: string): string {
  if (typeof adapterId !== 'string' || adapterId.length === 0 || adapterId.includes('/')) {
    throw new TypeError('an adapter id must be a non-empty string without "/"');
  }
  if (typeof key !== 'string' || key.length === 0) throw new TypeError('a storage key must be a non-empty string');
  return `${adapterId}/${key}`;
}
