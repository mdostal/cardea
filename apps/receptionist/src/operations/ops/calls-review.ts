// Operator reviews of finished calls and export to conversation fixtures (s7-call-review, D63).
// `calls.review` stores or updates a call's rating (`good` or `needs_work`), note and tags;
// `calls.reviews` lists and filters reviews; `calls.review.export` builds a placeholder-redacted
// conversation fixture and optionally writes it to a local file on this machine.
import { z } from 'zod';
import {
  CALL_REVIEW_RATINGS,
  CALL_REVIEW_TAGS,
  type CallReviewTag,
  type StoredCallReview,
} from '../../calls/records.js';
import { buildReviewFixture, writeReviewFixtureFile } from '../../calls/review-export.js';
import { untrusted } from '../../control/untrusted.js';
import { OperationError } from '../registry.js';
import { maySeeSensitive, type Operation } from '../types.js';
import { slugField } from './fields.js';
import { limitField, recordIdField } from './records.js';

const ratingSchema = z.enum(CALL_REVIEW_RATINGS);
const tagSchema = z.enum(CALL_REVIEW_TAGS);

const reviewOutput = z.strictObject({
  call_id: z.string(),
  rating: ratingSchema,
  note: z.string(),
  tags: z.array(tagSchema),
  reviewed_at: z.string(),
  updated_at: z.string(),
});

function formatReview(review: StoredCallReview) {
  return {
    call_id: review.callId,
    rating: review.rating,
    note: review.note,
    tags: [...review.tags],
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

// --- calls.review ------------------------------------------------------------------------------

const reviewInput = z.strictObject({
  slug: slugField,
  id: recordIdField,
  rating: ratingSchema,
  note: z.string().max(2000).optional(),
  tags: z.union([z.array(tagSchema), z.string().max(200)]).optional(),
});

const reviewResult = z.strictObject({
  review: reviewOutput,
});

export const callsReviewOperation: Operation<typeof reviewInput, typeof reviewResult> = {
  name: 'calls.review',
  description: 'Review a finished call as good or needs_work with an optional note and tags.',
  input: reviewInput,
  output: reviewResult,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, rating, note, tags }) {
    const records = await ctx.services.callRecords(ctx.home, slug);
    const saved = await records.reviewCall(id, {
      rating,
      note: note ?? '',
      tags: parseTags(tags),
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

const exportInput = z.strictObject({
  slug: slugField,
  id: recordIdField,
  to: z.string().min(1).max(4096).optional(),
  name: z.string().min(1).max(120).optional(),
});

const exportResult = z.strictObject({
  call_id: z.string(),
  file: z.string().nullable(),
  written: z.boolean(),
  fixture: untrusted(z.string(), { source: 'party' }),
});

export const callsReviewExportOperation: Operation<typeof exportInput, typeof exportResult> = {
  name: 'calls.review.export',
  description:
    'Export a reviewed call as a conversation fixture with placeholders. Without --to, returns a preview without writing a file.',
  input: exportInput,
  output: exportResult,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive', 'write'],
  mutates: true,
  async handler(ctx, { slug, id, to, name }) {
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
    const { text } = buildReviewFixture({
      call: found.call,
      turns: found.turns,
      review,
      ...(message !== undefined ? { message } : {}),
      ...(name !== undefined ? { name } : {}),
    });
    if (to !== undefined) {
      const file = await writeReviewFixtureFile(to, text);
      return { call_id: id, file, written: true, fixture: text };
    }
    return { call_id: id, file: null, written: false, fixture: text };
  },
};

export const CALLS_REVIEW_OPERATIONS = [
  callsReviewOperation,
  callsReviewsOperation,
  callsReviewExportOperation,
] as const;
