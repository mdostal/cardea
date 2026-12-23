// Test calls with a brief (PANT-3288). `meetings.test_call` books a call with a tester and writes the
// invitation: what is new, five to seven things to try with what should happen, the pass numbers, the last
// score and the length. It is refused while the readiness check fails or the rehearsal is below the bar,
// unless the operator goes ahead; an AI client over MCP cannot go ahead, and what it books is held.
// `meetings.test_call.result` marks each item from the call's transcript, next to its score, and
// `meetings.test_call.correct` is the operator's correction of one mark.
//
// A brief carries no word of a call and no address: the items are fixed text, the rest counts and scores,
// so none of its fields is outside text.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { JUDGE_AREAS, type JudgeArea, measureCall, readJudgeInput } from '../../calls/judge-facts.js';
import type { CallRecordsAccess } from '../../calls/records.js';
import { READY_PIECES } from '../../meetings/readiness.js';
import {
  type BookingHold,
  bookingHold,
  type BriefSnapshot,
  holdText,
  invitationNote,
  invitationText,
  markItems,
  newsSince,
  PASS_NUMBERS,
  passed,
  type Rehearsal,
  resultText,
  TEST_CALL_MARKS,
  type TestCallBrief,
  TRY_ITEM_IDS,
  tryListOf,
  weakOf,
} from '../../meetings/test-call.js';
import { changeTestCalls, listTestCalls } from '../../meetings/test-call-store.js';
import type { Slug } from '../../store/slug.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import { maySeeSensitive, type Operation, type OperationContext, surfaceOf } from '../types.js';
import { slugField } from './fields.js';
import { recordIdField } from './records.js';

/** Calls held with the receptionist from the operator's own machine: `cardea talk` and the local page. */
const REHEARSAL_CHANNELS: readonly string[] = ['channel.console', 'channel.local'];
/** How far back the last scored call and the last rehearsal are looked for. */
const LOOK_BACK = 100;

const count = z.number().int();
const area = z.enum(JUDGE_AREAS as [JudgeArea, ...JudgeArea[]]);
const weakField = z.array(z.strictObject({ area: z.union([area, z.literal('overall')]), score: count }));

const briefFields = {
  id: z.string(),
  created_at: z.string(),
  starts_at: z.string(),
  minutes: count,
  booking_id: z.string().nullable(),
  items: z.array(z.strictObject({ id: z.enum(TRY_ITEM_IDS), try: z.string(), expect: z.string() })),
  pass_numbers: z.array(z.string()),
  news: z.array(z.string()),
  last_score: count.nullable(),
  /** What the operator overruled to book it; null when it was ready. */
  went_ahead: z
    .strictObject({
      missing: z.array(z.enum(READY_PIECES)),
      no_rehearsal: z.boolean(),
      weak: weakField,
      floors: z.array(z.string()),
    })
    .nullable(),
  result: z
    .strictObject({
      call_id: z.string(),
      at: z.string(),
      score: count.nullable(),
      weak: weakField,
      /** True or false once the call is scored; null before. */
      passed: z.boolean().nullable(),
      marks: z.array(
        z.strictObject({
          item: z.enum(TRY_ITEM_IDS),
          mark: z.enum(TEST_CALL_MARKS),
          /** The number of the line that decided it; its words stay in the call. */
          turn: count.nullable(),
          by: z.enum(['transcript', 'operator']),
        }),
      ),
    })
    .nullable(),
};

const heldRow = (hold: BookingHold | null) =>
  hold === null
    ? null
    : {
        missing: hold.missing.map(({ piece }) => piece),
        no_rehearsal: hold.noRehearsal,
        weak: hold.weak,
        floors: hold.floors,
      };

const briefRow = (brief: TestCallBrief) => ({
  id: brief.id,
  created_at: brief.createdAt,
  starts_at: brief.startsAt,
  minutes: brief.minutes,
  booking_id: brief.bookingId,
  items: brief.items,
  pass_numbers: brief.passNumbers,
  news: brief.news,
  last_score: brief.lastScore,
  went_ahead: heldRow(brief.wentAhead),
  result:
    brief.result === null
      ? null
      : {
          call_id: brief.result.callId,
          at: brief.result.at,
          score: brief.result.score,
          weak: brief.result.weak,
          passed: passed(brief.result),
          marks: brief.result.marks,
        },
});

/** The score of the newest scored call, and of the newest rehearsal (or the one named). */
async function scoresOf(
  records: CallRecordsAccess,
  named: string | undefined,
): Promise<{ last: number | null; rehearsal: Rehearsal | undefined }> {
  let last: number | null = null;
  let rehearsal: Rehearsal | undefined;
  if (named !== undefined) {
    const found = await records.getCall(named);
    if (found === undefined) throw new OperationError(`There is no call ${named} to count as the rehearsal.`);
    const score = await records.getScore(named);
    if (score === undefined) {
      throw new OperationError(`Call ${named} is not scored yet; run cardea calls judge ${named} first.`);
    }
    rehearsal = { callId: named, score: score.result };
  }
  for (const call of await records.listCalls({ limit: LOOK_BACK })) {
    if (last !== null && rehearsal !== undefined) break;
    const score = await records.getScore(call.id);
    if (score === undefined) continue;
    last ??= score.result.score;
    if (rehearsal === undefined && REHEARSAL_CHANNELS.includes(call.channelId)) {
      rehearsal = { callId: call.id, score: score.result };
    }
  }
  return { last, rehearsal };
}

const isoTime = z.iso.datetime({ offset: true });

const bookInput = z.strictObject({
  slug: slugField,
  start: isoTime.describe('when the test call starts, an ISO 8601 time with its offset'),
  tester: z
    .strictObject({ name: z.string().trim().min(1).max(200), email: z.email().max(254) })
    .describe('who tries the receptionist out; invited to the call, never written into the brief'),
  minutes: z.number().int().min(5).max(60).default(15).describe('how long the call takes'),
  rehearsal: recordIdField.optional().describe('the scored call that counts as the rehearsal; default the newest'),
  go_ahead: z.boolean().default(false).describe('book it although it is not ready (the operator only)'),
});

const bookOutput = z.strictObject({
  brief: z.strictObject(briefFields),
  /** The invitation the tester reads before the call. */
  invitation: z.string(),
  booking_state: z.string(),
});

export const meetingsTestCallOperation: Operation<typeof bookInput, typeof bookOutput> = {
  name: 'meetings.test_call',
  description:
    'Book a test call with a tester and write its invitation: what is new, things to try with what should happen, the pass numbers, the last score and the length. Refused while the readiness check fails or the rehearsal is below the bar, unless the operator goes ahead; over MCP it cannot go ahead and the booking is held.',
  input: bookInput,
  output: bookOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, input) {
    const { slug, start, tester, minutes, go_ahead: goAhead } = input;
    const mcp = surfaceOf(ctx) === 'mcp';
    if (goAhead && mcp) {
      throw new RefusedOperationError('Only the operator can book a test call that is not ready, not an AI client.');
    }
    const booking = ctx.services.booking;
    const readinessOf = ctx.services.meetings?.readiness;
    if (booking === undefined || readinessOf === undefined) {
      throw new RefusedOperationError('Test calls are not available in this build.');
    }
    const readiness = await readinessOf(ctx.home, slug);
    const records = await ctx.services.callRecords(ctx.home, slug);
    const { last, rehearsal } = await scoresOf(records, input.rehearsal);
    const hold = bookingHold(readiness.missing, rehearsal);
    if (hold !== undefined && !goAhead) throw new RefusedOperationError(holdText(slug, hold));

    const entries = ((await (await ctx.services.publicKnowledge?.(ctx.home, slug))?.list?.()) ?? []).length;
    const items = tryListOf({
      answering: !readiness.missing.some(({ piece }) => piece === 'answering'),
      entries,
      books: readiness.books ?? false,
    });
    const snapshot: BriefSnapshot = {
      entries,
      missing: readiness.missing.map(({ piece }) => piece),
      rehearsal: rehearsal?.score.score ?? null,
      last,
    };
    const before = listTestCalls(ctx.home, slug)[0]?.snapshot;
    const brief: TestCallBrief = {
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      startsAt: start,
      minutes,
      bookingId: null,
      items,
      passNumbers: [...PASS_NUMBERS],
      news: newsSince(before, snapshot),
      lastScore: last,
      snapshot,
      wentAhead: hold ?? null,
      result: null,
    };
    const end = new Date(Date.parse(start) + minutes * 60_000).toISOString();
    const res = await booking.create(
      ctx.home,
      slug,
      { title: `Test call with ${slug}`, start, end, attendees: [tester], note: invitationNote(brief) },
      { holdOnly: mcp },
    );
    if (!res.ok) throw new RefusedOperationError(res.reason);
    brief.bookingId = res.booking.id;
    changeTestCalls(ctx.home, slug, (briefs) => ({ briefs: [brief, ...briefs], value: undefined }));
    return { brief: briefRow(brief), invitation: invitationText(slug, brief), booking_state: res.booking.state };
  },
};

/** The brief named, or the newest one without a result when none is. */
function pick(briefs: readonly TestCallBrief[], id: string | undefined, slug: Slug): TestCallBrief {
  const found = id === undefined ? (briefs.find((b) => b.result === null) ?? briefs[0]) : briefs.find((b) => b.id === id);
  if (found === undefined) {
    throw new OperationError(
      id === undefined
        ? `${slug} has no test call; book one with cardea meetings test-call ${slug}.`
        : `${slug} has no test call ${id}; run cardea meetings test-calls ${slug}.`,
    );
  }
  return found;
}

const resultOutput = z.strictObject({
  brief: z.strictObject(briefFields),
  /** What the tester is sent: each item's mark next to the score. */
  for_tester: z.string(),
});

const resultInput = z.strictObject({
  slug: slugField,
  call_id: recordIdField.describe('the call the tester made'),
  brief: recordIdField.optional().describe('the brief it was made for; default the newest without a result'),
});

export const meetingsTestCallResultOperation: Operation<typeof resultInput, typeof resultOutput> = {
  name: 'meetings.test_call.result',
  description:
    'Mark each thing to try of a test call passed, failed or not tried from the call it was, next to its score, and write what the tester is sent. Reads the transcript; requires read_sensitive.',
  input: resultInput,
  output: resultOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive', 'write'],
  mutates: true,
  async handler(ctx, { slug, call_id: callId, brief: briefId }) {
    if (!maySeeSensitive(ctx)) throw new OperationError('meetings.test_call.result needs the read_sensitive scope.');
    const brief = pick(listTestCalls(ctx.home, slug), briefId, slug);
    const records = await ctx.services.callRecords(ctx.home, slug);
    const found = await records.getCall(callId);
    if (found === undefined) {
      throw new OperationError(`There is no such call for receptionist ${slug}; run cardea calls list ${slug}.`);
    }
    const knowledge = (await (await ctx.services.publicKnowledge?.(ctx.home, slug))?.list?.()) ?? [];
    const call = await readJudgeInput(records, found, knowledge);
    const score = (await records.getScore(callId))?.result;
    const result = {
      callId,
      at: new Date().toISOString(),
      score: score?.score ?? null,
      weak: score === undefined ? [] : weakOf(score),
      marks: markItems(brief.items, call, measureCall(call)),
    };
    const kept = changeTestCalls(ctx.home, slug, (briefs) => {
      const next = briefs.map((b) => (b.id === brief.id ? { ...b, result } : b));
      return { briefs: next, value: next.find((b) => b.id === brief.id) };
    });
    if (kept === undefined) throw new OperationError('The test call was removed meanwhile; nothing was marked.');
    return { brief: briefRow(kept), for_tester: resultText(slug, kept) };
  },
};

const correctInput = z.strictObject({
  slug: slugField,
  brief: recordIdField.describe('the test call, from cardea meetings test-calls'),
  item: z.enum(TRY_ITEM_IDS).describe('the thing to try whose mark is wrong'),
  mark: z.enum(TEST_CALL_MARKS).describe('passed, failed or not_tried'),
});

export const meetingsTestCallCorrectOperation: Operation<typeof correctInput, typeof resultOutput> = {
  name: 'meetings.test_call.correct',
  description: "Correct the mark of one thing to try of a test call; it shows as the operator's.",
  input: correctInput,
  output: resultOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, brief: briefId, item, mark }) {
    const kept = changeTestCalls(ctx.home, slug, (briefs) => {
      const brief = pick(briefs, briefId, slug);
      if (brief.result === null) {
        throw new OperationError(`Test call ${briefId} has no result yet; run cardea meetings test-call-result first.`);
      }
      if (!brief.items.some(({ id }) => id === item)) {
        throw new OperationError(`Test call ${briefId} has no item ${item}.`);
      }
      const marks = brief.result.marks.map((one) =>
        one.item === item ? { ...one, mark, by: 'operator' as const } : one,
      );
      const next = { ...brief, result: { ...brief.result, marks } };
      return { briefs: briefs.map((b) => (b.id === brief.id ? next : b)), value: next };
    });
    return { brief: briefRow(kept), for_tester: resultText(slug, kept) };
  },
};

const listInput = z.strictObject({ slug: slugField });
const listOutput = z.strictObject({ test_calls: z.array(z.strictObject(briefFields)) });

export const meetingsTestCallsOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'meetings.test_calls',
  description: 'List the test calls of a receptionist, newest first, with their try lists and marks.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    return { test_calls: listTestCalls(ctx.home, slug).map(briefRow) };
  },
};

export const MEETINGS_TEST_CALL_OPERATIONS = [
  meetingsTestCallOperation,
  meetingsTestCallsOperation,
  meetingsTestCallResultOperation,
  meetingsTestCallCorrectOperation,
] as const;
