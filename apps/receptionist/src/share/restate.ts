// Restating candidates as general lessons (s23-restate, docs/plan.md sections 2 and 3.3 of
// cardea-s23-improve-for-others). The judge model drafts only the wording; code fills every other field of the record
// from the candidate, and the shared checker with the install's private index decides whether the lesson may leave.
// The model never passes a lesson, and nothing overrides a refusal.
//
// - `style_note`: one restatement per note the change added; the model is told that note, the area and the scores.
// - `question_pattern`: the model is told the question wordings in the order before and after, the area and the
//   scores, and answers the question kind and a general wording.
// - `scoring_correction`: no model and no cost. A direction only, pointing at the measure of judge-facts.ts its area
//   reads; an area no phrase measure reads is skipped.
//
// Pure: no store and no model import. The restater reports what each call cost, and no call starts once the spend
// reaches the budget, the same way the improvement loop spends `improve.budget_cents`. Refusals and skips never hold
// text, neither the model's nor an error's.
import type { JudgeArea } from '../calls/judge-facts.js';
import type { Candidate } from './candidates.js';
import type { Lesson, Refusal, SCORING_MEASURES } from './lesson.js';
import { checkShareLesson, type ShareCheckContext } from './lesson-check.js';

/** The measure of judge-facts.ts each area reads; the other areas are read by no phrase measure. */
export const AREA_MEASURES: Readonly<Partial<Record<JudgeArea, (typeof SCORING_MEASURES)[number]>>> = Object.freeze({
  ending: 'GOODBYE',
  answering: 'NO_ANSWER',
  showing: 'OFFER',
  moving_on: 'READ_BACK',
});

interface Scores {
  area: JudgeArea;
  score_before: number;
  score_after: number;
}

/** What the model is told: one note, or the question wordings in order; never a call's words. */
export type RestateRequest =
  | (Scores & { kind: 'style_note'; note: string })
  | (Scores & { kind: 'question_pattern'; order_before: readonly string[]; order_after: readonly string[] });

/** What the model answers. Only these are read; the record checks the question kind against its enum. */
export interface RestateAnswer {
  text: string;
  question?: string;
}

export interface Restater {
  /** One model call: its answer and what it cost, an estimate in cents. */
  restate(request: RestateRequest): Promise<{ answer: RestateAnswer; costCents: number }>;
}

export interface RestateOptions {
  check: ShareCheckContext;
  /** The most the model calls may cost in one run, in cents: the receptionist's `improve.budget_cents`. */
  budgetCents: number;
  cardeaVersion: string;
  rulesVersion: string;
  /** The wording of each screening question by id, in the receptionist's order; an id with no wording is told as it is. */
  questions: Readonly<Record<string, string>>;
}

type Kind = Candidate['kind'];

export interface RestateResult {
  /** Lessons the checker passed, each with the version or call it came from. */
  lessons: { from: string; lesson: Lesson }[];
  refused: { from: string; kind: Kind; refused: Refusal[] }[];
  skipped: { from: string; kind: Kind; why: 'budget' | 'no_measure' | 'model_failed' }[];
  spentCents: number;
  stopped: 'done' | 'budget';
}

const NO_INDEX: Refusal = { layer: 'private', field: 'lesson', rule: 'no_index' };

/** The version or call a candidate came from: what a share records, so it is not prepared again. */
export const candidateFrom = (candidate: Candidate): string =>
  candidate.kind === 'scoring_correction' ? candidate.call : candidate.version;
const fromOf = candidateFrom;

/** Restates each candidate, checks every lesson and lists what was refused or skipped. */
export async function restateCandidates(
  restater: Restater,
  candidates: readonly Candidate[],
  options: RestateOptions,
): Promise<RestateResult> {
  const result: RestateResult = { lessons: [], refused: [], skipped: [], spentCents: 0, stopped: 'done' };
  if (!options.check.privateIndex.ok) {
    // Checked first so nothing is spent on lessons that could never leave.
    for (const candidate of candidates)
      result.refused.push({ from: fromOf(candidate), kind: candidate.kind, refused: [{ ...NO_INDEX }] });
    return result;
  }
  const common = {
    language: 'en',
    cardea_version: options.cardeaVersion,
    rules_version: options.rulesVersion,
  } as const;

  const keep = (candidate: Candidate, value: Record<string, unknown>) => {
    const checked = checkShareLesson(value, options.check);
    if (checked.ok) result.lessons.push({ from: fromOf(candidate), lesson: checked.lesson });
    else result.refused.push({ from: fromOf(candidate), kind: candidate.kind, refused: checked.refused });
  };

  const ask = async (candidate: Candidate, request: RestateRequest): Promise<RestateAnswer | undefined> => {
    if (result.spentCents >= options.budgetCents) {
      result.stopped = 'budget';
      result.skipped.push({ from: fromOf(candidate), kind: candidate.kind, why: 'budget' });
      return undefined;
    }
    try {
      const { answer, costCents } = await restater.restate(request);
      result.spentCents += costCents;
      return answer;
    } catch {
      // The error's text may hold anything the provider echoed, so only the reason is kept.
      result.skipped.push({ from: fromOf(candidate), kind: candidate.kind, why: 'model_failed' });
      return undefined;
    }
  };

  /** Only the text, trimmed; anything else the model answered is never read. */
  const textOf = (answer: RestateAnswer): unknown =>
    typeof answer.text === 'string' ? answer.text.trim() : answer.text;

  for (const candidate of candidates) {
    if (candidate.kind === 'scoring_correction') {
      const measure = AREA_MEASURES[candidate.area];
      if (measure === undefined) {
        result.skipped.push({ from: candidate.call, kind: candidate.kind, why: 'no_measure' });
        continue;
      }
      keep(candidate, {
        kind: 'scoring_correction',
        ...common,
        area: candidate.area,
        score_before: candidate.judge_score,
        score_after: candidate.person_score,
        held_calls: 0,
        adversarial_passed: false,
        measure,
        direction: candidate.direction,
      });
      continue;
    }
    const scores: Scores = {
      area: candidate.area,
      score_before: candidate.score_before,
      score_after: candidate.score_after,
    };
    const fields = {
      ...common,
      ...scores,
      held_calls: candidate.held_calls,
      adversarial_passed: candidate.adversarial_passed,
    };
    if (candidate.kind === 'style_note') {
      for (const note of candidate.notes) {
        const answer = await ask(candidate, { kind: 'style_note', ...scores, note });
        if (answer !== undefined) keep(candidate, { kind: 'style_note', ...fields, text: textOf(answer) });
      }
      continue;
    }
    // As the receptionist asks them: the ids of the order first, then the other questions in their place.
    const asked = (order: readonly string[]) =>
      [...order, ...Object.keys(options.questions).filter((id) => !order.includes(id))].map(
        (id) => options.questions[id] ?? id,
      );
    const answer = await ask(candidate, {
      kind: 'question_pattern',
      ...scores,
      order_before: asked(candidate.order_before),
      order_after: asked(candidate.order_after),
    });
    if (answer !== undefined)
      keep(candidate, { kind: 'question_pattern', ...fields, question: answer.question, text: textOf(answer) });
  }
  return result;
}
