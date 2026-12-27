// Candidates of "improve for others" (s23-candidates, docs/plan.md sections 3.1, 3.2 and 7 of
// cardea-s23-improve-for-others): what a lesson may be restated from. Pure; it reads what the install already holds
// and writes nothing, so switching improve for others on or off changes nothing the receptionist does (D106).
//
// - A change of the improvement loop is a candidate only when the loop kept it (the version records the area it
//   raised and the scores; the loop keeps a change only when that area rose, no other area fell by more than 3 and
//   the adversarial run passed), it is still live (not undone, its key not changed since), the call it came from was
//   not erased (grill G6), and at least `HELD_CALLS_MIN` calls started after it were scored on that area, none
//   below where it started.
// - The kind comes from the setting key, never from the drafter's word for it, the same way `kindOfKey` does in
//   improve.ts. Persona text and knowledge drafts are specific to one business by nature and are never candidates
//   (D10, D42); nor is any key not named here.
// - A person's own review that scores an area `REVIEW_GAP` points or more away from the judge is a scoring
//   correction, with a direction only: the person's note is never read.
//
// A candidate is internal: its values are the install's own settings, and only s23-restate's general restatement,
// passed by the checker and approved by a person, ever leaves. What is not a candidate is listed by id, key and
// reason, never a value, so it can be shown and logged.
import type { JudgeArea } from '../calls/judge-facts.js';
import { type ImproveSettings, type KeptChange, sameSetting } from '../core/improve.js';

/** How many later scored calls a change must hold for. */
export const HELD_CALLS_MIN = 5;
/** How far a person's score of an area must be from the judge's to be a scoring correction. */
export const REVIEW_GAP = 20;

/** The keys that are never candidates, by name; any other key not in `KEY_KINDS` is not one either. */
export const NEVER_CANDIDATE_KEYS = [
  'persona.examples',
  'persona.offers',
  'persona.purpose',
  'persona.department',
  'improve.knowledge_drafts',
] as const;

/** The lesson kind each key that may be a candidate gives. */
const KEY_KINDS = Object.freeze({
  'improve.style_notes': 'style_note',
  'improve.question_order': 'question_pattern',
} as const);

/** One applied change of the loop's history, as `improve_versions` keeps it. */
export interface CandidateVersion {
  id: string;
  callId: string | null;
  createdAt: string;
  undoneAt: string | null;
  before: ImproveSettings;
  after: ImproveSettings;
  /** What the loop kept it for; absent for a version written before this was kept. */
  kept?: KeptChange;
}

/** A scored call: when it started and the judge's score of each area it scored. */
export interface ScoredCall {
  id: string;
  startedAt: string;
  areas: Readonly<Partial<Record<JudgeArea, number>>>;
}

/** A person's own scores of a call's areas beside the judge's. */
export interface ReviewedCall {
  callId: string;
  person: Readonly<Partial<Record<JudgeArea, number>>>;
  judge: Readonly<Partial<Record<JudgeArea, number>>>;
}

export interface CandidateInput {
  versions: readonly CandidateVersion[];
  /** The live settings the loop reads and writes. */
  live: ImproveSettings;
  scored: readonly ScoredCall[];
  reviews: readonly ReviewedCall[];
  /** The ids of the calls the versions came from that are still kept. */
  calls: ReadonlySet<string>;
}

interface Held {
  version: string;
  area: JudgeArea;
  score_before: number;
  score_after: number;
  held_calls: number;
  adversarial_passed: true;
}

export type Candidate =
  | (Held & { kind: 'style_note'; notes: string[] })
  | (Held & { kind: 'question_pattern'; order_before: string[]; order_after: string[] })
  | {
      kind: 'scoring_correction';
      call: string;
      area: JudgeArea;
      judge_score: number;
      person_score: number;
      direction: 'too_harsh' | 'too_lenient';
    };

export type DropWhy =
  | 'never_candidate_key'
  | 'undone'
  | 'replaced'
  | 'not_kept'
  | 'call_erased'
  | 'nothing_added'
  | 'too_few_calls'
  | 'area_fell';

export interface CandidateResult {
  candidates: Candidate[];
  dropped: { version: string; key: string; why: DropWhy }[];
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/** How many calls after `since` scored `area`, or why the change did not hold. */
function heldFor(scored: readonly ScoredCall[], since: string, kept: KeptChange): number | 'area_fell' {
  let count = 0;
  for (const call of scored) {
    if (call.startedAt <= since) continue;
    const score = call.areas[kept.area];
    if (score === undefined) continue;
    if (score < kept.from) return 'area_fell';
    count += 1;
  }
  return count;
}

/** The candidates in what an install holds, and why every other version is not one. */
export function findCandidates(input: CandidateInput): CandidateResult {
  const result: CandidateResult = { candidates: [], dropped: [] };
  for (const version of input.versions) {
    for (const key of Object.keys(version.after)) {
      const drop = (why: DropWhy) => result.dropped.push({ version: version.id, key, why });
      const kind = (KEY_KINDS as Readonly<Record<string, (typeof KEY_KINDS)[keyof typeof KEY_KINDS]>>)[key];
      if (kind === undefined) {
        drop('never_candidate_key');
        continue;
      }
      if (version.undoneAt !== null) {
        drop('undone');
        continue;
      }
      if (!sameSetting(input.live[key], version.after[key])) {
        drop('replaced');
        continue;
      }
      const kept = version.kept;
      if (kept === undefined) {
        drop('not_kept');
        continue;
      }
      if (version.callId !== null && !input.calls.has(version.callId)) {
        drop('call_erased');
        continue;
      }
      const before = strings(version.before[key]);
      const after = strings(version.after[key]);
      const added = after.filter((note) => !before.includes(note));
      if (kind === 'style_note' && added.length === 0) {
        drop('nothing_added');
        continue;
      }
      const held = heldFor(input.scored, version.createdAt, kept);
      if (held === 'area_fell') {
        drop('area_fell');
        continue;
      }
      if (held < HELD_CALLS_MIN) {
        drop('too_few_calls');
        continue;
      }
      const common: Held = {
        version: version.id,
        area: kept.area,
        score_before: kept.from,
        score_after: kept.to,
        held_calls: held,
        adversarial_passed: true,
      };
      result.candidates.push(
        kind === 'style_note'
          ? { kind, ...common, notes: added }
          : { kind, ...common, order_before: before, order_after: after },
      );
    }
  }
  for (const review of input.reviews) {
    for (const [area, person] of Object.entries(review.person) as [JudgeArea, number][]) {
      const judge = review.judge[area];
      if (judge === undefined || Math.abs(person - judge) < REVIEW_GAP) continue;
      result.candidates.push({
        kind: 'scoring_correction',
        call: review.callId,
        area,
        judge_score: judge,
        person_score: person,
        direction: person > judge ? 'too_harsh' : 'too_lenient',
      });
    }
  }
  return result;
}
