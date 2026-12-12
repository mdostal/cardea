// The secrets contract seen by one adapter in one receptionist, and its
// enforcement (R0.14, B4.2, B4.3, B4.16): an adapter reaches only the names it
// declared, never the operator token, and the install default only where its
// declaration allows it.
import { Secret } from '../secret.js';
import type { SecretDeclaration } from './descriptor.js';
import {
  ADAPTER_ID_GRAMMAR,
  assertSecretValue,
  INSTALL_SCOPE,
  isAdapterId,
  isSecretScope,
  RESERVED_OPERATOR_TOKEN_NAME,
  type SecretKey,
  secretKey,
} from './secret-keys.js';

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

/**
 * Where secret values live. The application supplies it (`secrets.local`);
 * the engine never touches the host. Values cross this port as plain strings
 * and are wrapped in `Secret` straight away.
 */
export interface SecretBackend {
  read(key: SecretKey): Promise<string | undefined>;
  write(key: SecretKey, value: string): Promise<void>;
  remove(key: SecretKey): Promise<void>;
}

/** Options of `createScopedSecrets`. */
export interface ScopedSecretsOptions {
  /** A receptionist slug, or `_install` for the install-level defaults. */
  scopeId: string;
  adapterId: string;
  /** The adapter's own declarations (its descriptor's `secrets`). */
  specs: readonly SecretDeclaration[];
  backend: SecretBackend;
  /** Called with the secret name each time an install default stands in for a receptionist's own key. */
  onInstallDefaultUse?(name: string): void;
}

/**
 * Builds the secrets handle of one adapter in one scope: a frozen,
 * prototype-less object of closures. Every call on a name the adapter did not
 * declare, and every call on the operator-token name, is refused with a
 * rejected promise before the backend is touched. `get` reads the scope's own
 * key first and then, unless the declaration says `receptionistOnly`, the
 * install default, reporting that use through `onInstallDefaultUse`.
 */
export function createScopedSecrets(opts: ScopedSecretsOptions): ScopedSecrets {
  const { scopeId, adapterId, backend, onInstallDefaultUse } = opts;
  if (!isSecretScope(scopeId)) {
    throw new Error('scoped secrets: scopeId must be a receptionist slug or "_install"');
  }
  if (!isAdapterId(adapterId)) throw new Error(`scoped secrets: adapterId must match ${ADAPTER_ID_GRAMMAR}`);
  const declared = new Map<string, SecretDeclaration>();
  for (const spec of opts.specs) {
    if (spec.name === RESERVED_OPERATOR_TOKEN_NAME) {
      throw new Error(
        `adapter ${adapterId}: secret name ${RESERVED_OPERATOR_TOKEN_NAME} is reserved for the operator token`,
      );
    }
    // Checks the name against the grammar; throws naming the rule.
    secretKey(scopeId, adapterId, spec.name);
    declared.set(spec.name, Object.freeze({ ...spec }));
  }

  /** The declaration of `name`, or a refusal that names the adapter and the rule (never a value). */
  const declarationOf = (name: string): SecretDeclaration => {
    if (name === RESERVED_OPERATOR_TOKEN_NAME) {
      throw new Error(`adapter ${adapterId}: ${RESERVED_OPERATOR_TOKEN_NAME} is reserved for the operator token`);
    }
    const spec = typeof name === 'string' ? declared.get(name) : undefined;
    if (spec === undefined) {
      throw new Error(`adapter ${adapterId}: secret ${JSON.stringify(String(name).slice(0, 64))} is not declared`);
    }
    return spec;
  };

  const get = async (name: string): Promise<Secret | undefined> => {
    const spec = declarationOf(name);
    const own = await backend.read(secretKey(scopeId, adapterId, spec.name));
    if (own !== undefined) return Secret.of(own);
    if (scopeId === INSTALL_SCOPE || spec.receptionistOnly === true) return undefined;
    const fallback = await backend.read(secretKey(INSTALL_SCOPE, adapterId, spec.name));
    if (fallback === undefined) return undefined;
    onInstallDefaultUse?.(spec.name);
    return Secret.of(fallback);
  };

  const set = async (name: string, value: Secret): Promise<void> => {
    const spec = declarationOf(name);
    if (!(value instanceof Secret))
      throw new Error(`adapter ${adapterId}: secret ${spec.name} must be set as a Secret`);
    const plain = value.reveal();
    assertSecretValue(plain);
    await backend.write(secretKey(scopeId, adapterId, spec.name), plain);
  };

  const remove = async (name: string): Promise<void> => {
    const spec = declarationOf(name);
    await backend.remove(secretKey(scopeId, adapterId, spec.name));
  };

  return Object.freeze(
    Object.assign(Object.create(null) as ScopedSecrets, {
      get: (name: string) => Promise.resolve().then(() => get(name)),
      set: (name: string, value: Secret) => Promise.resolve().then(() => set(name, value)),
      delete: (name: string) => Promise.resolve().then(() => remove(name)),
    }),
  );
}
