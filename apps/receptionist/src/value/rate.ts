// The rating itself (s21-value-rating): pure code, no model. Base 50 plus the weight of each fact,
// clamped to 0..100. Claims and steering add nothing. Fewer than two sources marks it `thin`. A scam
// suspect is held for a decline whatever the number; a low number alone never declines.
import { DEFAULT_VALUE_POLICY, type ValuePolicy, weightsOf } from './policy.js';
import {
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

export interface RatingInput {
  item: ValueItemRef;
  facts: FoundFact[];
  claims: ValueClaim[];
  steering: boolean;
  suspect: boolean;
  kind: RequestKind;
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
  const total = VALUE_BASE + reasons.reduce((sum, r) => sum + r.points, 0);
  const score = Math.max(0, Math.min(100, Math.round(total)));
  const seen = new Set(reasons.map((r) => r.source));
  const sources = VALUE_SOURCES.filter((s) => seen.has(s));
  const redFlags: ValueRedFlag[] = [];
  if (input.steering) redFlags.push('self_steering');
  if (input.suspect) redFlags.push('scam_suspect');
  return {
    item: input.item,
    score,
    band: bandOf(score, scoring.bands),
    thin: sources.length < 2,
    hold: input.suspect ? 'decline_hold' : null,
    kind: input.kind,
    reasons,
    claims: input.claims,
    redFlags,
    sources,
  };
}
