// How each assistant of a role does on its calls (PANT-3359, D108): calls, score, outcomes, length and hang-ups,
// from the call record and its scores. Read only; a role's calls stay in its own file.
import type { Store } from '../store/sqlite.js';
import type { AssistantFrom } from './model.js';

/** Below this many calls an assistant's numbers say too little to compare. */
export const COMPARE_MIN_CALLS = 20;

export interface AssistantResults {
  assistant: string;
  calls: number;
  /** How many of those calls it was given by the role's mix (by weight, or as the one a person met before). */
  fromMix: number;
  /** The average score (0 to 100) of its scored calls; null when none is scored. */
  score: number | null;
  scoredCalls: number;
  outcomes: { forwarded: number; messageTaken: number; ended: number };
  /** The average length of its calls in seconds; null when no call has both ends recorded. */
  averageSeconds: number | null;
  /** Calls the caller ended by hanging up. */
  hangUps: number;
  /** False while it has fewer than `COMPARE_MIN_CALLS` calls. */
  enoughCalls: boolean;
}

export interface RoleComparison {
  role: string;
  assistants: AssistantResults[];
  /** One line on whether the numbers can be compared yet. */
  verdict: string;
}

interface CallRow {
  assistant: string;
  assistant_from: AssistantFrom | null;
  outcome_kind: 'forwarded' | 'message_taken' | 'ended';
  outcome_json: string;
  started_at: string;
  ended_at: string;
  score: number | null;
}

function hungUp(outcomeJson: string): boolean {
  try {
    return (JSON.parse(outcomeJson) as { why?: unknown }).why === 'caller_hung_up';
  } catch {
    return false;
  }
}

/**
 * The comparison for one role from its own file. `fromMixOnly` keeps the calls the mix picked for, so every
 * assistant is measured on callers drawn the same way; `since` is an ISO time.
 */
export async function compareAssistants(
  store: Store,
  role: string,
  opts: { since?: string; fromMixOnly?: boolean } = {},
): Promise<RoleComparison> {
  const rows = await store.all<CallRow>(
    `select c.assistant, c.assistant_from, c.outcome_kind, c.outcome_json, c.started_at, c.ended_at, s.score
       from calls c left join call_scores s on s.call_id = c.id
      where c.assistant is not null and (? is null or c.started_at >= ?)
        and (? = 0 or c.assistant_from in ('mix', 'returning'))`,
    [opts.since ?? null, opts.since ?? null, opts.fromMixOnly === true ? 1 : 0],
  );
  const by = new Map<string, { results: AssistantResults; scoreSum: number; seconds: number; timed: number }>();
  for (const row of rows) {
    let entry = by.get(row.assistant);
    if (entry === undefined) {
      entry = {
        results: {
          assistant: row.assistant,
          calls: 0,
          fromMix: 0,
          score: null,
          scoredCalls: 0,
          outcomes: { forwarded: 0, messageTaken: 0, ended: 0 },
          averageSeconds: null,
          hangUps: 0,
          enoughCalls: false,
        },
        scoreSum: 0,
        seconds: 0,
        timed: 0,
      };
      by.set(row.assistant, entry);
    }
    const r = entry.results;
    r.calls += 1;
    if (row.assistant_from === 'mix' || row.assistant_from === 'returning') r.fromMix += 1;
    if (row.score !== null) {
      r.scoredCalls += 1;
      entry.scoreSum += row.score;
    }
    if (row.outcome_kind === 'forwarded') r.outcomes.forwarded += 1;
    else if (row.outcome_kind === 'message_taken') r.outcomes.messageTaken += 1;
    else r.outcomes.ended += 1;
    if (row.outcome_kind === 'ended' && hungUp(row.outcome_json)) r.hangUps += 1;
    const length = (Date.parse(row.ended_at) - Date.parse(row.started_at)) / 1000;
    if (Number.isFinite(length) && length >= 0) {
      entry.seconds += length;
      entry.timed += 1;
    }
  }
  const assistants = [...by.values()]
    .map(({ results, scoreSum, seconds, timed }) => ({
      ...results,
      score: results.scoredCalls === 0 ? null : Math.round(scoreSum / results.scoredCalls),
      averageSeconds: timed === 0 ? null : Math.round(seconds / timed),
      enoughCalls: results.calls >= COMPARE_MIN_CALLS,
    }))
    .sort((a, b) => a.assistant.localeCompare(b.assistant));
  return { role, assistants, verdict: verdictOf(assistants) };
}

function verdictOf(assistants: readonly AssistantResults[]): string {
  if (assistants.length === 0) return 'No calls with a recorded assistant yet.';
  if (assistants.length === 1) return `Only ${assistants[0]?.assistant} has answered; there is nothing to compare.`;
  const few = assistants.filter((a) => !a.enoughCalls);
  if (few.length > 0) {
    const counts = few.map((a) => `${a.assistant} has ${a.calls}`).join(', ');
    return `Too few calls to tell: ${counts}; each needs at least ${COMPARE_MIN_CALLS}.`;
  }
  if (assistants.some((a) => a.scoredCalls < COMPARE_MIN_CALLS)) {
    return `Enough calls, but too few scored to compare scores (each needs at least ${COMPARE_MIN_CALLS} scored).`;
  }
  return 'Enough calls to compare.';
}
