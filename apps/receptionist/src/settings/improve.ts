// The improvement loop's settings (PANT-3316, D106): the `improve` block of a receptionist's settings document.
//
// - `improve.auto.<kind>`: `ask` (the default) or `auto` for each of the five kinds of change that may apply by
//   themselves. Protected (D41): switching a kind to `auto` is the person's standing agreement, given at the
//   terminal, that the loop may change that setting on its own while the area it raises is below the bar.
// - `improve.bar`: the score every area and the overall score should reach; `improve.budget_cents`: the most one
//   run may spend on simulations. Both protected too (PR #460 review): moving them widens what a person agreed to.
// - `improve.question_order`, `improve.knowledge_drafts` and `improve.style_notes`: what the loop itself writes
//   (or a person agrees to), read as each turn is built. Operator-side text below the fixed rules; a knowledge
//   draft is read only on a path that reads the private level (D58).
import { z } from 'zod';

/** The kinds of change that may be set to apply by themselves, and the setting each one is. */
export const AUTO_KIND_KEYS = Object.freeze({
  examples: 'persona.examples',
  offer_wording: 'persona.offers',
  question_order: 'improve.question_order',
  knowledge_drafts: 'improve.knowledge_drafts',
  style_notes: 'improve.style_notes',
} as const);
export type AutoKind = keyof typeof AUTO_KIND_KEYS;
export const AUTO_KINDS = Object.keys(AUTO_KIND_KEYS) as readonly AutoKind[];

/** What a kept change does next: a person agrees first, or it applies by itself below the bar. */
export const IMPROVE_MODES = ['ask', 'auto'] as const;
export type ImproveMode = (typeof IMPROVE_MODES)[number];

/** The score every area and the overall score should reach; at or above it every change asks. */
export const IMPROVE_BAR = 70;
/** The money limit of one run when none is set, in cents. */
export const IMPROVE_BUDGET_CENTS = 50;
export const IMPROVE_BUDGET_MAX_CENTS = 10_000;

export const IMPROVE_CAPS = Object.freeze({
  questions: 12,
  questionId: 40,
  drafts: 10,
  draft: 300,
  notes: 8,
  note: 160,
});

const SINGLE_LINE = /^[^\p{Cc}]+$/u;
const QUESTION_ID = /^[a-z0-9][a-z0-9_-]*$/;

const line = (key: string, max: number) =>
  z
    .string()
    .min(1, `${key} must be 1 to ${max} characters on one line`)
    .max(max, `${key} must be 1 to ${max} characters on one line`)
    .regex(SINGLE_LINE, `${key} must be 1 to ${max} characters on one line`);

export const improveBlock = z.strictObject({
  auto: z
    .strictObject(
      Object.fromEntries(
        AUTO_KINDS.map((kind) => [
          kind,
          z.enum(IMPROVE_MODES, { error: () => `improve.auto.${kind} must be ask or auto` }).optional(),
        ]),
      ) as Record<AutoKind, z.ZodOptional<z.ZodEnum<{ ask: 'ask'; auto: 'auto' }>>>,
    )
    .optional(),
  bar: z
    .number()
    .int('improve.bar must be a whole number from 1 to 100')
    .min(1, 'improve.bar must be a whole number from 1 to 100')
    .max(100, 'improve.bar must be a whole number from 1 to 100')
    .optional(),
  budget_cents: z
    .number()
    .int(`improve.budget_cents must be a whole number from 0 to ${IMPROVE_BUDGET_MAX_CENTS}`)
    .min(0, `improve.budget_cents must be a whole number from 0 to ${IMPROVE_BUDGET_MAX_CENTS}`)
    .max(IMPROVE_BUDGET_MAX_CENTS, `improve.budget_cents must be a whole number from 0 to ${IMPROVE_BUDGET_MAX_CENTS}`)
    .optional(),
  /** Screening question ids, in the order they are asked; ids not listed keep their place after these. */
  question_order: z
    .array(
      z.string().max(IMPROVE_CAPS.questionId).regex(QUESTION_ID, 'improve.question_order holds screening question ids'),
    )
    .max(IMPROVE_CAPS.questions, `improve.question_order holds at most ${IMPROVE_CAPS.questions} ids`)
    .optional(),
  /** Short facts for the receptionist, at the private level only. */
  knowledge_drafts: z
    .array(line('improve.knowledge_drafts', IMPROVE_CAPS.draft))
    .max(IMPROVE_CAPS.drafts, `improve.knowledge_drafts holds at most ${IMPROVE_CAPS.drafts} drafts`)
    .optional(),
  /** How it words its replies: style only, never a rule. */
  style_notes: z
    .array(line('improve.style_notes', IMPROVE_CAPS.note))
    .max(IMPROVE_CAPS.notes, `improve.style_notes holds at most ${IMPROVE_CAPS.notes} notes`)
    .optional(),
});

export type ImproveBlock = z.infer<typeof improveBlock>;

/** The `improve` block of a document with every default filled in. */
export interface ImproveSettingsOf {
  auto: Readonly<Record<AutoKind, ImproveMode>>;
  bar: number;
  budget_cents: number;
  question_order: readonly string[];
  knowledge_drafts: readonly string[];
  style_notes: readonly string[];
}

/** The improve settings of a document; a block that does not parse reads as the defaults. */
export function improveOf(document: object): ImproveSettingsOf {
  const parsed = improveBlock.safeParse((document as { improve?: unknown }).improve ?? {});
  const stored = parsed.success ? parsed.data : {};
  return {
    auto: Object.fromEntries(AUTO_KINDS.map((kind) => [kind, stored.auto?.[kind] ?? 'ask'])) as Record<
      AutoKind,
      ImproveMode
    >,
    bar: stored.bar ?? IMPROVE_BAR,
    budget_cents: stored.budget_cents ?? IMPROVE_BUDGET_CENTS,
    question_order: stored.question_order ?? [],
    knowledge_drafts: stored.knowledge_drafts ?? [],
    style_notes: stored.style_notes ?? [],
  };
}

/** `questions` with the ids of `order` first, in that order; the rest keep their place after them. */
export function inQuestionOrder<Q extends { id: string }>(questions: readonly Q[], order: readonly string[]): Q[] {
  if (order.length === 0) return [...questions];
  const rank = (q: Q) => {
    const at = order.indexOf(q.id);
    return at === -1 ? order.length : at;
  };
  return questions
    .map((q, i) => ({ q, i }))
    .sort((a, b) => rank(a.q) - rank(b.q) || a.i - b.i)
    .map(({ q }) => q);
}

/**
 * The settings the loop reads and may change, by key: the five kinds that may apply by themselves, and the persona
 * text a meeting screener names, which is protected and only ever waits in a pending approval.
 */
export const IMPROVE_SETTING_KEYS = [
  ...Object.values(AUTO_KIND_KEYS),
  'persona.department',
  'persona.purpose',
] as const;
export type ImproveSettingKey = (typeof IMPROVE_SETTING_KEYS)[number];

export const isImproveSettingKey = (key: string): key is ImproveSettingKey =>
  (IMPROVE_SETTING_KEYS as readonly string[]).includes(key);

/**
 * Keys whose value is text a caller may hear, besides `persona.*` (PR #460 review, finding 6): style notes shape every
 * reply, and a knowledge draft is said to callers of a receptionist that reads the private level.
 */
const HEARD_IMPROVE_KEYS: ReadonlySet<string> = new Set(['improve.style_notes', 'improve.knowledge_drafts']);

/**
 * True when agreeing to a change of `key` needs a person at the terminal (D41): any text callers hear, the
 * `persona.*` text (PANT-3003), the style notes and the knowledge drafts. Only the question order, which reorders the
 * operator's own questions and adds no words, applies when anyone agrees; an API or MCP accept of the rest only
 * creates a pending approval.
 */
export const acceptNeedsAPerson = (key: string): boolean =>
  key.startsWith('persona.') || HEARD_IMPROVE_KEYS.has(key) || !isImproveSettingKey(key);

const blockAndField = (key: ImproveSettingKey): [string, string] => {
  const at = key.indexOf('.');
  return [key.slice(0, at), key.slice(at + 1)];
};

/** The values of the loop's settings in `document`, by key; a key that is not set is missing. */
export function improveSettingsIn(document: object): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const key of IMPROVE_SETTING_KEYS) {
    const [block, field] = blockAndField(key);
    const value = (document as Record<string, Record<string, unknown> | undefined>)[block]?.[field];
    if (value !== undefined) values[key] = structuredClone(value);
  }
  return values;
}

/** `document` with `changes` written; an undefined value takes the key out. Throws on a key the loop may not change. */
export function withImproveSettings<D extends object>(document: D, changes: Readonly<Record<string, unknown>>): D {
  const next = structuredClone(document) as Record<string, Record<string, unknown> | undefined>;
  for (const [key, value] of Object.entries(changes)) {
    if (!isImproveSettingKey(key)) throw new Error(`${key} is not a setting the improvement loop changes`);
    const [block, field] = blockAndField(key);
    const inner = { ...(next[block] ?? {}) };
    if (value === undefined) delete inner[field];
    else inner[field] = structuredClone(value);
    next[block] = inner;
  }
  return next as D;
}
