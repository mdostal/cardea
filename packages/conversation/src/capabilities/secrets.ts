// The secrets contract seen by one adapter in one receptionist. The key
// grammar and the enforcement of declared names come in f4-secrets-local.
import type { Secret } from '../secret.js';

export type { Secret };

/**
 * One adapter's secrets in one receptionist. Only the names the adapter
 * declared in its descriptor are reachable; there is no list or enumeration
 * method, and values travel as `Secret`, which never serialises its value.
 */
export interface ScopedSecrets {
  get(name: string): Promise<Secret | undefined>;
  set(name: string, value: Secret): Promise<void>;
  delete(name: string): Promise<void>;
}
