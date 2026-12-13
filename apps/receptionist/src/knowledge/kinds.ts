// Application knowledge graph node kinds, relation names and operator-relation values (M5-G).
// Registered once with the engine's kind registry so `memory.builtin` validates every node against
// these schemas without the engine knowing anything about receptionists (D22).
import { GenericPropsSchema, registerKind } from '@cardea/conversation/public';
import { z } from 'zod';

const optionalString = z.string().optional();
const optionalNullableString = z.string().nullable().optional();

/** Props schemas for every application node kind. */
export const KIND_PROPS_SCHEMAS = Object.freeze({
  person: z
    .object({
      role: optionalNullableString,
      notes: optionalNullableString,
      source: optionalNullableString,
      imported_at: optionalNullableString,
    })
    .catchall(z.union([z.string(), z.number().finite(), z.boolean(), z.null()])),

  organization: z
    .object({
      domain: optionalNullableString,
      notes: optionalNullableString,
      source: optionalNullableString,
    })
    .catchall(z.union([z.string(), z.number().finite(), z.boolean(), z.null()])),

  offer: z
    .object({
      tag: optionalString,
      summary: optionalNullableString,
    })
    .catchall(z.union([z.string(), z.number().finite(), z.boolean(), z.null()])),

  faq: z
    .object({
      tag: optionalString,
    })
    .catchall(z.union([z.string(), z.number().finite(), z.boolean(), z.null()])),

  info: z
    .object({
      tag: optionalString,
    })
    .catchall(z.union([z.string(), z.number().finite(), z.boolean(), z.null()])),

  policy: z
    .object({
      tag: optionalString,
    })
    .catchall(z.union([z.string(), z.number().finite(), z.boolean(), z.null()])),

  interaction: z
    .object({
      callId: optionalString,
      endedAt: optionalString,
      outcome: optionalString,
      key: optionalString,
    })
    .catchall(z.union([z.string(), z.number().finite(), z.boolean(), z.null()])),
});

export type ApplicationNodeKind = keyof typeof KIND_PROPS_SCHEMAS;

export const APPLICATION_NODE_KINDS: readonly ApplicationNodeKind[] = Object.freeze(
  Object.keys(KIND_PROPS_SCHEMAS) as ApplicationNodeKind[],
);

/** The closed list of edge relation names. `imported` is a value of `relates_to_operator`, never a relation name. */
export const KNOWLEDGE_RELATIONS = Object.freeze([
  'works_at',
  'relates_to_operator',
  'referred_by',
  'about',
  'offers',
  'same_as',
] as const);

export type KnowledgeRelation = (typeof KNOWLEDGE_RELATIONS)[number];

/** The closed list of values a `relates_to_operator` edge may carry. */
export const OPERATOR_RELATION_VALUES = Object.freeze([
  'client',
  'past_client',
  'partner',
  'colleague',
  'vendor',
  'friend',
  'imported',
  'unknown',
] as const);

export type OperatorRelationValue = (typeof OPERATOR_RELATION_VALUES)[number];

export function isKnowledgeRelation(value: string): value is KnowledgeRelation {
  return (KNOWLEDGE_RELATIONS as readonly string[]).includes(value);
}

export function isOperatorRelationValue(value: string): value is OperatorRelationValue {
  return (OPERATOR_RELATION_VALUES as readonly string[]).includes(value);
}

let registered = false;

/** Registers every application node kind with the engine's kind registry. Idempotent. */
export function registerApplicationKinds(): void {
  if (registered) return;
  for (const [kind, schema] of Object.entries(KIND_PROPS_SCHEMAS)) {
    registerKind(kind, schema ?? GenericPropsSchema);
  }
  registered = true;
}

registerApplicationKinds();
