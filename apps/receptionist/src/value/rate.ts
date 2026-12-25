// The rating itself (s21-value-rating): pure code, no model. Base 50 plus the weight of each fact,
// clamped to 0..100. Claims and steering add nothing. Fewer than two sources marks it `thin`. A scam
// suspect is held for a decline whatever the number; a low number alone never declines.
import { DEFAULT_VALUE_POLICY, type ValuePolicy, weightsOf } from './policy.js';
import {
  CRM_CAP_MAX,
  type CrmDetail,
  type CrmRefusal,
  FACT_NOTES,
  FACT_SOURCE,
  type RequestKind,
  VALUE_BASE,
  VALUE_SOURCES,
  type ValueBand,
  type ValueClaim,
  type ValueFact,
  type ValueItemRef,
  type ValueRating,
  type ValueReason,
  type ValueRedFlag,
} from './types.js';

export interface FoundFact {
  fact: ValueFact;
  /** Where it was found: an id, a page, a count. */
  ref: string;
  kind?: RequestKind;
  level?: string;
}

/**
 * What a CRM answered for this item (s21-crm-gigradar), with the role checks already done. `none` (no CRM
 * chosen) is left out of the input altogether, so the rating is exactly what it was before this story.
 */
export type CrmFinding =
  | {
      status: 'answered';
      ref: string;
      rating: number;
      outcome: CrmDetail['outcome'];
      role: string | null;
      assistant: string | null;
      refused: CrmRefusal[];
      notes: string[];
      refs: string[];
    }
  | { status: 'no_answer'; ref: string };

export interface RatingInput {
  item: ValueItemRef;
  facts: FoundFact[];
  claims: ValueClaim[];
  steering: boolean;
  suspect: boolean;
  kind: RequestKind;
  crm?: CrmFinding | undefined;
  /** The most the CRM moves the number, either way; the policy's `crm_suggestion` points when unset. */
  crmCap?: number | undefined;
}

export type ComputedRating = Omit<ValueRating, 'version' | 'ratedAt'>;

/** What the operator's policy sets for the number: the points and the bands (D117: all browser settings). */
export type Scoring = Pick<ValuePolicy, 'bands' | 'weights' | 'kind_weights'>;

/** The band a number falls in under the policy's bands; the shipped ones send 70 and up to the operator. */
export function bandOf(score: number, bands: Scoring['bands'] = DEFAULT_VALUE_POLICY.bands): ValueBand {
  const sorted = [...bands].sort((a, b) => b.from - a.from);
  return (sorted.find((b) => score >= b.from) ?? sorted[sorted.length - 1])?.outcome ?? 'assistant';
}

export function rate(input: RatingInput, scoring: Scoring = DEFAULT_VALUE_POLICY): ComputedRating {
  const weights = weightsOf(scoring);
  const pointsOf = (f: FoundFact) =>
    f.fact === 'request_kind' ? weights.kinds[f.kind ?? 'unknown'] : weights.facts[f.fact];
  const reasons: ValueReason[] = input.facts.map((f) => ({
    fact: f.fact,
    source: FACT_SOURCE[f.fact],
    points: pointsOf(f),
    note: FACT_NOTES[f.fact],
    ...(f.kind === undefined ? {} : { kind: f.kind }),
    ...(f.level === undefined ? {} : { level: f.level }),
    ref: f.ref,
  }));
  const crm = input.crm;
  const cap = Math.max(0, Math.min(CRM_CAP_MAX, Math.abs(Math.round(input.crmCap ?? weights.facts.crm_suggestion))));
  const crmReason: ValueReason | undefined =
    crm === undefined
      ? undefined
      : crm.status === 'no_answer'
        ? { fact: 'crm_no_answer', source: 'crm', points: 0, note: FACT_NOTES.crm_no_answer, ref: crm.ref }
        : {
            fact: 'crm_suggestion',
            source: 'crm',
            points: Math.max(-cap, Math.min(cap, Math.round(crm.rating) - VALUE_BASE)),
            note: FACT_NOTES.crm_suggestion,
            ref: crm.ref,
          };
  if (crmReason) reasons.push(crmReason);
  const total = VALUE_BASE + reasons.reduce((sum, r) => sum + r.points, 0);
  const score = Math.max(0, Math.min(100, Math.round(total)));
  // A CRM that did not answer is a reason line, not a source: the rating is the same as with no CRM.
  const seen = new Set(reasons.filter((r) => r.fact !== 'crm_no_answer').map((r) => r.source));
  const sources = VALUE_SOURCES.filter((s) => seen.has(s));
  const redFlags: ValueRedFlag[] = [];
  if (input.steering) redFlags.push('self_steering');
  if (input.suspect) redFlags.push('scam_suspect');
  const band = bandOf(score, scoring.bands);
  const hold = input.suspect ? 'decline_hold' : null;
  if (crmReason && crm?.status === 'answered') {
    const refused = [...crm.refused];
    // A CRM never lifts a hold: only the hold itself may be suggested for a held item.
    if (hold !== null && crm.outcome !== null && crm.outcome !== 'decline_hold') refused.push('lift_hold');
    const outcomeCounts =
      crm.outcome === null
        ? false
        : crm.outcome === 'decline_hold'
          ? hold !== null
          : hold === null && crm.outcome === band;
    crmReason.crm = {
      rating: crm.rating,
      outcome: crm.outcome,
      outcomeCounts,
      role: crm.role,
      assistant: crm.assistant,
      refused,
      notes: crm.notes,
      refs: crm.refs,
    };
  }
  return {
    item: input.item,
    score,
    band,
    thin: sources.length < 2,
    hold,
    kind: input.kind,
    reasons,
    claims: input.claims,
    redFlags,
    sources,
  };
}
