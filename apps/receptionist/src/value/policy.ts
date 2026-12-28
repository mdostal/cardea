// The operator's value policy (s21-value-policy, PANT-3403, D117): one versioned, install-wide set of rules
// that turns a rating into an outcome and, for every outcome but `operator`, a role and assistant pair.
//
// Everything here is the operator's setting, changed in the browser by a signed-in person who confirms
// (D117 point 5) or at the terminal: the bands (from which number each band starts and what it does), the
// per-kind rules (exact matches only), the pair per outcome, the calendar limits and the points per fact.
// Nothing comes from a model or from text a guest wrote (D38): a rule matches fixed values only.
//
// Defaults (D117): 70 and up goes to the operator, everything under 70 to the assistant. There is no
// `together` band until the operator adds one (45 is the value offered). A low number never declines
// anybody: `decline_hold` comes only from the scam screen, never from a band or a rule.
import { z } from 'zod';
import { isTimeZone, localDay, localTime, shiftDay } from '../brief/clock.js';
import { parseSlug } from '../store/slug.js';
import {
  DEFAULT_WEIGHTS,
  KIND_WEIGHTS,
  REQUEST_KINDS,
  type RequestKind,
  VALUE_FACTS,
  type ValueFact,
  type ValueItemKind,
  type ValueRating,
} from './types.js';

/** What a policy may send an item to. `decline_hold` is not one: only the scam screen holds. */
export const POLICY_OUTCOMES = ['operator', 'together', 'assistant'] as const;
export type PolicyOutcome = (typeof POLICY_OUTCOMES)[number];
/** Every outcome an item can end with. */
export const VALUE_OUTCOMES = [...POLICY_OUTCOMES, 'decline_hold'] as const;
export type ValueOutcome = (typeof VALUE_OUTCOMES)[number];

/** Where an item came from, for a per-kind rule. */
export const POLICY_SOURCES = ['booking', 'mail', 'linkedin'] as const;
export type PolicySource = (typeof POLICY_SOURCES)[number];

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** A weight is points per fact, within this range either way. */
export const WEIGHT_LIMIT = 50;
/** At most this many rules, bands and blocks: a person reads the whole policy before confirming it. */
export const POLICY_RULES_MAX = 32;
export const POLICY_BANDS_MAX = 4;
export const POLICY_BLOCKS_MAX = 16;

const token = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,31}$/, 'use lower-case letters, digits and _ (at most 32), starting with a letter');
const slug = z.string().refine((value) => parseSlug(value).ok, 'not a receptionist or assistant name');
const score = z.number().int().min(0).max(100);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'a time as HH:MM (24 hours)');
const weight = z.number().int().min(-WEIGHT_LIMIT).max(WEIGHT_LIMIT);

/** A band: from this number up (to the next band's start), items get this outcome. */
export const policyBandSchema = z.strictObject({ from: score, outcome: z.enum(POLICY_OUTCOMES) });

/** A role and, optionally, the assistant of that role; absent, the role's default assistant answers. */
export const policyPairSchema = z.strictObject({ role: slug, assistant: slug.optional() });
export type PolicyPair = z.infer<typeof policyPairSchema>;

/**
 * A per-kind rule: every predicate it gives must match exactly. It can fix the outcome, or move the
 * operator's threshold for what it matches; the first rule that matches wins.
 */
export const policyRuleSchema = z
  .strictObject({
    id: token,
    when: z
      .strictObject({
        event_type: z
          .string()
          .regex(/^[A-Za-z0-9_.:-]{1,64}$/, 'an event type id')
          .optional(),
        source: z.enum(POLICY_SOURCES).optional(),
        kind: z.enum(REQUEST_KINDS).optional(),
      })
      .refine((w) => Object.keys(w).length > 0, 'a rule needs at least one thing to match'),
    outcome: z.enum(POLICY_OUTCOMES).optional(),
    operator_from: score.optional(),
  })
  .refine((r) => (r.outcome === undefined) !== (r.operator_from === undefined), {
    message: 'a rule either fixes the outcome or moves the operator threshold, not both and not neither',
  });
export type PolicyRule = z.infer<typeof policyRuleSchema>;

/** A time the operator takes no call: a booking that starts in it is over the limit. */
export const policyBlockSchema = z
  .strictObject({ days: z.array(z.enum(WEEKDAYS)).min(1).max(7), from: time, to: time })
  .refine((b) => b.from < b.to, 'a block ends after it starts, on the same day');

/** Which assignments wait for the operator's confirmation (s21-suggest-confirm). */
export const CONFIRM_MODES = ['operator_calls', 'every'] as const;
export type ConfirmMode = (typeof CONFIRM_MODES)[number];

export const valuePolicySchema = z
  .strictObject({
    bands: z.array(policyBandSchema).min(1).max(POLICY_BANDS_MAX),
    rules: z.array(policyRuleSchema).max(POLICY_RULES_MAX).default([]),
    /** The pair per outcome; `operator` has none. Absent, the item's own receptionist and its default answer. */
    assign: z
      .strictObject({ together: policyPairSchema.optional(), assistant: policyPairSchema.optional() })
      .default({}),
    limits: z
      .strictObject({
        /** The operator's time zone for days, weeks and blocks. */
        zone: z.string().refine(isTimeZone, 'an IANA time zone, for example Europe/Berlin').default('UTC'),
        /** At most this many operator and together calls a day, or no limit. */
        per_day: z.number().int().min(0).max(100).nullable().default(null),
        /** At most this many a week (Monday to Sunday), or no limit. */
        per_week: z.number().int().min(0).max(500).nullable().default(null),
        blocks: z.array(policyBlockSchema).max(POLICY_BLOCKS_MAX).default([]),
      })
      .default({ zone: 'UTC', per_day: null, per_week: null, blocks: [] }),
    /** Points per fact, replacing the shipped ones for the facts named; for `crm_suggestion`, the most it moves. */
    weights: z.partialRecord(z.enum(VALUE_FACTS).exclude(['crm_no_answer']), weight).default({}),
    /** Points per request kind, replacing the shipped ones for the kinds named. `unknown` stays 0. */
    kind_weights: z.partialRecord(z.enum(REQUEST_KINDS), weight).default({}),
    /**
     * Which assignments wait for the operator (s21-suggest-confirm, D117): `operator_calls` (the default) puts
     * an operator call, and a together call when that band is on, in front of the operator to confirm, change
     * or drop, and assigns an assistant call at once; `every` makes every assignment wait.
     */
    confirm: z.enum(CONFIRM_MODES).default('operator_calls'),
  })
  .superRefine((value, ctx) => {
    const froms = value.bands.map((b) => b.from);
    if (!froms.includes(0)) {
      ctx.addIssue({ code: 'custom', path: ['bands'], message: 'one band must start at 0, so every number has one' });
    }
    if (new Set(froms).size !== froms.length) {
      ctx.addIssue({ code: 'custom', path: ['bands'], message: 'two bands start at the same number' });
    }
    const seen = new Set<string>();
    value.rules.forEach((rule, index) => {
      if (seen.has(rule.id)) {
        ctx.addIssue({ code: 'custom', path: ['rules', index, 'id'], message: `rule id "${rule.id}" is used twice` });
      }
      seen.add(rule.id);
    });
  });
export type ValuePolicy = z.infer<typeof valuePolicySchema>;

/** The shipped policy (D117): operator from 70, assistant below; no together band; no limits; shipped points. */
export const DEFAULT_VALUE_POLICY: ValuePolicy = Object.freeze({
  bands: [
    { from: 70, outcome: 'operator' },
    { from: 0, outcome: 'assistant' },
  ],
  rules: [],
  assign: {},
  limits: { zone: 'UTC', per_day: null, per_week: null, blocks: [] },
  weights: {},
  kind_weights: {},
  confirm: 'operator_calls',
}) as ValuePolicy;

/** The threshold offered when the operator switches a together band on (D117 point 3). */
export const TOGETHER_FROM_OFFERED = 45;

/** The points of every fact and kind under this policy: the shipped ones, with the operator's on top. */
export function weightsOf(policy: Pick<ValuePolicy, 'weights' | 'kind_weights'>): {
  facts: Record<ValueFact, number>;
  kinds: Record<RequestKind, number>;
} {
  return {
    facts: { ...DEFAULT_WEIGHTS, ...policy.weights },
    kinds: { ...KIND_WEIGHTS, ...policy.kind_weights, unknown: 0 },
  };
}

/** What is known about an item besides its rating. Fixed values only, never guest text. */
export interface ItemFacts {
  item: ValueItemKind;
  source: PolicySource;
  /** The booking's event type id; empty for a thread. */
  eventType: string;
  /** When the call would be: a booking's start; for a thread, null (it has no time yet). */
  at: number | null;
  /** Operator and together calls already counted on the call's day and in its week. */
  load: { day: number; week: number };
}

/** Why an item did not get the plain band outcome. Fixed codes, shown with fixed sentences. */
export const DECISION_NOTES = [
  'scam_hold',
  'thin_waits',
  'rule_outcome',
  'rule_threshold',
  'over_day_limit',
  'over_week_limit',
  'in_block',
  'sit_in_not_built',
  'no_research_yet',
] as const;
export type DecisionNote = (typeof DECISION_NOTES)[number];

export const DECISION_NOTE_TEXT: Record<DecisionNote, string> = {
  scam_hold: 'The scam screen suspects this sender; it is held for you to decide, whatever the number.',
  thin_waits: 'The rating has fewer than two sources, so it is never assigned on its own; it waits for you.',
  rule_outcome: 'A rule of your policy fixes the outcome for this kind of item.',
  rule_threshold: 'A rule of your policy moves your threshold for this kind of item.',
  over_day_limit: 'Over your limit of calls a day: it waits for you and is not moved to the assistant.',
  over_week_limit: 'Over your limit of calls a week: it waits for you and is not moved to the assistant.',
  in_block: 'It starts in a time you keep free of calls: it waits for you and is not moved to the assistant.',
  sit_in_not_built: 'Sit-in not built yet: you take this call with the brief until it is.',
  no_research_yet: 'The assistant hosts it with no research until that is built.',
};

/** What the policy decides for one item, before any pair is checked against the roles. */
export interface PolicyDecision {
  outcome: ValueOutcome;
  /** The band or rule that decided: `band:<from>`, `rule:<id>`, or `hold`. */
  by: string;
  /** True when the item would go to the operator but a limit or a block is in the way: it waits. */
  overLimit: boolean;
  /** True when the item waits for the operator whatever the autonomy level (thin, scam, over a limit). */
  waits: boolean;
  /** The pair the policy names for the outcome, or null for `operator`, `decline_hold` and no pair set. */
  pair: PolicyPair | null;
  notes: DecisionNote[];
}

function matches(rule: PolicyRule, facts: ItemFacts, kind: RequestKind): boolean {
  const when = rule.when;
  if (when.event_type !== undefined && (facts.eventType === '' || facts.eventType !== when.event_type)) return false;
  if (when.source !== undefined && facts.source !== when.source) return false;
  if (when.kind !== undefined && (kind === 'unknown' || kind !== when.kind)) return false;
  return true;
}

/** The band outcome of a number, with the operator's threshold moved to `operatorFrom` when a rule says so. */
function bandOutcome(
  policy: ValuePolicy,
  value: number,
  operatorFrom?: number,
): { outcome: PolicyOutcome; from: number } {
  const bands = policy.bands
    .map((b) => (operatorFrom !== undefined && b.outcome === 'operator' ? { ...b, from: operatorFrom } : b))
    .sort((a, b) => b.from - a.from);
  const band = bands.find((b) => value >= b.from) ?? bands[bands.length - 1];
  return band ? { outcome: band.outcome, from: band.from } : { outcome: 'assistant', from: 0 };
}

const weekdayOf = (day: string): Weekday => WEEKDAYS[(new Date(`${day}T00:00:00.000Z`).getUTCDay() + 6) % 7] as Weekday;

/** The local day and the Monday of its week, in the policy's zone, for counting calls. */
export function dayAndWeek(at: number, zone: string): { day: string; week: string } {
  const day = localDay(at, zone);
  return { day, week: shiftDay(day, -WEEKDAYS.indexOf(weekdayOf(day))) };
}

function inBlock(policy: ValuePolicy, at: number): boolean {
  const day = localDay(at, policy.limits.zone);
  const clock = localTime(at, policy.limits.zone);
  const weekday = weekdayOf(day);
  return policy.limits.blocks.some((b) => b.days.includes(weekday) && clock >= b.from && clock < b.to);
}

/**
 * The outcome of one rated item under a policy. Pure code: no model, no guest text. The scam screen holds
 * whatever the number; then the first matching rule, else the bands. An item for the operator (or
 * together, which the operator attends) over a calendar limit or in a block is marked over the limit and
 * waits; it is never moved down to the assistant.
 */
export function decide(
  policy: ValuePolicy,
  rating: Pick<ValueRating, 'score' | 'thin' | 'hold' | 'kind'>,
  facts: ItemFacts,
): PolicyDecision {
  if (rating.hold === 'decline_hold') {
    return { outcome: 'decline_hold', by: 'hold', overLimit: false, waits: true, pair: null, notes: ['scam_hold'] };
  }
  const notes: DecisionNote[] = [];
  const rule = policy.rules.find((r) => matches(r, facts, rating.kind));
  let outcome: PolicyOutcome;
  let by: string;
  if (rule?.outcome !== undefined) {
    outcome = rule.outcome;
    by = `rule:${rule.id}`;
    notes.push('rule_outcome');
  } else {
    const band = bandOutcome(policy, rating.score, rule?.operator_from);
    outcome = band.outcome;
    by = rule === undefined ? `band:${band.from}` : `rule:${rule.id}`;
    if (rule !== undefined) notes.push('rule_threshold');
  }
  let overLimit = false;
  if (outcome === 'operator' || outcome === 'together') {
    const { per_day, per_week } = policy.limits;
    if (per_day !== null && facts.load.day >= per_day) notes.push('over_day_limit');
    if (per_week !== null && facts.load.week >= per_week) notes.push('over_week_limit');
    if (facts.at !== null && inBlock(policy, facts.at)) notes.push('in_block');
    overLimit = notes.some((n) => n === 'over_day_limit' || n === 'over_week_limit' || n === 'in_block');
  }
  if (rating.thin) notes.push('thin_waits');
  // Until s18 ships, together is the operator taking the call (D117 point 3); until PANT-3342 ships, the
  // assistant hosts with no research (plan section 6.3).
  if (outcome === 'together') notes.push('sit_in_not_built');
  if (outcome === 'assistant') notes.push('no_research_yet');
  const pair = outcome === 'operator' ? null : (policy.assign[outcome] ?? null);
  return { outcome, by, overLimit, waits: overLimit || rating.thin, pair, notes };
}
