// The memory capability contract (R0.6, R0.8, D32, D42, M6-01). Frozen: a change of
// a type or a method here, or of a case of the conformance suite in
// `@cardea/conversation/testing`, is a decision every adapter has to follow.
// `test/memory/contract-snapshot.test.ts` holds the committed copy.
// Version note (M6-01): added optional `conversations` feature (`putConversation`,
// `recall`, `removeConversation`) and optional `conversationsRemoved` on `ForgetReport`.
// Adapters without `conversations` keep passing without change.
//
// Version note (S8-02): added `MemoryScopeKind` (`'receptionist' | 'install'`), optional
// `installScope` feature on `MemoryFeatures`, optional `scope` and `sourceReceptionistId` on
// `MemoryPutOptions`, `MemoryGetOptions`, `MemoryEntry`, `ConversationRecordInput`, and `RecallOptions`.
// Adapters without `installScope` keep passing without change.
//
// Rules every memory adapter keeps:
// - Memory belongs to one scope (one receptionist, or one install when `scope: 'install'` is used).
//   An instance reads and writes only the scope it was created with (and its install scope when wired).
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

/** Whether a record belongs to one receptionist or is shared across the install (D58). */
export type MemoryScopeKind = 'receptionist' | 'install';

/** Where a stored value came from. `operator` is what the operator typed; everything else is text from outside. */
export type MemoryProvenance = 'operator' | 'transcript' | 'summary' | 'external';

/** Capabilities declared by a memory adapter. Optional methods are present only when their feature is true. */
export interface MemoryFeatures {
  readonly graph: boolean;
  readonly search: boolean;
  readonly erase: boolean;
  readonly export: boolean;
  readonly conversations?: boolean;
  readonly installScope?: boolean;
}

/** The writer role passed to `graph(writer)`. Provenance is stamped from the role, never from caller input. */
export type MemoryWriter = 'operator' | 'import' | 'system';

/** Maps a graph writer role to its stamped provenance. */
export function writerProvenance(writer: MemoryWriter): MemoryProvenance {
  switch (writer) {
    case 'operator':
      return 'operator';
    case 'import':
      return 'external';
    case 'system':
      return 'summary';
    default:
      throw new TypeError(`unknown memory writer: ${String(writer)}`);
  }
}

export type KnowledgeKeyKind = 'email' | 'phone' | 'domain' | 'name';

export interface KnowledgeKey {
  readonly kind: KnowledgeKeyKind;
  readonly value: string;
}

export type KnowledgePropValue = string | number | boolean | null;

/** One node in a scope's knowledge graph. */
export interface KnowledgeNode {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly body?: string;
  readonly props: Readonly<Record<string, KnowledgePropValue>>;
  readonly visibility: MemoryVisibility;
  readonly provenance: MemoryProvenance;
  readonly contactId?: string;
  readonly created_at: string;
  readonly updated_at: string;
}

/** Input for `upsertNode`. Carries no `provenance` field: provenance is always stamped from the writer role. */
export interface KnowledgeNodeInput {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly body?: string;
  readonly props?: Readonly<Record<string, KnowledgePropValue>>;
  readonly visibility?: MemoryVisibility;
  readonly contactId?: string;
}

/** One directed edge between two nodes in a scope's knowledge graph. */
export interface KnowledgeEdge {
  readonly from: string;
  readonly to: string;
  readonly rel: string;
  readonly valid_from?: string;
  readonly valid_to?: string;
  readonly visibility: MemoryVisibility;
  readonly provenance: MemoryProvenance;
}

/** One match returned by `KnowledgeGraph.search`. */
export interface SearchHit {
  readonly node: KnowledgeNode;
  readonly score: number;
  readonly snippet?: string;
}

/** The knowledge graph handle of one scope, bound to a writer role. */
export interface KnowledgeGraph {
  upsertNode(node: KnowledgeNodeInput): Promise<KnowledgeNode>;
  getNode(id: string): Promise<KnowledgeNode | undefined>;
  removeNode(id: string): Promise<boolean>;
  listNodes(opts?: { kind?: string; limit?: number; after?: string }): Promise<readonly KnowledgeNode[]>;
  setKeys(id: string, keys: readonly KnowledgeKey[]): Promise<void>;
  lookup(kind: KnowledgeKeyKind, value: string): Promise<readonly KnowledgeNode[]>;
  link(edge: KnowledgeEdge): Promise<void>;
  unlink(from: string, to: string, rel: string): Promise<boolean>;
  neighbours(id: string, opts?: { rel?: string; depth?: 1 | 2 | 3; at?: string }): Promise<readonly KnowledgeNode[]>;
  search(query: string, opts?: { kinds?: readonly string[]; limit?: number }): Promise<readonly SearchHit[]>;
}

/** Counts of what `forget(contactId)` removed. */
export interface ForgetReport {
  readonly contactId: string;
  readonly nodesRemoved: number;
  readonly keysRemoved: number;
  readonly edgesRemoved: number;
  readonly recordsRemoved: number;
  readonly conversationsRemoved?: number;
}

/** One kept turn of a conversation handed to `putConversation`. */
export interface ConversationTurnInput {
  readonly role: 'party' | 'assistant';
  readonly text: string;
}

/** One conversation handed to `putConversation`. */
export interface ConversationRecordInput {
  readonly conversationId: string;
  readonly startedAt: string;
  readonly channel: string;
  readonly turns: readonly ConversationTurnInput[];
  /** Receptionist that recorded this conversation, used when `callers.shared_memory` is off. */
  readonly sourceReceptionistId?: string;
}

/** Options for `recall`. */
export interface RecallOptions {
  readonly limit?: number;
  readonly excludeConversation?: string;
  /** When set, restricts recall to conversations written by this receptionist. */
  readonly sourceReceptionistId?: string;
}

/** One passage returned by `recall`: `text` has one line per turn, `Caller: …` or `Assistant: …`. */
export interface RecallPassage {
  readonly conversationId: string;
  readonly day: string;
  readonly text: string;
}

/** One record yielded by `export()`. */
export type ExportRecord =
  | { readonly type: 'node'; readonly node: KnowledgeNode }
  | { readonly type: 'key'; readonly nodeId: string; readonly kind: KnowledgeKeyKind; readonly value: string }
  | { readonly type: 'edge'; readonly edge: KnowledgeEdge };

export interface MemoryPutOptions {
  /** Default `private`. A public record is scope-wide knowledge and cannot name a contact. */
  visibility?: MemoryVisibility;
  /** The person the record is about. Never a channel session. */
  contact?: ContactRef;
  /** Default `external`. */
  provenance?: MemoryProvenance;
  /** Default `receptionist`. `install` stores in the install-wide scope (D58). */
  scope?: MemoryScopeKind;
  /** Receptionist that wrote this record, for per-receptionist filtering when shared memory is off. */
  sourceReceptionistId?: string;
}

export interface MemoryGetOptions {
  contact?: ContactRef;
  /** Default `receptionist`. `install` reads from the install-wide scope (D58). */
  scope?: MemoryScopeKind;
  /** When set, returns the record only if it was written by this receptionist. */
  sourceReceptionistId?: string;
}

/** One stored record as an adapter reports it. */
export interface MemoryEntry {
  readonly value: unknown;
  readonly visibility: MemoryVisibility;
  readonly provenance: MemoryProvenance;
  readonly sourceReceptionistId?: string;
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
  /** Declares which optional features this adapter supports. */
  features(): MemoryFeatures;
  /** Knowledge graph handle stamped with the writer role; present when `features().graph` is true. */
  graph?(writer: MemoryWriter): KnowledgeGraph;
  /** Operator-side write of a private per-contact record; no assurance check on write, read stays assurance-gated. */
  putForContact?(contactId: string, key: string, value: string): Promise<void>;
  /** Erases everything reachable for one contact; present when `features().erase` is true. */
  forget?(contactId: string): Promise<ForgetReport>;
  /** Streams every node, key and edge once; present when `features().export` is true. */
  export?(): AsyncIterable<ExportRecord>;
  /** Indexes a conversation's kept turns for a contact; present when `features().conversations` is true. */
  putConversation?(contact: ContactRef, input: ConversationRecordInput): Promise<void>;
  /** Searches one contact's earlier conversations for passages matching `query`; present when `features().conversations` is true. */
  recall?(contact: ContactRef, query: string, opts?: RecallOptions): Promise<readonly RecallPassage[]>;
  /** Removes one conversation from the index; present when `features().conversations` is true. */
  removeConversation?(conversationId: string): Promise<boolean>;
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
