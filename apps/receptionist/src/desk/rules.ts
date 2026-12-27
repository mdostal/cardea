// Install desk rules (S13.16, PANT-3239, D103): which receptionist of this install an arrival goes to.
//
// The rules are an ordered array with unique ids. Each holds optional exact predicates on the
// arrival's source, a sender flag, the preliminary verdict, the contact's level id and the model's
// class, plus one destination (a receptionist of this install) and a category. Every predicate a rule
// gives must match; the first rule that matches wins; otherwise the arrival goes to the required
// default with the category `other`. An `unknown` fact matches no specific value. There are no
// expressions, actions or addresses: nothing here is taken from a model or from outside text (D38).
// A rule may also name the assistant that answers for its destination (PANT-3337, D108): one the
// destination's role allows, checked when the rules are proposed and applied, and again on the call.
import { z } from 'zod';
import { parseSlug } from '../store/slug.js';

/** Where an arrival came in. */
export const DESK_SOURCES = ['linkedin', 'mail', 'call'] as const;
/** The preliminary verdict code derives from the item's evidence. */
export const DESK_VERDICTS = ['clear', 'suspect'] as const;
/** The one class a model may give (anything else, a timeout or malformed output is `unknown`). */
export const DESK_CLASSES = ['lead', 'reverse_call_check', 'other'] as const;
/** What a matched arrival is filed as. */
export const DESK_CATEGORIES = ['scam', 'lead', 'reverse_call_check', 'other'] as const;

/** At most this many rules: the list is read by a person before it is approved. */
export const DESK_RULES_MAX = 64;

const token = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,31}$/, 'use lower-case letters, digits and _ (at most 32), starting with a letter');

/** A receptionist slug of this install; whether it exists is checked against the registry. */
export const deskSlug = z.string().refine((value) => parseSlug(value).ok, 'not a receptionist name');

export const deskRuleSchema = z.strictObject({
  id: token,
  when: z
    .strictObject({
      source: z.enum(DESK_SOURCES).optional(),
      sender_flag: token.optional(),
      verdict: z.enum(DESK_VERDICTS).optional(),
      level_id: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,64}$/, 'an opaque level id')
        .optional(),
      class: z.enum(DESK_CLASSES).optional(),
    })
    .default({}),
  to: deskSlug,
  category: z.enum(DESK_CATEGORIES),
  /** The assistant that answers for `to`; absent, the role's default. Must be one `to` allows. */
  assistant: z
    .string()
    .refine((value) => parseSlug(value).ok, 'not an assistant name')
    .optional(),
});
export type DeskRule = z.infer<typeof deskRuleSchema>;
export type DeskClass = (typeof DESK_CLASSES)[number];

/** The rules and the required default, as proposed and as stored. */
export const deskRulesSchema = z
  .strictObject({
    rules: z.array(deskRuleSchema).max(DESK_RULES_MAX),
    default: deskSlug,
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.rules.forEach((rule, index) => {
      if (seen.has(rule.id)) {
        ctx.addIssue({ code: 'custom', path: ['rules', index, 'id'], message: `rule id "${rule.id}" is used twice` });
      }
      seen.add(rule.id);
    });
  });
export type DeskRules = z.infer<typeof deskRulesSchema>;

/** Before any rule is approved: no rules and no default. Nothing is routed by the desk. */
export const NO_DESK_RULES = { revision: 0, rules: [] as DeskRule[], default: null } as const;

/** What is known about one arrival. `unknown` (or absent) matches no specific predicate value. */
export interface DeskFacts {
  source: (typeof DESK_SOURCES)[number] | 'unknown';
  senderFlags: readonly string[];
  verdict: (typeof DESK_VERDICTS)[number] | 'unknown';
  levelId: string | 'unknown';
  class: (typeof DESK_CLASSES)[number] | 'unknown';
}

export interface DeskMatch {
  /** The id of the rule that matched, or `default`. */
  rule: string;
  to: string;
  category: (typeof DESK_CATEGORIES)[number];
  /** The assistant the matched rule names for `to`; the call takes it as `path.assistant`. */
  assistant?: string;
}

/** First match wins; otherwise the default with the category `other`. */
export function matchDeskRule(rules: Pick<DeskRules, 'rules' | 'default'>, facts: DeskFacts): DeskMatch {
  for (const rule of rules.rules) {
    const when = rule.when;
    if (when.source !== undefined && (facts.source === 'unknown' || facts.source !== when.source)) continue;
    if (when.sender_flag !== undefined && !facts.senderFlags.includes(when.sender_flag)) continue;
    if (when.verdict !== undefined && (facts.verdict === 'unknown' || facts.verdict !== when.verdict)) continue;
    if (when.level_id !== undefined && (facts.levelId === 'unknown' || facts.levelId !== when.level_id)) continue;
    if (when.class !== undefined && (facts.class === 'unknown' || facts.class !== when.class)) continue;
    return {
      rule: rule.id,
      to: rule.to,
      category: rule.category,
      ...(rule.assistant === undefined ? {} : { assistant: rule.assistant }),
    };
  }
  return { rule: 'default', to: rules.default, category: 'other' };
}

/** Why a proposal cannot be stored or applied: a fixed sentence, naming only the operator's own names. */
export type DeskRulesProblem =
  { code: 'missing_default'; message: string } | { code: 'foreign_destination'; message: string };

/**
 * Every destination and the default must be a ready-or-blocked receptionist of this install (one being
 * removed counts as gone). Returns the first problem, or undefined.
 */
export function checkDeskTargets(
  rules: DeskRules,
  receptionists: ReadonlyMap<string, string>,
): DeskRulesProblem | undefined {
  const usable = (slug: string) => {
    const state = receptionists.get(slug);
    return state !== undefined && state !== 'removing';
  };
  if (!usable(rules.default)) {
    return {
      code: 'missing_default',
      message: `The default "${rules.default}" is not a receptionist of this install; every arrival needs a default.`,
    };
  }
  for (const rule of rules.rules) {
    if (!usable(rule.to)) {
      return {
        code: 'foreign_destination',
        message: `Rule "${rule.id}" sends to "${rule.to}", which is not a receptionist of this install.`,
      };
    }
  }
  return undefined;
}
