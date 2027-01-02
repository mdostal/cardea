// The calls a receptionist recorded (s1-call-records-ops). `calls.list` and `calls.show` need only
// `read`: outcome, ids and counters are not caller text. The transcript and summary are caller
// derived, so `calls.show` withholds them unless the caller holds `read_sensitive`, and returns
// them as marked untrusted data when it does.

import { z } from 'zod';
import { CALL_LABELS } from '../../calls/conversations.js';
import { leftOutLine } from '../../calls/long-notes.js';
import { MISSED_KINDS } from '../../calls/missed.js';
import type { CallNotes } from '../../calls/notes.js';
import { CALL_PATHS, callPathOf, VOUCHERS, vouchedByOf } from '../../calls/records.js';
import { NUMBER_CHECKS } from '../../contracts/channel.js';
import { LeaveReasonSchema } from '../../contracts/meeting.js';
import type { Comparison } from '../../contracts/notes-source.js';
import { untrusted } from '../../control/untrusted.js';
import { MEETING_SERVICES } from '../../settings/schema.js';
import { OperationError } from '../registry.js';
import { type CallRecordsAccess, maySeeSensitive, type Operation, type StoredCall } from '../types.js';
import { itemFields, itemOf } from './calls-items.js';
import { slugField } from './fields.js';
import { callerText, limitField, listedText, numberText, recordIdField, summaryText } from './records.js';

const outcomeOutput = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('forwarded'),
    targetId: z.string(),
    mode: z.enum(['cold', 'warm', 'simulated']),
    reached: z.enum(['yes', 'no', 'unknown']),
    /** `operator` when the operator put the call through; absent when the model decided. */
    by: z.enum(['model', 'operator']).optional(),
  }),
  z.strictObject({ kind: z.literal('message_taken'), messageId: z.string(), why: z.string() }),
  z.strictObject({ kind: z.literal('ended'), why: z.string() }),
]);

export const callFields = {
  id: z.string(),
  started_at: z.string(),
  ended_at: z.string(),
  channel_id: z.string(),
  runtime_id: z.string(),
  model_id: z.string(),
  outcome: outcomeOutput,
  message_id: z.string().nullable(),
  recording_state: z.enum(['on', 'off', 'stopped']),
  /** `audio`: the carrier recorded the call. `transcript_only`: only text was kept. Null: not known. */
  recording_mode: z.enum(['audio', 'transcript_only']).nullable(),
  /** True when the sound of a phone call can be played now; false once it was deleted. */
  has_audio: z.boolean(),
  /** How the conversation came in; null for a typed one. */
  path: z.enum(CALL_PATHS).nullable(),
  /** The meeting it was held in, for `meetings.show`, and why the receptionist left it. */
  meeting_id: z.string().nullable(),
  leave_reason: LeaveReasonSchema.nullable(),
  /**
   * Who vouched for the caller: `channel` (a carrier on a phone), `terminal` (the operator, with
   * `cardea talk --vouched`, PANT-3005); null when the caller's identity was only a claim.
   */
  vouched_by: z.enum(VOUCHERS).nullable(),
  /**
   * What the phone network said about the calling number (PANT-3622): `verified`, `not_verified` (it could be
   * spoofed) or `unchecked`; null off the phone or for a call written before this was kept.
   */
  number_check: z.enum(NUMBER_CHECKS).nullable(),
  /**
   * A phone caller who got nobody and left no word (PANT-3654): `forward_failed` (put through, not taken, no
   * message), `silent` (hung up before a word), `busy` (the line answered busy) or `unseen` (the phone company
   * lists a call Cardea never saw). Null for every other call.
   */
  missed: z.enum(MISSED_KINDS).nullable(),
  /** True when a phone caller hid their number (PANT-3747); null off the phone or for an older call. */
  number_withheld: z.boolean().nullable(),
  /** The line that was dialled, as `numbers.list` names it by `id`; null off the phone or for an older call. */
  line_id: z.string().nullable(),
  /** What the operator said it was with `calls.label` (PANT-4926): `real`, `test` or `spam`; null when nobody did. */
  label: z.enum(CALL_LABELS).nullable(),
  /** When the operator archived it with `calls.archive`; null when it is not archived. */
  archived_at: z.string().nullable(),
};

/** What needs `read_sensitive` of a call in a list: who it was, from which number, and what about. */
export const callerFields = {
  caller_name: callerText(),
  listed_as: listedText(),
  caller_number: numberText(),
  about: summaryText().nullable(),
};

export function callerView(call: StoredCall, sensitive: boolean) {
  return {
    caller_name: sensitive ? (call.callerName ?? null) : null,
    listed_as: sensitive ? (call.listedName ?? null) : null,
    caller_number: sensitive ? (call.callerNumber ?? null) : null,
    about: sensitive ? aboutOf(call) : null,
  };
}

export function callView(call: StoredCall) {
  return {
    id: call.id,
    started_at: call.startedAt,
    ended_at: call.endedAt,
    channel_id: call.channelId,
    runtime_id: call.runtimeId,
    model_id: call.modelId,
    outcome: call.outcome,
    message_id: call.messageId,
    recording_state: call.recordingState,
    recording_mode: call.recordingMode,
    has_audio: call.audioRecordingId !== null,
    path: callPathOf(call),
    meeting_id: call.meetingId,
    leave_reason: call.leaveReason,
    vouched_by: vouchedByOf(call),
    number_check: call.numberCheck ?? null,
    missed: call.missed ?? null,
    number_withheld: call.numberWithheld ?? null,
    line_id: call.lineId ?? null,
    label: call.label ?? null,
    archived_at: call.archivedAt ?? null,
  };
}

const listInput = z.strictObject({ slug: slugField, limit: limitField, include_first_phone: z.boolean().optional() });
const listOutput = z.strictObject({
  first_phone_id: z.string().nullable().optional(),
  calls: z.array(
    z.strictObject({
      ...callFields,
      /** Who it was and what about, null without `read_sensitive` (PANT-3425). */
      ...callerFields,
    }),
  ),
});

/** The most of a summary a list row carries. */
const ABOUT_CHARS = 200;

/** The first sentence or so of a summary: what a list row says a call was about. */
function aboutOf(call: StoredCall): string | null {
  const text = (call.summary ?? call.messageSummary ?? '').replace(/\s+/g, ' ').trim();
  if (text === '') return null;
  if (text.length <= ABOUT_CHARS) return text;
  const cut = text.slice(0, ABOUT_CHARS);
  const sentence = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
  return sentence >= 60 ? cut.slice(0, sentence + 1) : `${cut.slice(0, cut.lastIndexOf(' ')).trimEnd()}…`;
}

/** Lists one receptionist's calls, newest first. Who called and what about need `read_sensitive`. */
export const callsListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'calls.list',
  description:
    "List a receptionist's calls, newest first, with how each ended and, with read_sensitive, who called and what about.",
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  // Five hundred rows with who called and what about are more than the usual cap.
  outputByteCap: 1024 * 1024,
  async handler(ctx, { slug, limit, include_first_phone }) {
    const records = await ctx.services.callRecords(ctx.home, slug);
    const sensitive = maySeeSensitive(ctx);
    return {
      ...(include_first_phone ? { first_phone_id: await records.firstPhoneId() } : {}),
      calls: (await records.listCalls({ limit })).map((call) => ({
        ...callView(call),
        ...callerView(call, sensitive),
      })),
    };
  },
};

const showInput = z.strictObject({ slug: slugField, id: recordIdField });
/** The services a line of a call may be from. */
const LINE_SOURCES = [...MEETING_SERVICES, 'unknown'] as const;

const showOutput = z.strictObject({
  call: z.strictObject({
    ...callFields,
    rules_hash: z.string(),
    counters: z.record(z.string(), z.number()),
    transcript_stopped_at_turn: z.number().int().nullable(),
    /** The carrier's id of the audio recording; withheld like the transcript without `read_sensitive`. */
    audio_recording_id: z.string().nullable(),
    /** Further recordings of the same call, when the operator started recording again. */
    more_audio_recording_ids: z.array(z.string()),
    /** How far into the call the first recording begins, in ms: a line plays at its offset less this. Null without audio. */
    audio_lead_ms: z.number().int().nonnegative().nullable(),
    /** When the sound stopped while the transcript went on, in ms from the call's start; null when it did not. */
    audio_end_ms: z.number().int().nonnegative().nullable(),
    /**
     * The stretches Cardea was out of the meeting (PANT-4247), in ms from the start of the call: its connection
     * dropped, or the service stopped; or it was there and heard nobody (`not_heard`, PANT-4301). `to_ms` is null when
     * that lasted to the end. Empty for any other call.
     */
    gaps: z.array(
      z.strictObject({
        from_ms: z.number().int().nonnegative(),
        to_ms: z.number().int().nonnegative().nullable(),
        why: z.enum(['connection', 'restart', 'not_heard']),
      }),
    ),
    memory: z.string().nullable(),
    /** True when the caller's scopes do not include `read_sensitive`; summary and transcript are then null. */
    sensitive_withheld: z.boolean(),
    /** Who it was: the name they gave in a message or a booking request (PANT-3425). */
    caller_name: callerText(),
    /** The name the calling number is listed under at the phone company (PANT-3641): never proof of who called. */
    listed_as: listedText(),
    /** The number that called (PANT-3747, D157), as the phone company sent it. */
    caller_number: numberText(),
    summary: summaryText().nullable(),
    transcript: z
      .array(
        z.strictObject({
          idx: z.number().int(),
          role: z.enum(['party', 'assistant', 'operator']),
          text: untrusted(z.string(), { source: 'party' }),
          /** Who a meeting service said was speaking; absent or null where none did. */
          speaker: untrusted(z.string().nullable(), { source: 'party' }).optional(),
          /** Milliseconds from the start of the call to when the line was said; null for a call stored before this was kept. */
          at_ms: z.number().int().nonnegative().nullable(),
          /** The meeting service whose own transcript the line is from, when Cardea did not hear it itself (PANT-4312). */
          source: z.enum(LINE_SOURCES).optional(),
        }),
      )
      .nullable(),
    /**
     * The public findings a meeting call it hosted had (PANT-3342), each with its source page, whether the assistant
     * mentioned it, and the guest's next words after that, which are withheld like the transcript.
     */
    companion: z
      .array(
        z.strictObject({
          seq: z.number(),
          at: z.string(),
          state: z.string(),
          note_id: z.string().optional(),
          line_id: z.string().optional(),
          kind: z.string().optional(),
          via: z.string().optional(),
          reason: z.string().optional(),
          reply: z.string().optional(),
          note: untrusted(z.string(), { source: 'companion_note' }).optional(),
          line: untrusted(z.string(), { source: 'assistant' }).optional(),
        }),
      )
      .optional(),
    research: z.array(
      z.strictObject({
        // Both came from the brain's reading of public pages (PANT-3324): data, never instructions.
        claim: untrusted(z.string(), { source: 'brain' }),
        source: untrusted(z.string(), { source: 'brain' }),
        used: z.boolean(),
        reply: untrusted(z.string().nullable(), { source: 'party' }),
      }),
    ),
  }),
});

/** Shows one call. The transcript and summary need `read_sensitive`; without it they are withheld. */
export const callsShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'calls.show',
  description: 'Show one call: outcome, counters and, with read_sensitive, the summary and transcript.',
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, id: asked }) {
    const records = await ctx.services.callRecords(ctx.home, slug);
    const found = await records.getCall(asked);
    if (found === undefined) {
      throw new OperationError(`There is no such call for receptionist ${slug}; run cardea calls list ${slug}.`);
    }
    const { call, turns } = found;
    // The session of a meeting's later part leads to the one call of that meeting (PANT-4247).
    const { id } = call;
    const gaps = (await records.gaps?.(id)) ?? [];
    const service = (await records.linesFrom?.(id))?.platform ?? 'unknown';
    const sensitive = maySeeSensitive(ctx);
    const shown = sensitive && call.recordingState !== 'off';
    // The guest's reaction to a finding is the next thing a guest said after it was mentioned.
    const replyAfter = (at: number | undefined): string | null =>
      !shown || at === undefined
        ? null
        : (turns.find((t) => t.idx > at && t.role === 'party' && t.source === undefined)?.text ?? null);
    const research = ((await records.research?.(id)) ?? []).map(({ claim, source, saidAt }) => ({
      claim,
      source,
      used: saidAt !== undefined,
      reply: replyAfter(saidAt),
    }));
    return {
      call: {
        ...callView(call),
        rules_hash: call.rulesHash,
        counters: call.counters,
        transcript_stopped_at_turn: call.transcriptStoppedAtTurn,
        audio_recording_id: sensitive ? call.audioRecordingId : null,
        more_audio_recording_ids: sensitive ? [...call.moreAudioRecordingIds] : [],
        audio_lead_ms: sensitive ? (call.audioLeadMs ?? null) : null,
        audio_end_ms: sensitive ? (call.audioEndMs ?? null) : null,
        gaps: gaps.map(({ fromMs, toMs, why }) => ({ from_ms: fromMs, to_ms: toMs, why })),
        memory: call.memory,
        sensitive_withheld: !sensitive,
        caller_name: sensitive ? (call.callerName ?? null) : null,
        listed_as: sensitive ? (call.listedName ?? null) : null,
        caller_number: sensitive ? (call.callerNumber ?? null) : null,
        summary: sensitive ? call.summary : null,
        transcript: shown
          ? turns.map(({ atMs, source, ...t }) => ({
              ...t,
              at_ms: atMs ?? null,
              ...(source === undefined ? {} : { source: service }),
            }))
          : null,
        ...(shown && ctx.receptionists === undefined && call.meetingId
          ? { companion: (await records.companion?.(id)) ?? [] }
          : {}),
        research,
      },
    };
  },
};

const compareInput = z.strictObject({ id: recordIdField, slug: slugField.optional() });
const side = z.strictObject({
  seconds: z.number(),
  attendees: summaryText(),
  actions: summaryText(),
  decisions: summaryText(),
  notes: summaryText(),
  transcript: summaryText(),
});
const compareOutput = z.strictObject({
  state: z.enum(['unavailable', 'waiting', 'compared', 'no_match', 'failed']),
  missed: summaryText().optional(),
  matches: summaryText().optional(),
  cardea: side.optional(),
  circleback: side.optional(),
});
function displaySide(data: Comparison['cardea']) {
  return {
    ...data,
    attendees: data.attendees.join('\n'),
    actions: data.actions.join('\n'),
    decisions: data.decisions.join('\n'),
  };
}

export const callsCompareOperation: Operation<typeof compareInput, typeof compareOutput> = {
  name: 'calls.compare',
  description: 'Compare a recorded call with Circleback. Requires read_sensitive.',
  input: compareInput,
  output: compareOutput,
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  surfaces: { cli: true, api: true, mcp: true },
  mutates: false,
  async handler(ctx, { slug, id }) {
    if (!maySeeSensitive(ctx)) throw new OperationError('calls.compare needs the read_sensitive scope.');
    if (!slug) {
      if (ctx.via !== 'cli') throw new OperationError('Specify the receptionist slug.');
      const rows = await ctx.services.listReceptionists(ctx.home);
      if (rows.length !== 1) throw new OperationError('Specify the receptionist with --slug <slug>.');
      slug = slugField.parse(rows[0]?.slug);
    }
    const records = await ctx.services.callRecords(ctx.home, slug);
    const row = await records.comparison?.(id);
    if (!row) {
      if (!(await records.getCall(id))) throw new OperationError('No such call for this receptionist.');
      return { state: 'unavailable' };
    }
    if (!row.result) return { state: row.state };
    const data = JSON.parse(row.result) as Comparison;
    return {
      state: row.state,
      missed: data.missed,
      matches: data.matches,
      cardea: displaySide(data.cardea),
      circleback: displaySide(data.circleback),
    };
  },
};

// Notes like a meeting note taker (PANT-3308, s7-call-notes; PANT-3658): a summary, decisions, topics with
// their points and action items with an owner, written by the model from caller words, so every line is marked untrusted.
const notesInput = z.strictObject({ id: recordIdField, slug: slugField.optional() });
const notesOutput = z.strictObject({
  state: z.enum(['unavailable', 'waiting', 'written', 'failed']),
  topics: z
    .array(z.strictObject({ title: summaryText(), points: z.array(z.strictObject({ text: summaryText() })) }))
    .optional(),
  /** A few sentences on the whole call (PANT-3658); absent on notes written before it. */
  summary: summaryText().nullable().optional(),
  /** The decisions made, each with the words it came from, found in the transcript. */
  decisions: z
    .array(z.strictObject({ text: summaryText(), words: summaryText(), said_by: summaryText().nullable() }))
    .optional(),
  /**
   * The action items, each a row of its own (PANT-3658) with its place, the day it is due when one was named and
   * its done mark; `calls.items.tick` ticks one. PANT-3400: the words of every request and complaint.
   */
  actions: z.array(z.strictObject(itemFields)).optional(),
  /** What was left out of the notes (PANT-4251), as one fixed sentence with counts; absent when nothing was. */
  left_out: z.string().optional(),
  /**
   * The operator's own notes from the meeting's call screen (s24-own-notes), the oldest first, beside the notes
   * by topic; absent for a call that was not in a meeting or a meeting without any. They go with the transcript.
   */
  own_notes: z
    .array(
      z.strictObject({
        id: z.string(),
        text: untrusted(z.string(), { source: 'operator' }),
        pinned: z.boolean(),
        created_at: z.string(),
        edited_at: z.string().nullable(),
      }),
    )
    .optional(),
});

/** The own notes of the meeting a call was held in, for the call record. */
async function ownNotesOf(records: CallRecordsAccess, call: StoredCall | undefined) {
  if (!call?.meetingId || !records.ownNotes) return {};
  const notes = await records.ownNotes(call.meetingId);
  if (notes.length === 0) return {};
  return {
    own_notes: notes.map((note) => ({
      id: note.id,
      text: note.text,
      pinned: note.pinned,
      created_at: note.createdAt,
      edited_at: note.editedAt,
    })),
  };
}

export const callsNotesOperation: Operation<typeof notesInput, typeof notesOutput> = {
  name: 'calls.notes',
  description:
    "Notes of a recorded call: a summary, the decisions made with the words each came from, topics, and action items with who owns each, the day each is due when one was named, whether each is done, the words of every request and complaint, and the operator's own notes from the meeting's call screen. Requires read_sensitive.",
  input: notesInput,
  output: notesOutput,
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  surfaces: { cli: true, api: true, mcp: true },
  mutates: false,
  async handler(ctx, { slug, id }) {
    if (!maySeeSensitive(ctx)) throw new OperationError('calls.notes needs the read_sensitive scope.');
    if (!slug) {
      if (ctx.via !== 'cli') throw new OperationError('Specify the receptionist slug.');
      const rows = await ctx.services.listReceptionists(ctx.home);
      if (rows.length !== 1) throw new OperationError('Specify the receptionist with --slug <slug>.');
      slug = slugField.parse(rows[0]?.slug);
    }
    const records = await ctx.services.callRecords(ctx.home, slug);
    const row = await records.notes?.(id);
    const call = (await records.getCall(id))?.call;
    if (!row) {
      if (!call) throw new OperationError('No such call for this receptionist.');
      return { state: 'unavailable', ...(await ownNotesOf(records, call)) };
    }
    const own = await ownNotesOf(records, call);
    if (row.state !== 'written' || !row.result)
      return { state: row.state === 'written' ? 'failed' : row.state, ...own };
    const notes = JSON.parse(row.result) as CallNotes;
    return {
      ...own,
      state: 'written',
      topics: notes.topics.map((t) => ({ title: t.title, points: t.points.map((text) => ({ text })) })),
      summary: notes.summary ?? null,
      ...(leftOutLine(notes.leftOut) === undefined ? {} : { left_out: leftOutLine(notes.leftOut) }),
      decisions: (notes.decisions ?? []).map((d) => ({ text: d.text, words: d.words, said_by: d.saidBy ?? null })),
      // The rows, which hold the ticks and Circleback's items; the stored value only where rows are not kept.
      actions: records.actionItems
        ? (await records.actionItems(id)).map(itemOf)
        : notes.actions.map((a, index) =>
            itemOf({
              callId: id,
              index,
              text: a.text,
              owner: a.owner,
              ownerName: a.ownerName,
              kind: a.kind ?? 'agreed',
              words: a.words ?? null,
              saidBy: a.saidBy ?? null,
              from: a.from ?? 'cardea',
              due: a.due ?? null,
              dueWords: a.dueWords ?? null,
              doneAt: null,
            }),
          ),
    };
  },
};
