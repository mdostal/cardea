// Where the candidates of "improve for others" come from (s23-candidates): one receptionist's own database (D10).
// It reads the loop's versions, the live settings, the scores of the calls still kept and the reviews a person
// scored by area, and runs `findCandidates`. It only reads: nothing is written, so the candidates are worked out on
// demand and stored nowhere, and switching improve for others off leaves nothing behind to delete.
//
// A call's score goes with its words (retention, erasure), so a call whose words are gone counts neither towards
// a change holding nor as a review to correct the judge by.
import type { CallScore } from '../calls/judge.js';
import type { JudgeArea } from '../calls/judge-facts.js';
import type { CallReviewAreas } from '../calls/records.js';
import { improveSettingsIn } from '../settings/improve.js';
import { improveStore } from '../settings/improve-store.js';
import { readSettings } from '../settings/service.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import { type CandidateResult, findCandidates, type ReviewedCall, type ScoredCall } from './candidates.js';

/** The judge's score of each area it scored, from a stored scorecard. */
function areasOf(result: string): Partial<Record<JudgeArea, number>> {
  const score = JSON.parse(result) as Pick<CallScore, 'areas'>;
  return Object.fromEntries(
    score.areas.filter((area) => typeof area.score === 'number').map((area) => [area.area, area.score as number]),
  );
}

/** The candidates in one receptionist's database, and why every other version is not one. */
export async function readCandidates(store: ReceptionistStore): Promise<CandidateResult> {
  // `by` names who writes; versions() only reads.
  const versions = await improveStore(store, { actor: 'system', via: 'cli' }).versions();
  const live = improveSettingsIn((await readSettings(store)).document);

  const scoredRows = await store.all<{ id: string; started_at: string; result: string }>(
    `select c.id, c.started_at, s.result from calls c join call_scores s on s.call_id = c.id
      order by c.started_at, c.id`,
  );
  const scored: ScoredCall[] = scoredRows.map((row) => ({
    id: row.id,
    startedAt: row.started_at,
    areas: areasOf(row.result),
  }));

  const reviewRows = await store.all<{ call_id: string; areas_json: string; result: string | null }>(
    `select r.call_id, r.areas_json, s.result from call_reviews r left join call_scores s on s.call_id = r.call_id
      where r.areas_json <> '{}' order by r.reviewed_at, r.call_id`,
  );
  const reviews: ReviewedCall[] = reviewRows.map((row) => ({
    callId: row.call_id,
    person: JSON.parse(row.areas_json) as CallReviewAreas,
    judge: row.result === null ? {} : areasOf(row.result),
  }));

  const asked = [...new Set(versions.flatMap((version) => (version.callId === null ? [] : [version.callId])))];
  const kept =
    asked.length === 0
      ? []
      : await store.all<{ id: string }>(`select id from calls where id in (${asked.map(() => '?').join(', ')})`, asked);

  return findCandidates({ versions, live, scored, reviews, calls: new Set(kept.map((row) => row.id)) });
}
