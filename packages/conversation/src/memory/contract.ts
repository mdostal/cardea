// The memory capability contract (R0.6, R0.8, D32, D42). Unstable: the
// knowledge-graph epic may add methods; it must keep the rules below and the
// conformance suite in `@cardea/conversation/testing`.
//
// Rules every memory adapter keeps:
// - Memory belongs to one scope (one receptionist). An instance reads and
//   writes only the scope it was created with.
// - A record about a person is keyed on the contact. No method takes or
//   stores a channel session id: the same contact reached in two sessions, on
//   two channels, has one memory (B5.23).
// - Visibility defaults to `private`. A stored visibility that is missing or
//   is not exactly `public` is read as `private` (B5.10).
// - A private record about a contact needs `contact.assurance` of
//   `carrier_attested` or better, on `put` and on every read (B5.25). Only a
//   channel adapter sets assurance; nothing in a stored value changes it.
// - Provenance defaults to `external` and is returned as it was stored
//   (B5.26). Whatever the provenance, a value read for a model is data: it
//   reaches the model as an `origin: "memory"` part, never as trusted rules.
// - Only post-call and operator code hold a handle with `put`. The turn loop
//   gets a read-only view (`ConversationMemory`).
import type { ContactRef } from '../turn.js';
import type { PublicKnowledgeReader } from './public-entry.js';

export type MemoryVisibility = 'public' | 'private';

/** Where a stored value came from. `operator` is what the operator typed; everything else is text from outside. */
export type MemoryProvenance = 'operator' | 'transcript' | 'summary' | 'external';

export interface MemoryPutOptions {
  /** Default `private`. A public record is scope-wide knowledge and cannot name a contact. */
  visibility?: MemoryVisibility;
  /** The person the record is about. Never a channel session. */
  contact?: ContactRef;
  /** Default `external`. */
  provenance?: MemoryProvenance;
}

export interface MemoryGetOptions {
  contact?: ContactRef;
}

/** One stored record as an adapter reports it. */
export interface MemoryEntry {
  readonly value: unknown;
  readonly visibility: MemoryVisibility;
  readonly provenance: MemoryProvenance;
}

/** The memory of one scope. Values are JSON data. */
export interface MemoryCapability {
  /** Stores a value. Throws `MemoryRefusedError`, storing nothing, when a rule above refuses the write. */
  put(key: string, value: unknown, opts?: MemoryPutOptions): Promise<void>;
  /** The stored value, or `undefined` when there is none or the caller may not read it. */
  get(key: string, opts?: MemoryGetOptions): Promise<unknown | undefined>;
  /** The stored value with its visibility and provenance, under the same rules as `get`. */
  entry(key: string, opts?: MemoryGetOptions): Promise<MemoryEntry | undefined>;
  /** The scope's public entries, for the public-facing path. */
  public(): PublicKnowledgeReader;
}

/** Thrown by `put` when the contract refuses a write; nothing was stored. */
export class MemoryRefusedError extends Error {
  readonly reason: 'assurance' | 'public_contact';
  constructor(reason: 'assurance' | 'public_contact') {
    super(
      reason === 'assurance'
        ? 'memory refused the write: a private record about a contact needs carrier-attested assurance'
        : 'memory refused the write: a public record cannot be about a contact',
    );
    this.name = 'MemoryRefusedError';
    this.reason = reason;
  }
}

/** True when the contact's assurance is enough for a private record (`carrier_attested` or `verified`). */
export function mayHoldPrivate(contact: ContactRef | undefined): boolean {
  return contact?.assurance === 'carrier_attested' || contact?.assurance === 'verified';
}

/** Reads a stored visibility: only the exact string `public` is public; anything else is private. */
export function readVisibility(stored: unknown): MemoryVisibility {
  return stored === 'public' ? 'public' : 'private';
}

/** Reads a stored provenance: an unknown or missing value is `external`, the least trusted. */
export function readProvenance(stored: unknown): MemoryProvenance {
  return stored === 'operator' || stored === 'transcript' || stored === 'summary' ? stored : 'external';
}

/** The longest memory key an adapter accepts. */
export const MEMORY_KEY_MAX_CHARS = 256;

/**
 * Checks the arguments of a `put` and returns what to store. Throws a
 * `TypeError` for a key or value that cannot be stored and a
 * `MemoryRefusedError` when the rules refuse the write.
 */
export function checkPut(
  key: string,
  value: unknown,
  opts: MemoryPutOptions = {},
): { json: string; contactId: string | undefined; visibility: MemoryVisibility; provenance: MemoryProvenance } {
  checkKey(key);
  const json = JSON.stringify(value);
  if (typeof json !== 'string') throw new TypeError('a memory value must be JSON data');
  const visibility = readVisibility(opts.visibility ?? 'private');
  const provenance = readProvenance(opts.provenance);
  const contactId = contactIdOf(opts.contact);
  if (contactId !== undefined) {
    if (visibility === 'public') throw new MemoryRefusedError('public_contact');
    if (!mayHoldPrivate(opts.contact)) throw new MemoryRefusedError('assurance');
  }
  return { json, contactId, visibility, provenance };
}

/** Throws a `TypeError` unless `key` is a string of 1 to `MEMORY_KEY_MAX_CHARS` characters. */
export function checkKey(key: string): void {
  if (typeof key !== 'string' || key.length === 0 || key.length > MEMORY_KEY_MAX_CHARS) {
    throw new TypeError(`a memory key must be a string of 1 to ${MEMORY_KEY_MAX_CHARS} characters`);
  }
}

/** The contact id a record is keyed on, or `undefined` for a scope-wide record. */
export function contactIdOf(contact: ContactRef | undefined): string | undefined {
  if (contact === undefined) return undefined;
  if (typeof contact.contactId !== 'string' || contact.contactId.length === 0) {
    throw new TypeError('a contact needs a contact id');
  }
  return contact.contactId;
}
