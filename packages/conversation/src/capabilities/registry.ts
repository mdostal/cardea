// The capability registry: the build rules every adapter descriptor must pass
// (R0.14, B4.1, B4.15, B4.16 part). Adapters never see the registry; only the
// composition root builds it and hands it to the resolver.
import { routesViolation } from '../route-grammar.js';
import type { AdapterDescriptor } from './descriptor.js';

import { RESERVED_OPERATOR_TOKEN_NAME } from './secret-keys.js';

// Defined with the secret key grammar; re-exported here where the registry rule uses it.
export { RESERVED_OPERATOR_TOKEN_NAME };

export interface Registry {
  /** The declared capability ids, in the order given. */
  readonly capabilities: readonly string[];
  /** Every registered adapter of one capability, in registration order. */
  byCapability(capability: string): readonly AdapterDescriptor<string>[];
  /** One registered adapter by id, or `undefined`. */
  get(adapterId: string): AdapterDescriptor<string> | undefined;
}

function adapterName(descriptor: unknown, index: number): string {
  const id = (descriptor as { id?: unknown } | null)?.id;
  return typeof id === 'string' ? id : `adapter #${index}`;
}

/** True when a Zod object schema rejects unknown keys (`.strict()` or `z.strictObject`). */
function isStrictObject(schema: unknown): boolean {
  const def = (schema as { def?: { type?: unknown; catchall?: { def?: { type?: unknown } } } } | null)?.def;
  return def?.type === 'object' && def.catchall?.def?.type === 'never';
}

/** Returns why a descriptor is refused, or `undefined` when it passes every rule. */
function violation(descriptor: AdapterDescriptor<string>, capabilities: readonly string[]): string | undefined {
  const d = descriptor as Partial<AdapterDescriptor<string>> & { descriptorVersion?: unknown };
  if (d.descriptorVersion !== 1) return `unknown descriptorVersion ${String(d.descriptorVersion)}, expected 1`;
  if (typeof d.capability !== 'string' || !capabilities.includes(d.capability)) {
    return `capability ${String(d.capability)} is not declared`;
  }
  if (typeof d.id !== 'string' || !d.id.startsWith(`${d.capability}.`) || d.id.length <= d.capability.length + 1) {
    return `id must start with "${d.capability}." followed by a name`;
  }
  if (d.routes !== undefined) {
    const reason = routesViolation(d.routes);
    if (reason !== undefined) return reason;
  }
  if (d.capability === 'secrets' && d.firstParty !== true) return 'a secrets adapter must be first-party';
  if (d.needsStorage === true && d.firstParty !== true) return 'needsStorage is allowed only on a first-party adapter';
  if (!isStrictObject(d.settingsSchema)) return 'settingsSchema must be a strict Zod object';
  if (!Array.isArray(d.secrets)) return 'secrets must be a list';
  for (const spec of d.secrets) {
    if (typeof spec?.name !== 'string' || spec.name.toUpperCase() === RESERVED_OPERATOR_TOKEN_NAME) {
      return `secret name ${String(spec?.name)} is reserved for the operator token`;
    }
  }
  if (!Array.isArray(d.wizardSteps) || d.wizardSteps.length === 0) {
    return 'no wizard steps: every adapter needs at least one, and settings fields or secrets must be asked for';
  }
  if (typeof d.doctor !== 'function') return 'no doctor check';
  if (typeof d.create !== 'function') return 'no create function';
  return undefined;
}

/**
 * Builds the registry. Throws, naming the adapter, when a descriptor breaks a
 * rule:
 *
 * - `descriptorVersion` is not 1;
 * - its capability is not one of `capabilities`;
 * - its id does not start with `<capability>.`, or repeats an earlier id;
 * - `routes` is given and breaks the route grammar (`routesViolation`): more than eight templates,
 *   a suffix outside `[a-z0-9-]{1,32}`, `rawBody` on anything but an http POST, a ws template that
 *   is not GET, an unknown key or a repeated template;
 * - it is a `secrets.*` adapter that is not first-party;
 * - it sets `needsStorage` but is not first-party;
 * - its `settingsSchema` is not a strict Zod object;
 * - a secret uses the reserved operator-token name `OPERATOR_TOKEN`;
 * - it has no wizard steps (an adapter with settings fields or secrets must ask for them,
 *   and one with neither still needs an informational step);
 * - it has no `doctor` or no `create`.
 *
 * The result is frozen. Several adapters of one capability may be registered
 * side by side; which one is active is decided per receptionist by the resolver.
 */
export function createRegistry(opts: {
  capabilities: readonly string[];
  adapters: readonly AdapterDescriptor<string>[];
}): Registry {
  const capabilities = Object.freeze([...opts.capabilities]);
  const byId = new Map<string, AdapterDescriptor<string>>();
  opts.adapters.forEach((descriptor, index) => {
    const name = adapterName(descriptor, index);
    const reason = violation(descriptor, capabilities);
    if (reason !== undefined) throw new Error(`adapter ${name}: ${reason}`);
    if (byId.has(descriptor.id)) throw new Error(`adapter ${name}: duplicate id`);
    byId.set(descriptor.id, descriptor);
  });
  const adapters = Object.freeze([...byId.values()]);
  return Object.freeze({
    capabilities,
    byCapability: (capability: string) =>
      Object.freeze(adapters.filter((descriptor) => descriptor.capability === capability)),
    get: (adapterId: string) => byId.get(adapterId),
  });
}
