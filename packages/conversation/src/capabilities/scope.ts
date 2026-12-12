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
