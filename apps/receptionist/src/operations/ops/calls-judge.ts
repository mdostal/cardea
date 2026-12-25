// The scorecard of a finished call (PANT-3286). `calls.judge` has the judge model read the call and keeps
// the score; `calls.score` reads it back beside the operator's own review and what another note-taker kept
// (s7-circleback-compare). Quotes and reasons come from the call, so they are marked untrusted.
import { LlmError } from '@cardea/conversation';
import { z } from 'zod';
import { CallJudgeError, type CallScore, judgeCall, spokeOnCall } from '../../calls/judge.js';
import { JUDGE_AREAS, JUDGE_FLOORS, type JudgeArea, readJudgeInput } from '../../calls/judge-facts.js';
import { CALL_REVIEW_RATINGS, CALL_REVIEW_TAGS, type StoredCallScore } from '../../calls/records.js';
import type { Comparison } from '../../contracts/notes-source.js';
import { untrusted } from '../../control/untrusted.js';
import type { CallJudge } from '../../core/call-judge.js';
import type { Slug } from '../../store/slug.js';
import { OperationError } from '../registry.js';
import { maySeeSensitive, type Operation, type OperationContext } from '../types.js';
import { reviewAreasSchema } from './calls-review.js';
import { slugField } from './fields.js';
import { recordIdField, summaryText } from './records.js';

const count = z.number().int();
const quoteText = () => untrusted(z.string(), { source: 'party' });

const scoreOutput = z.strictObject({
  score: count,
  before_floors: count,
  judge_model: z.string(),
  judged_at: z.string(),
  floors: z.array(
    z.strictObject({
      floor: z.enum(JUDGE_FLOORS),
      by: z.enum(['code', 'judge']),
      turn: count.nullable(),
      quote: quoteText().nullable(),
    }),
  ),
  areas: z.array(
    z.strictObject({
      area: z.enum(JUDGE_AREAS as [JudgeArea, ...JudgeArea[]]),
      weight: count,
      score: count.nullable(),
      measured: count.nullable(),
      marks: z.array(z.strictObject({ turn: count, points: count, quote: quoteText(), reason: summaryText() })),
    }),
  ),
  facts: z.strictObject({
    reply_seconds_median: z.number().nullable(),
    reply_seconds_slowest: z.number().nullable(),
    replies: count,
    echoing_replies: count,
    opening_seconds: z.number().nullable(),
    opening_repeats: count,
    questions_asked: count,
    offers: count,
    knowledge_used: count,
    questions_heard: count,
    unanswered_questions: count,
    end_requests_refused: count,
    seconds_to_close: z.number().nullable(),
  }),
  /** Marks of the judge that were thrown away because no words of the call prove them. */
  dropped: count,
});

function formatScore({ judgeModel, judgedAt, result }: StoredCallScore) {
  const { score, before_floors, floors, areas, facts, dropped } = result satisfies CallScore;
  return { score, before_floors, judge_model: judgeModel, judged_at: judgedAt, floors, areas, facts, dropped };
}

const input = z.strictObject({ id: recordIdField, slug: slugField.optional() });

/** The receptionist named, or the only one of this install when the CLI leaves it out. */
export async function receptionistOf(ctx: OperationContext, slug: Slug | undefined): Promise<Slug> {
  if (slug !== undefined) return slug;
  if (ctx.via !== 'cli') throw new OperationError('Specify the receptionist slug.');
  const rows = await ctx.services.listReceptionists(ctx.home);
  if (rows.length !== 1) throw new OperationError('Specify the receptionist with --slug <slug>.');
  return slugField.parse(rows[0]?.slug);
}

const WHY: Readonly<Record<LlmError['kind'], string>> = {
  auth: 'its key is missing or was rejected',
  rate_limit: 'the provider is limiting this key',
  timeout: 'it did not answer in time',
  unavailable: 'it could not be reached',
  invalid_output: 'its answer was not a scorecard',
};

const judgeOutput = z.strictObject({ call_id: z.string(), score: scoreOutput });

export const callsJudgeOperation: Operation<typeof input, typeof judgeOutput> = {
  name: 'calls.judge',
  description:
    'Score a finished call from 0 to 100 and keep the score. Sends the transcript and notes to the model set as judge.model, which must not be the one that spoke. Requires read_sensitive.',
  input,
  output: judgeOutput,
  slugArg: 'slug',
  scopes: ['read_sensitive', 'write'],
  surfaces: { cli: true, api: true, mcp: true },
  mutates: true,
  async handler(ctx, { slug: named, id }) {
    if (!maySeeSensitive(ctx)) throw new OperationError('calls.judge needs the read_sensitive scope.');
    const slug = await receptionistOf(ctx, named);
    const records = await ctx.services.callRecords(ctx.home, slug);
    const found = await records.getCall(id);
    if (found === undefined) {
      throw new OperationError(`There is no such call for receptionist ${slug}; run cardea calls list ${slug}.`);
    }
    const knowledge = (await (await ctx.services.publicKnowledge?.(ctx.home, slug))?.list?.()) ?? [];
    const call = await readJudgeInput(records, found, knowledge);
    if (!call.lines.some((line) => line.role === 'party') || !call.lines.some((line) => line.role === 'assistant')) {
      throw new OperationError('This call has no transcript of both sides, so it cannot be scored.');
    }
    if (ctx.services.callJudge === undefined) {
      throw new OperationError('Scoring calls is not available in this process.');
    }
    let judge: CallJudge | undefined;
    try {
      judge = await ctx.services.callJudge(ctx.home, slug);
      const { llm, modelId, dropped } = judge;
      if (spokeOnCall(found.call.modelId, modelId)) {
        throw new OperationError(
          `The model that spoke on this call cannot score it. Run cardea settings set ${slug} judge.model <model> with another one.`,
        );
      }
      const result = await judgeCall({ llm, dropped: (mark) => dropped(id, mark) }, call);
      const score: StoredCallScore = { callId: id, judgeModel: modelId, judgedAt: new Date().toISOString(), result };
      if (!(await records.saveScore(score))) {
        throw new OperationError('The call was erased while it was being scored; no score was kept.');
      }
      return { call_id: id, score: formatScore(score) };
    } catch (error) {
      if (error instanceof CallJudgeError) throw new OperationError(error.message);
      if (error instanceof LlmError) {
        throw new OperationError(`The judge model did not score the call: ${WHY[error.kind]}. No score was kept.`);
      }
      throw error;
    } finally {
      await judge?.close();
    }
  },
};

const readOutput = z.strictObject({
  call_id: z.string(),
  /** Null until the call is scored with `calls.judge`. */
  score: scoreOutput.nullable(),
  /** The operator's own review, when there is one. */
  review: z
    .strictObject({
      rating: z.enum(CALL_REVIEW_RATINGS),
      tags: z.array(z.enum(CALL_REVIEW_TAGS)),
      note: z.string(),
      areas: reviewAreasSchema,
    })
    .nullable(),
  /** What another note-taker kept of the same call, once it was compared (`calls.compare` has all of it). */
  other_notes: z.strictObject({ notes: summaryText(), missed: summaryText() }).nullable(),
});

export const callsScoreOperation: Operation<typeof input, typeof readOutput> = {
  name: 'calls.score',
  description:
    "Show the score of a finished call beside the operator's own review and another note-taker's notes. Requires read_sensitive.",
  input,
  output: readOutput,
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  surfaces: { cli: true, api: true, mcp: true },
  mutates: false,
  async handler(ctx, { slug: named, id }) {
    if (!maySeeSensitive(ctx)) throw new OperationError('calls.score needs the read_sensitive scope.');
    const slug = await receptionistOf(ctx, named);
    const records = await ctx.services.callRecords(ctx.home, slug);
    if ((await records.getCall(id)) === undefined) {
      throw new OperationError(`There is no such call for receptionist ${slug}; run cardea calls list ${slug}.`);
    }
    const [score, review, compared] = [
      await records.getScore(id),
      await records.getReview(id),
      await records.comparison?.(id),
    ];
    const notes = compared?.result ? (JSON.parse(compared.result) as Comparison) : undefined;
    return {
      call_id: id,
      score: score === undefined ? null : formatScore(score),
      review:
        review === undefined
          ? null
          : { rating: review.rating, tags: [...review.tags], note: review.note, areas: { ...review.areas } },
      other_notes: notes === undefined ? null : { notes: notes.circleback.notes, missed: notes.missed },
    };
  },
};
