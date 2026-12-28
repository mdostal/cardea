// Operator reviews of finished calls and export to conversation fixtures (s7-call-review, D63).
// `calls.review` stores or updates a call's rating (`good` or `needs_work`), note, tags and, optionally, the
// person's own score of each scorecard area (s23-candidates: a score 20 or more from the judge's is a scoring
// correction "improve for others" may share, as a direction only);
// `calls.reviews` lists and filters reviews; `calls.review.export` builds a placeholder-redacted
// conversation fixture and optionally writes it to a local file on this machine. The fixture asserts
// the operator's expected outcome and reply texts and is replayed before it is returned (PANT-2790):
// a `needs_work` fixture must fail that replay, a `good` one must pass it.
import { z } from 'zod';
import { JUDGE_AREAS, type JudgeArea } from '../../calls/judge-facts.js';
import {
  CALL_REVIEW_RATINGS,
  CALL_REVIEW_TAGS,
  type CallReviewAreas,
  type CallReviewTag,
  type StoredCallReview,
} from '../../calls/records.js';
import { buildReviewFixture, ReviewExpectationError, writeReviewFixtureFile } from '../../calls/review-export.js';
import { replayReviewFixture } from '../../calls/review-replay.js';
import { untrusted } from '../../control/untrusted.js';
import { OperationError } from '../registry.js';
import { maySeeSensitive, type Operation } from '../types.js';
import { slugField } from './fields.js';
import { limitField, recordIdField } from './records.js';

const ratingSchema = z.enum(CALL_REVIEW_RATINGS);
const tagSchema = z.enum(CALL_REVIEW_TAGS);
const areaScore = z.number().int().min(0).max(100);
/** A score per scorecard area; an area not named here is refused. */
export const reviewAreasSchema = z.strictObject(
  Object.fromEntries(JUDGE_AREAS.map((area) => [area, areaScore.optional()])) as Record<
    JudgeArea,
    z.ZodOptional<typeof areaScore>
  >,
);

const reviewOutput = z.strictObject({
  call_id: z.string(),
  rating: ratingSchema,
  note: z.string(),
  tags: z.array(tagSchema),
  areas: reviewAreasSchema,
  reviewed_at: z.string(),
  updated_at: z.string(),
});

function formatReview(review: StoredCallReview) {
  return {
    call_id: review.callId,
    rating: review.rating,
    note: review.note,
    tags: [...review.tags],
    areas: { ...review.areas },
    reviewed_at: review.reviewedAt,
    updated_at: review.updatedAt,
  };
}

function parseTags(raw: readonly CallReviewTag[] | string | undefined): CallReviewTag[] {
  if (raw === undefined) return [];
  if (typeof raw !== 'string') return [...new Set(raw)];
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const out: CallReviewTag[] = [];
  for (const part of parts) {
    const parsed = tagSchema.safeParse(part);
    if (!parsed.success) {
      throw new OperationError(`Unknown review tag "${part}"; expected one of: ${CALL_REVIEW_TAGS.join(', ')}.`);
    }
    out.push(parsed.data);
  }
  return [...new Set(out)];
}

/** `manner=40,ending=90` from the command line, or the object the API and MCP send; undefined keeps what is kept. */
export function parseAreas(raw: CallReviewAreas | string | undefined): CallReviewAreas | undefined {
  if (raw === undefined || typeof raw !== 'string') return raw;
  const out: Partial<Record<JudgeArea, number>> = {};
  for (const part of raw.split(',').map((p) => p.trim())) {
    if (part.length === 0) continue;
    const [name = '', value = '', ...rest] = part.split('=').map((p) => p.trim());
    if (!(JUDGE_AREAS as readonly string[]).includes(name)) {
      throw new OperationError(`Unknown scorecard area "${name}"; expected one of: ${JUDGE_AREAS.join(', ')}.`);
    }
    const score = /^\d{1,3}$/.test(value) && rest.length === 0 ? Number(value) : Number.NaN;
    if (!(score >= 0 && score <= 100)) {
      throw new OperationError(`The score of ${name} must be a whole number from 0 to 100, as ${name}=60.`);
    }
    out[name as JudgeArea] = score;
  }
  return out;
}

// --- calls.review ------------------------------------------------------------------------------

const reviewInput = z.strictObject({
  slug: slugField,
  id: recordIdField,
  rating: ratingSchema,
  note: z.string().max(2000).optional(),
  tags: z.union([z.array(tagSchema), z.string().max(200)]).optional(),
  /** The person's own score per scorecard area; replaces the kept ones when given, `{}` clears them. */
  areas: z.union([reviewAreasSchema, z.string().max(400)]).optional(),
});

const reviewResult = z.strictObject({
  review: reviewOutput,
});

export const callsReviewOperation: Operation<typeof reviewInput, typeof reviewResult> = {
  name: 'calls.review',
  description:
    "Review a finished call as good or needs_work with an optional note, tags and the person's own score per scorecard area.",
  input: reviewInput,
  output: reviewResult,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, rating, note, tags, areas }) {
    const scores = parseAreas(areas);
    const records = await ctx.services.callRecords(ctx.home, slug);
    const saved = await records.reviewCall(id, {
      rating,
      note: note ?? '',
      tags: parseTags(tags),
      ...(scores !== undefined ? { areas: scores } : {}),
      at: new Date().toISOString(),
    });
    if (saved === undefined) {
      throw new OperationError(`There is no such call for receptionist ${slug}; run cardea calls list ${slug}.`);
    }
    return { review: formatReview(saved) };
  },
};

// --- calls.reviews -----------------------------------------------------------------------------

const reviewsInput = z.strictObject({
  slug: slugField,
  rating: ratingSchema.optional(),
  tag: tagSchema.optional(),
  limit: limitField,
});

const reviewsResult = z.strictObject({
  reviews: z.array(reviewOutput),
});

export const callsReviewsOperation: Operation<typeof reviewsInput, typeof reviewsResult> = {
  name: 'calls.reviews',
  description: 'List call reviews for a receptionist, optionally filtered by rating or tag.',
  input: reviewsInput,
  output: reviewsResult,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, rating, tag, limit }) {
    const records = await ctx.services.callRecords(ctx.home, slug);
    const rows = await records.listReviews({
      ...(rating !== undefined ? { rating } : {}),
      ...(tag !== undefined ? { tag } : {}),
      limit,
    });
    return { reviews: rows.map(formatReview) };
  },
};

// --- calls.review.export -----------------------------------------------------------------------

const replyTexts = z.union([z.array(z.string().min(1).max(200)).max(10), z.string().min(1).max(200)]).optional();

const exportInput = z.strictObject({
  slug: slugField,
  id: recordIdField,
  to: z.string().min(1).max(4096).optional(),
  name: z.string().min(1).max(120).optional(),
  expect_outcome: z.enum(['forwarded', 'message_taken', 'ended']).optional(),
  reply_contains: replyTexts,
  reply_excludes: replyTexts,
});

const exportResult = z.strictObject({
  call_id: z.string(),
  file: z.string().nullable(),
  written: z.boolean(),
  fixture: untrusted(z.string(), { source: 'party' }),
  replay: z.strictObject({
    met: z.boolean(),
    failures: z.array(z.string()),
  }),
});

function texts(raw: readonly string[] | string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  return typeof raw === 'string' ? [raw] : [...raw];
}

export const callsReviewExportOperation: Operation<typeof exportInput, typeof exportResult> = {
  name: 'calls.review.export',
  description:
    'Export a reviewed call as a conversation fixture with placeholders that asserts the expected outcome and reply texts; a needs_work call needs them and its fixture must fail until the behaviour changes. Without --to, returns a preview without writing a file.',
  input: exportInput,
  output: exportResult,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive', 'write'],
  mutates: true,
  async handler(ctx, { slug, id, to, name, expect_outcome, reply_contains, reply_excludes }) {
    if (!maySeeSensitive(ctx)) {
      throw new OperationError('calls.review.export needs the read_sensitive scope.');
    }
    const records = await ctx.services.callRecords(ctx.home, slug);
    const found = await records.getCall(id);
    if (found === undefined) {
      throw new OperationError(`There is no such call for receptionist ${slug}; run cardea calls list ${slug}.`);
    }
    const review = await records.getReview(id);
    if (review === undefined) {
      throw new OperationError(`Call ${id} has not been reviewed yet; run cardea calls review ${slug} ${id} first.`);
    }
    const message = found.call.messageId ? await records.getMessage(found.call.messageId) : undefined;
    const expectation = {
      ...(expect_outcome !== undefined ? { outcome: expect_outcome } : {}),
      ...(reply_contains !== undefined ? { replyContains: texts(reply_contains) } : {}),
      ...(reply_excludes !== undefined ? { replyExcludes: texts(reply_excludes) } : {}),
    };
    let built: ReturnType<typeof buildReviewFixture>;
    try {
      built = buildReviewFixture({
        call: found.call,
        turns: found.turns,
        review,
        expect: expectation,
        ...(message !== undefined ? { message } : {}),
        ...(name !== undefined ? { name } : {}),
      });
    } catch (error) {
      if (error instanceof ReviewExpectationError) throw new OperationError(error.message);
      throw error;
    }
    const { script, text } = built;
    // The fixture replays before anything is written: a needs_work fixture that already passes would
    // never catch the defect, and a good one that fails would break the suite it joins.
    const replay = await replayReviewFixture(script);
    if (review.rating === 'needs_work' && replay.met) {
      throw new OperationError(
        'The fixture passes against the reviewed call, so it would not catch what went wrong; change the expected outcome or reply texts.',
      );
    }
    if (review.rating === 'good' && !replay.met) {
      throw new OperationError(
        `The fixture fails against the call reviewed as good (${replay.failures.join('; ')}); change the expected outcome or reply texts.`,
      );
    }
    if (to !== undefined) {
      const file = await writeReviewFixtureFile(to, text);
      return { call_id: id, file, written: true, fixture: text, replay };
    }
    return { call_id: id, file: null, written: false, fixture: text, replay };
  },
};

export const CALLS_REVIEW_OPERATIONS = [
  callsReviewOperation,
  callsReviewsOperation,
  callsReviewExportOperation,
] as const;
