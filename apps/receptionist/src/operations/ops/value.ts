// The value rating operations (s21-value-rating, PANT-3402, D27): read the rating of a booking or a
// mail thread, with its reasons and their sources, and list the current ratings. Operator only
// (`read_sensitive`): a guest token never reads them. Fact names, notes, bands and red flags are fixed
// words from code; a guest's claims, the place a fact was found and a mail thread's id can come from
// outside, so the output marks them untrusted and the API and MCP return them in the `untrusted` envelope.
// A CRM's notes and refs (s21-crm-gigradar) are marked the same way; its rating is operator-only like the rest.
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import type { HomePath } from '../../home/resolve.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import type { Slug } from '../../store/slug.js';
import type { Store } from '../../store/sqlite.js';
import { currentRating, listRatings, ratingHistory, type StoredRating } from '../../value/store.js';
import {
  CRM_REFUSALS,
  RED_FLAG_NOTES,
  REQUEST_KINDS,
  VALUE_BANDS,
  VALUE_FACTS,
  VALUE_HOLDS,
  VALUE_ITEM_KINDS,
  VALUE_RED_FLAGS,
  VALUE_SOURCES,
} from '../../value/types.js';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';
import { callerText, limitField, recordIdField } from './records.js';
import { connectionField } from './threads.js';

const KINDS = [...REQUEST_KINDS, 'unknown'] as const;

const CRM_OUTCOMES = ['operator', 'together', 'assistant', 'decline_hold'] as const;
const REFUSALS = Object.keys(CRM_REFUSALS) as [keyof typeof CRM_REFUSALS, ...(keyof typeof CRM_REFUSALS)[]];

/** A CRM's suggestion (s21-crm-gigradar): checked values and fixed lines, with the CRM's own words as data. */
const crmOutput = () =>
  z
    .strictObject({
      rating: z.number().int().min(0).max(100),
      outcome: z.enum(CRM_OUTCOMES).nullable(),
      outcome_counts: z.boolean(),
      role: z.string().nullable(),
      assistant: z.string().nullable(),
      refused: z.array(z.strictObject({ refusal: z.enum(REFUSALS), note: z.string() })),
      notes: z.array(untrusted(z.string(), { source: 'party' })),
      refs: z.array(untrusted(z.string(), { source: 'party' })),
    })
    .nullable();

const ratingOutput = () =>
  z.strictObject({
    item: z.enum(VALUE_ITEM_KINDS),
    connection: z.string(),
    id: untrusted(z.string(), { source: 'party' }),
    version: z.number().int(),
    score: z.number().int().min(0).max(100),
    band: z.enum(VALUE_BANDS),
    thin: z.boolean(),
    hold: z.enum(VALUE_HOLDS).nullable(),
    kind: z.enum(KINDS),
    sources: z.array(z.enum(VALUE_SOURCES)),
    reasons: z.array(
      z.strictObject({
        fact: z.enum(VALUE_FACTS),
        source: z.enum(VALUE_SOURCES),
        points: z.number().int(),
        note: z.string(),
        kind: z.enum(KINDS).nullable(),
        level: z.string().nullable(),
        found_in: callerText(),
        crm: crmOutput(),
      }),
    ),
    claims: z.array(z.strictObject({ source: z.enum(VALUE_SOURCES), points: z.literal(0), text: callerText() })),
    red_flags: z.array(z.strictObject({ flag: z.enum(VALUE_RED_FLAGS), note: z.string() })),
    rated_at: z.string(),
  });

type RatingOut = z.infer<ReturnType<typeof ratingOutput>>;

function present(r: StoredRating): RatingOut {
  return {
    item: r.item.kind,
    connection: r.item.channel,
    id: r.item.id,
    version: r.version,
    score: r.score,
    band: r.band,
    thin: r.thin,
    hold: r.hold,
    kind: r.kind,
    sources: r.sources,
    reasons: r.reasons.map((x) => ({
      fact: x.fact,
      source: x.source,
      points: x.points,
      note: x.note,
      kind: x.kind ?? null,
      level: x.level ?? null,
      found_in: x.ref,
      crm:
        x.crm === undefined
          ? null
          : {
              rating: x.crm.rating,
              outcome: x.crm.outcome,
              outcome_counts: x.crm.outcomeCounts,
              role: x.crm.role,
              assistant: x.crm.assistant,
              refused: x.crm.refused.map((refusal) => ({ refusal, note: CRM_REFUSALS[refusal] })),
              notes: x.crm.notes,
              refs: x.crm.refs,
            },
    })),
    claims: r.claims.map((c) => ({ source: c.source, points: 0, text: c.text })),
    red_flags: r.redFlags.map((flag) => ({ flag, note: RED_FLAG_NOTES[flag] })),
    rated_at: r.ratedAt,
  };
}

async function withStore<T>(home: HomePath, slug: Slug, fn: (store: Store) => Promise<T>): Promise<T> {
  const file = await openReceptionistFile(home, slug);
  try {
    return await fn(file.store);
  } finally {
    await file.close();
  }
}

const getInput = z.strictObject({
  slug: slugField,
  item: z.enum(VALUE_ITEM_KINDS),
  id: recordIdField,
  connection: connectionField.optional(),
  history: z.boolean().default(false),
});
const getOutput = z.strictObject({ rating: ratingOutput(), history: z.array(ratingOutput()) });

export const valueRatingGetOperation: Operation<typeof getInput, typeof getOutput> = {
  name: 'value.rating.get',
  description:
    'Show the value rating of one booking or mail thread (the connection defaults to channel.gmail for a thread): the number, its band, every reason with its source, claims (0 points) and red flags. With history, every earlier rating too, newest first.',
  input: getInput,
  output: getOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, item, id, connection, history }) {
    const ref = { kind: item, channel: item === 'thread' ? (connection ?? 'channel.gmail') : '', id };
    const found = await withStore(ctx.home, slug, async (store) =>
      history ? ratingHistory(store, ref) : [await currentRating(store, ref)].filter((r) => r !== null),
    );
    const [current, ...earlier] = found;
    if (!current)
      throw new OperationError(
        `There is no value rating of ${item} ${id} for receptionist ${slug} yet; run cardea value list ${slug}.`,
      );
    return { rating: present(current), history: earlier.map(present) };
  },
};

const listInput = z.strictObject({
  slug: slugField,
  item: z.enum(VALUE_ITEM_KINDS).optional(),
  band: z.enum(VALUE_BANDS).optional(),
  limit: limitField,
});
const listOutput = z.strictObject({ ratings: z.array(ratingOutput()) });

export const valueRatingsListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'value.ratings.list',
  description: 'List the current value rating of each booking and mail thread, newest rated first.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, item, band, limit }) {
    const ratings = await withStore(ctx.home, slug, (store) => listRatings(store, { kind: item, band, limit }));
    return { ratings: ratings.map(present) };
  },
};

export const VALUE_OPERATIONS = [valueRatingGetOperation, valueRatingsListOperation] as const;
