// Registry skeleton: it checks `descriptorVersion` and groups adapters by
// capability. The full rules and the resolver come in f4-registry-resolver.
import type { AdapterDescriptor } from './descriptor.js';

export interface Registry {
  /** The declared capability ids, in the order given. */
  readonly capabilities: readonly string[];
  /** Every registered adapter of one capability, in registration order. */
  byCapability(capability: string): readonly AdapterDescriptor<string>[];
}

function adapterName(descriptor: unknown, index: number): string {
  const id = (descriptor as { id?: unknown } | null)?.id;
  return typeof id === 'string' ? id : `adapter #${index}`;
}

/** Builds the registry; throws naming the adapter when a descriptor is not version 1. */
export function createRegistry(opts: {
  capabilities: readonly string[];
  adapters: readonly AdapterDescriptor<string>[];
}): Registry {
  const capabilities = Object.freeze([...opts.capabilities]);
  const adapters = opts.adapters.map((descriptor, index) => {
    const version = (descriptor as { descriptorVersion?: unknown } | null)?.descriptorVersion;
    if (version !== 1) {
      throw new Error(
        `adapter ${adapterName(descriptor, index)}: unknown descriptorVersion ${String(version)}, expected 1`,
      );
    }
    return descriptor;
  });
  return Object.freeze({
    capabilities,
    byCapability: (capability: string) =>
      Object.freeze(adapters.filter((descriptor) => descriptor.capability === capability)),
  });
}
