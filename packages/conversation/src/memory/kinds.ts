// Kind registry and node validation for the knowledge graph (M5.7, D10).
// The engine holds only the generic `note` kind; applications register their
// own kinds at startup without changing the storage schema.
import { z } from 'zod';
import { type KnowledgeNodeInput, type KnowledgePropValue, type MemoryVisibility, readVisibility } from './contract.js';

export const KNOWLEDGE_ID_PATTERN = /^[a-z0-9-]{1,64}$/;
export const KNOWLEDGE_TITLE_MAX_CHARS = 200;
export const KNOWLEDGE_BODY_MAX_CHARS = 4000;
export const KNOWLEDGE_PROPS_MAX_KEYS = 32;
export const KNOWLEDGE_SEARCH_MAX_LIMIT = 20;
export const KNOWLEDGE_NEIGHBOURS_MAX_DEPTH = 3;

export const KnowledgePropValueSchema: z.ZodType<KnowledgePropValue> = z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);

export const GenericPropsSchema: z.ZodType<Record<string, KnowledgePropValue>> = z.record(
  z.string(),
  KnowledgePropValueSchema,
);

/** Thrown when a knowledge node fails validation; always names the offending field. */
export class KnowledgeValidationError extends Error {
  readonly field: string;
  constructor(field: string, detail: string) {
    super(`invalid knowledge node (${field}): ${detail}`);
    this.name = 'KnowledgeValidationError';
    this.field = field;
  }
}

const kinds = new Map<string, z.ZodType<Record<string, KnowledgePropValue>>>([['note', GenericPropsSchema]]);

/** Registers a node kind and the Zod schema for its `props` object. */
export function registerKind(kind: string, propsSchema: z.ZodType<Record<string, KnowledgePropValue>>): void {
  if (typeof kind !== 'string' || !KNOWLEDGE_ID_PATTERN.test(kind)) {
    throw new KnowledgeValidationError('kind', 'kind must match [a-z0-9-]{1,64}');
  }
  kinds.set(kind, propsSchema);
}

/** True when `kind` is registered. */
export function hasKind(kind: string): boolean {
  return kinds.has(kind);
}

/** Returns the list of currently registered kind names. */
export function registeredKinds(): readonly string[] {
  return Object.freeze([...kinds.keys()].sort());
}

export interface ValidatedNodeInput {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly body?: string;
  readonly props: Readonly<Record<string, KnowledgePropValue>>;
  readonly visibility: MemoryVisibility;
  readonly contactId?: string;
}

/**
 * Validates a `KnowledgeNodeInput` against the contract limits and the kind registry.
 * Any `provenance` property on the input is ignored; provenance is stamped by the writer role.
 */
export function validateNode(input: KnowledgeNodeInput): ValidatedNodeInput {
  if (typeof input !== 'object' || input === null) {
    throw new KnowledgeValidationError('node', 'expected an object');
  }
  if (typeof input.id !== 'string' || !KNOWLEDGE_ID_PATTERN.test(input.id)) {
    throw new KnowledgeValidationError('id', 'must be 1 to 64 lowercase letters, digits or hyphens');
  }
  if (typeof input.kind !== 'string' || !kinds.has(input.kind)) {
    throw new KnowledgeValidationError('kind', `unregistered kind "${String(input.kind)}"`);
  }
  if (typeof input.title !== 'string' || input.title.length === 0 || input.title.length > KNOWLEDGE_TITLE_MAX_CHARS) {
    throw new KnowledgeValidationError('title', `must be a string of 1 to ${KNOWLEDGE_TITLE_MAX_CHARS} characters`);
  }
  if (input.body !== undefined) {
    if (typeof input.body !== 'string' || input.body.length > KNOWLEDGE_BODY_MAX_CHARS) {
      throw new KnowledgeValidationError('body', `must be a string of at most ${KNOWLEDGE_BODY_MAX_CHARS} characters`);
    }
  }
  const rawProps = input.props ?? {};
  if (typeof rawProps !== 'object' || rawProps === null || Array.isArray(rawProps)) {
    throw new KnowledgeValidationError('props', 'must be a plain object');
  }
  const propKeys = Object.keys(rawProps);
  if (propKeys.length > KNOWLEDGE_PROPS_MAX_KEYS) {
    throw new KnowledgeValidationError('props', `at most ${KNOWLEDGE_PROPS_MAX_KEYS} properties allowed`);
  }
  const propsSchema = kinds.get(input.kind);
  if (propsSchema === undefined) {
    throw new KnowledgeValidationError('kind', `unregistered kind "${String(input.kind)}"`);
  }
  const parsedProps = propsSchema.safeParse(rawProps);
  if (!parsedProps.success) {
    throw new KnowledgeValidationError('props', parsedProps.error.issues[0]?.message ?? 'invalid properties');
  }
  if (input.contactId !== undefined && (typeof input.contactId !== 'string' || input.contactId.length === 0)) {
    throw new KnowledgeValidationError('contactId', 'must be a non-empty string when provided');
  }
  const visibility = readVisibility(input.visibility ?? 'private');
  return Object.freeze({
    id: input.id,
    kind: input.kind,
    title: input.title,
    ...(input.body !== undefined ? { body: input.body } : {}),
    props: Object.freeze({ ...parsedProps.data }),
    visibility,
    ...(input.contactId !== undefined ? { contactId: input.contactId } : {}),
  });
}
