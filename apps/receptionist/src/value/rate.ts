// The rating itself (s21-value-rating): pure code, no model. Base 50 plus the weight of each fact,
// clamped to 0..100. Claims and steering add nothing. Fewer than two sources marks it `thin`. A scam
// suspect is held for a decline whatever the number; a low number alone never declines.
import {
  BAND_OPERATOR_FROM,
  BAND_TOGETHER_FROM,
  DEFAULT_WEIGHTS,
  FACT_NOTES,
  FACT_SOURCE,
  KIND_WEIGHTS,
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

export function bandOf(score: number): ValueBand {
  if (score >= BAND_OPERATOR_FROM) return 'operator';
  if (score >= BAND_TOGETHER_FROM) return 'together';
  return 'assistant';
}

function pointsOf(f: FoundFact): number {
  return f.fact === 'request_kind' ? KIND_WEIGHTS[f.kind ?? 'unknown'] : DEFAULT_WEIGHTS[f.fact];
}

export function rate(input: RatingInput): ComputedRating {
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
    band: bandOf(score),
    thin: sources.length < 2,
    hold: input.suspect ? 'decline_hold' : null,
    kind: input.kind,
    reasons,
    claims: input.claims,
    redFlags,
    sources,
  };
}
