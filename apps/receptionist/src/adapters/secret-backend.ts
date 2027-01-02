// Opens the secret backend of a home (PANT-5009). `secrets.local` unless the home holds a Portunus config
// (`secrets-portunus.json`, written at the terminal by whoever runs the server), in which case `secrets.portunus`.
// Every place that reads or writes adapter secrets opens its backend here, so they all agree.
import type { SecretBackend } from '@cardea/conversation';
import { createLocalSecretBackend, type LocalSecretBackendOptions, SECRETS_LOCAL_ID } from './secrets-local.js';
import {
  createPortunusSecretBackend,
  type PortunusSecretBackendOptions,
  readPortunusConfig,
  SECRETS_PORTUNUS_ID,
} from './secrets-portunus.js';

export interface SecretBackendOptions extends LocalSecretBackendOptions {
  /** Test hooks for the Portunus backend: a fake spawner, a clock, a warning sink. */
  portunus?: Pick<PortunusSecretBackendOptions, 'spawn' | 'timeoutMs' | 'now' | 'warn' | 'childBase'>;
}

/** Which backend a home uses: `secrets.portunus` when it holds a valid Portunus config, else `secrets.local`. */
export function secretBackendId(opts: Pick<SecretBackendOptions, 'home' | 'access' | 'noFollowFlag'>): string {
  return readPortunusConfig(opts.home, opts) === undefined ? SECRETS_LOCAL_ID : SECRETS_PORTUNUS_ID;
}

/** The secret backend of a home. A Portunus config that is present but invalid throws, naming the fix. */
export function openSecretBackend(opts: SecretBackendOptions): SecretBackend {
  const { portunus, ...local } = opts;
  const config = readPortunusConfig(opts.home, opts);
  if (config === undefined) return createLocalSecretBackend(local);
  return createPortunusSecretBackend({ ...local, ...portunus, config });
}
