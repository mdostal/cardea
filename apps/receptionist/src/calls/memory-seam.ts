// MEMORY SEAM (s1-call-outcomes), now a thin layer over the engine's memory
// contract (f5-memory-contract-builtin). The types, `MemoryRefusedError` and
// `mayHoldPrivate` are the engine's own, so a refusal thrown by `memory.builtin`
// is the same class the post-call code checks for. What stays here:
// - `MemoryCapability`, the part of the contract post-call code uses (`put`
//   and `get`; it never reads the public entries);
// - an in-memory implementation for the console, tests and the development
//   launcher, which keeps the contract's rules: default visibility private
//   and default provenance `external` (B5.26); a private record about a
//   contact needs `carrier_attested` or better, on `put` and on `get` (B5.25,
//   D42), and a refused `put` throws and stores nothing; memory is keyed on
//   the contact, never on a channel session (B5.23); an entry reads as public
//   only when its stored visibility is exactly `public`, and anything else, a
//   tampered or damaged value included, reads as private (catalogue case 10,
//   s1-safety-minimum).
import {
  type MemoryCapability as EngineMemoryCapability,
  type MemoryProvenance,
  type MemoryPutOptions,
  MemoryRefusedError,
  type MemoryVisibility,
  mayHoldPrivate,
} from '@cardea/conversation';

export type { MemoryProvenance, MemoryPutOptions, MemoryVisibility };
export { MemoryRefusedError, mayHoldPrivate };

/** The memory contract as the post-call code uses it. Only post-call code holds a handle with `put`. */
export type MemoryCapability = Pick<EngineMemoryCapability, 'put' | 'get'>;

/** The part of it that keeps and searches earlier conversations, each method when the adapter has it. */
export type ConversationMemory = Pick<EngineMemoryCapability, 'putConversation' | 'recall' | 'removeConversation'>;

/** The chosen memory cannot search earlier conversations; nothing was stored and nothing is wrong. */
export class NoConversationsError extends Error {
  override readonly name = 'NoConversationsError';
}

/** One stored entry, as the in-memory implementation keeps it. */
export interface StoredMemoryEntry {
  key: string;
  contactId?: string;
  value: unknown;
  visibility: MemoryVisibility;
  provenance: MemoryProvenance;
}

/** An in-memory `MemoryCapability` for the console, tests and the development launcher. */
export interface InMemoryMemory extends MemoryCapability {
  /** A copy of everything stored, for tests. */
  entries(): StoredMemoryEntry[];
}

/**
 * `stored` loads entries exactly as a store held them, unchecked, the way a
 * persisted store is read back: `get` must hold whatever they say.
 */
export function createInMemoryMemory(stored: readonly StoredMemoryEntry[] = []): InMemoryMemory {
  const store = new Map<string, StoredMemoryEntry>();
  const slot = (key: string, contactId: string | undefined) => JSON.stringify([contactId ?? null, key]);
  for (const entry of stored) store.set(slot(entry.key, entry.contactId), structuredClone(entry));
  return {
    async put(key, value, opts = {}) {
      const visibility = opts.visibility ?? 'private';
      const provenance = opts.provenance ?? 'external';
      if (visibility === 'private' && opts.contact && !mayHoldPrivate(opts.contact)) {
        throw new MemoryRefusedError('assurance');
      }
      const contactId = opts.contact?.contactId;
      store.set(slot(key, contactId), {
        key,
        ...(contactId !== undefined ? { contactId } : {}),
        value: structuredClone(value),
        visibility,
        provenance,
      });
    },
    async get(key, opts = {}) {
      const entry = store.get(slot(key, opts.contact?.contactId));
      if (!entry) return undefined;
      // Only an exact `public` is public; a tampered visibility reads as private.
      if (entry.visibility !== 'public' && entry.contactId !== undefined && !mayHoldPrivate(opts.contact)) {
        return undefined;
      }
      return structuredClone(entry.value);
    },
    entries: () => [...store.values()].map((entry) => structuredClone(entry)),
  };
}
