// MEMORY SEAM (s1-call-outcomes). Retired by `f5-memory-contract-builtin`:
// when that story is on `dev`, delete this file and import `MemoryCapability`
// and the built-in adapter from the engine entry instead; nothing else in
// `src/calls/` changes.
//
// A structural copy of the foundation outline's `MemoryCapability` (Part 2,
// Phase F5) without `public()`, which the post-call code does not use, and an
// in-memory implementation that keeps the outline's rules:
// - default visibility is private and default provenance `external` (B5.26);
// - a private record about a contact needs `carrier_attested` or better, on
//   `put` and on `get` (B5.25, D42); a refused `put` throws and stores nothing;
// - memory is keyed on the contact, never on a channel session (B5.23);
// - an entry reads as public only when its stored visibility is exactly
//   `public`; anything else, a tampered or damaged value included, reads as
//   private (catalogue case 10, s1-safety-minimum).
import type { ContactRef } from '@cardea/conversation';

export type MemoryVisibility = 'public' | 'private';
export type MemoryProvenance = 'operator' | 'transcript' | 'summary' | 'external';

export interface MemoryPutOptions {
  visibility?: MemoryVisibility;
  contact?: ContactRef;
  provenance?: MemoryProvenance;
}

/** The memory contract as the post-call code uses it. Only post-call code holds a handle with `put`. */
export interface MemoryCapability {
  put(key: string, value: unknown, opts?: MemoryPutOptions): Promise<void>;
  get(key: string, opts?: { contact?: ContactRef }): Promise<unknown | undefined>;
}

/** Thrown by `put` when the contract refuses a write; nothing was stored. */
export class MemoryRefusedError extends Error {
  readonly reason: 'assurance';
  constructor(reason: 'assurance') {
    super('memory refused the write: a private record about a contact needs carrier-attested assurance');
    this.name = 'MemoryRefusedError';
    this.reason = reason;
  }
}

/** True when the contact's assurance is enough for a private record (`carrier_attested` or `verified`). */
export function mayHoldPrivate(contact: ContactRef | undefined): boolean {
  return contact?.assurance === 'carrier_attested' || contact?.assurance === 'verified';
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
