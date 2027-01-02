// Calls and messages in a receptionist's own SQLite file (s1-call-records-ops, D35, D10).
// Every call is written once, at call end, in ONE transaction: the call row, its turns, the
// message taken (if any) and the `call_recorded` audit row. Of a phone call nothing is written while it
// is live, so the audio path never waits on the disk. A meeting's words are also written aside while it runs
// (meetings/live-transcript.ts); this transaction takes them away again. A conversation that goes on with
// an earlier one of the same meeting is added to that one's call (continue-call.ts). Only
// `messages.read_at` changes afterwards.
// Caller-derived columns are untrusted data; this module stores and returns them as text and
// never interprets them.

import type { PublicClaim } from '../booking/brief.js';
import { callerNumberOf, type StoredEnds } from '../contracts/caller-number.js';
import {
  type CallMemoryNote,
  type CallOutcome,
  type LeaveReason,
  type MessageRecord,
  type MessageStorePort,
  NUMBER_CHECKS,
  type NumberCheck,
  type OutcomeSink,
} from '../contracts/index.js';
import { listedNameOf } from '../contracts/listed-name.js';
import type { ComparisonRow } from '../contracts/notes-source.js';
import { createSqliteEventStore } from '../events/sqlite-event-store.js';
import type { CompanionEvent } from '../events/types.js';
import { type AuditActor, writeAudit } from '../log/audit.js';
import { readCompanion, writeCompanion } from '../meetings/companion/record.js';
import { findingUses } from '../meetings/findings.js';
import { createScreenNoteStore } from '../screen/notes.js';
import type { ReceptionistStore, ReceptionistStores } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import { listAllItems, listItems, tickItem } from './action-items.js';
import { CALL_SELECT, type CallRow, toStoredCall } from './call-row.js';
import { type Continued, continueCall } from './continue-call.js';
import { callerDetails, conversationPage, countConversations, findRecord, listCallers } from './conversations.js';
import { findSaid } from './find.js';
import { type GapWhy, listGaps, openGap, stillUnheard, type Unheard, writeUnheard } from './gaps.js';
import { readCallTimes, readFigures, readFirstAt } from './insights.js';
import type { CallScore } from './judge.js';
import { changeLabel } from './labels.js';
import type { MissedKind } from './missed.js';
import { listPeople } from './people.js';
import type { CallRecord, CallRecordPort } from './ports.js';
import type {
  CallNotesRow,
  CallRecordsAccess,
  CallReviewAreas,
  CallReviewRating,
  CallReviewTag,
  StoredCall,
  StoredCallReview,
  StoredMessage,
  StoredTurn,
} from './records.js';
import { placed, sourceOf, TRANSCRIPT_CHANNEL } from './sourced.js';
import { listUsage } from './usage.js';

/** What the call host knows about a call besides its outcome; gathered in memory while it runs. */
export interface CallFacts {
  startedAt: string;
  channelId: string;
  runtimeId: string;
  modelId: string;
  rulesHash: string;
  counters: Record<string, number>;
  /** `off`: no transcript is kept. `stopped`: kept up to `transcriptStoppedAtTurn` only. */
  recordingState: 'on' | 'off' | 'stopped';
  transcriptStoppedAtTurn?: number;
  /** How the call was recorded (s1-recording-minimum): carrier audio, or a transcript only. */
  recordingMode?: 'audio' | 'transcript_only';
  /** The carrier's id of the audio recording, when one was started. An id, never audio or an address. */
  audioRecordingId?: string;
  /** The ids of further recordings of the same call, one for each time the operator started it again. */
  moreAudioRecordingIds?: readonly string[];
  /** How long after the call started the first audio recording began, in ms; set when it starts. */
  audioLeadMs?: number;
  /** When the sound stopped before the transcript did, in ms from the call's start (PANT-4250). */
  audioEndMs?: number;
  /** Somebody had said "stop recording" before this conversation began (PANT-4247): it kept nothing from the start. */
  beganStopped?: boolean;
  /**
   * The meeting the conversation was held in, why the receptionist left it, and the public findings read for it
   * (PANT-3342), if any.
   */
  meeting?: {
    id: string;
    leaveReason: LeaveReason;
    companion?: readonly CompanionEvent[];
    research?: readonly PublicClaim[];
    /** The call of the same meeting this conversation goes on with (PANT-4247): it is added to that one. */
    continues?: string;
    /** Why Cardea was out of the meeting from here on, when it left as `lost`; a dropped connection by default. */
    gap?: GapWhy;
    /** The stretches in which it was there and heard nobody (PANT-4301); one still open covers the time after it left. */
    unheard?: readonly Unheard[];
  };
  /**
   * Which assistant answered and how it was picked (PANT-3359), with the contact the pick was kept for; the
   * pick is closed when the call is recorded, so that person's next call is a new one.
   */
  assistant?: { assistant: string; from: 'default' | 'requested' | 'mix' | 'returning'; contactId: string };
  /** The contact a greeting was picked for (PANT-3657), absent for the usual first words; the pick closes the same way. */
  greetedContact?: string;
  turns: readonly StoredTurn[];
}

/** A turn's offset as it is stored: a whole, non-negative number of milliseconds, or null. */
function turnTime(atMs: number | undefined): number | null {
  return atMs !== undefined && Number.isFinite(atMs) && atMs >= 0 ? Math.round(atMs) : null;
}

/** A carrier recording id as it is stored: an id, never free text. */
const RECORDING_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** One whole call as written at call end. */
export interface CallWrite {
  callId: string;
  contactId: string;
  callerAssurance?: 'claimed' | 'carrier_attested' | 'verified';
  /** What the phone network said about the calling number (PANT-3622); absent off the phone. */
  numberCheck?: NumberCheck;
  /** The name the calling number is listed under (PANT-3641): outside text; absent when none was sent. */
  listedName?: string;
  /** The caller's number and the dialled line (PANT-3747, D157); absent off the phone. */
  ends?: StoredEnds;
  outcome: CallOutcome;
  endedAt: string;
  facts: CallFacts;
  message?: MessageRecord;
  summary?: string;
  memory?: CallMemoryNote;
}

/**
 * Extra writes that join a call's end-of-call transaction, after its message and before its audit
 * row: the call's conversation events (ui-event-store-ops). A throw rolls the whole call back.
 * `continued` says which call the conversation `callId` was added to, when it is not one of its own.
 */
export type InCallTransaction = (tx: Store, callId: string, continued?: Continued) => Promise<void>;

/** Facts for a call the host did not describe (a bare `CallRecordPort.save`). */
export const UNKNOWN_CALL_FACTS: CallFacts = Object.freeze({
  startedAt: '',
  channelId: 'unknown',
  runtimeId: 'unknown',
  modelId: 'unknown',
  rulesHash: 'unknown',
  counters: {},
  recordingState: 'off',
  turns: [],
});

/** The turns a call may keep: none when recording is off, only those before the stop when stopped. */
export function keptTurns(facts: CallFacts): StoredTurn[] {
  if (facts.recordingState === 'off') return [];
  const stop = facts.recordingState === 'stopped' ? (facts.transcriptStoppedAtTurn ?? 0) : Number.POSITIVE_INFINITY;
  return facts.turns.filter((turn) => turn.idx < stop);
}

async function insertMessage(tx: Store, message: MessageRecord, callId: string | null): Promise<void> {
  await tx.run(
    `insert into messages (id, call_id, contact_id, caller_name, callback_number, reason, note, summary,
       summary_provenance, created_at, read_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      message.id,
      callId,
      message.contactId,
      message.callerName ?? null,
      message.callbackNumber ?? null,
      message.reason ?? null,
      message.note ?? null,
      message.summary,
      'summary',
      message.createdAt,
      message.readAt ?? null,
    ],
  );
}

/** Columns of migration 0077: the number checked again here, so nothing but a number is ever stored in it. */
async function writeEnds(tx: Store, callId: string, ends: StoredEnds): Promise<void> {
  const from = callerNumberOf(ends.from);
  await tx.run('update calls set caller_number = ?, number_withheld = ?, line_id = ? where id = ?', [
    from,
    Number(from === null),
    ends.line ?? null,
    callId,
  ]);
}

/**
 * Writes one call in a single transaction: call, kept turns, message (linked to the call),
 * whatever `inTransaction` adds (the call's events) and a `call_recorded` audit row carrying ids
 * and the outcome kind only, never text.
 */
export async function recordCall(
  store: ReceptionistStore,
  call: CallWrite,
  actor: AuditActor = 'system',
  inTransaction?: InCallTransaction,
): Promise<void> {
  const facts = call.facts;
  const turns = keptTurns(facts);
  await store.transaction(async (tx) => {
    if (facts.meeting !== undefined) {
      // The words written while it ran are in the call from here on (migration 0084).
      await tx.run('delete from meeting_live where call_id = ?', [call.callId]);
      const audioIds = [facts.audioRecordingId, ...(facts.moreAudioRecordingIds ?? [])].filter(
        (id): id is string => id !== undefined && RECORDING_ID.test(id),
      );
      const continued = await continueCall(tx, call, turns, audioIds);
      if (continued !== undefined) {
        await closePicks(tx, facts);
        if (call.message) await insertMessage(tx, call.message, continued.callId);
        if (inTransaction) await inTransaction(tx, call.callId, continued);
        await auditCall(tx, store.receptionistId, call, actor, continued.callId);
        return;
      }
    }
    await tx.run(
      `insert into calls (id, contact_id, started_at, ended_at, channel_id, runtime_id, model_id, rules_hash,
         outcome_kind, outcome_json, counters_json, recording_state, transcript_stopped_at_turn, summary, memory_note)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        call.callId,
        call.contactId,
        facts.startedAt || call.endedAt,
        call.endedAt,
        facts.channelId,
        facts.runtimeId,
        facts.modelId,
        facts.rulesHash,
        call.outcome.kind,
        JSON.stringify(call.outcome),
        JSON.stringify(facts.counters),
        facts.recordingState,
        facts.recordingState === 'stopped' ? (facts.transcriptStoppedAtTurn ?? 0) : null,
        call.summary ?? null,
        call.memory ?? null,
      ],
    );
    // Column of migration 0016; left at its default unless the caller passed an explicit assurance.
    if (call.callerAssurance !== undefined && call.callerAssurance !== 'claimed') {
      await tx.run('update calls set caller_assurance = ? where id = ?', [call.callerAssurance, call.callId]);
    }
    // Column of migration 0071; left null for a call whose channel did not say.
    if (call.numberCheck !== undefined && NUMBER_CHECKS.includes(call.numberCheck)) {
      await tx.run('update calls set number_check = ? where id = ?', [call.numberCheck, call.callId]);
    }
    // Column of migration 0072; capped again here so no caller can store more than a listing holds.
    const listedName = listedNameOf(call.listedName);
    if (listedName !== undefined) {
      await tx.run('update calls set listed_name = ? where id = ?', [listedName, call.callId]);
    }
    if (call.ends !== undefined) await writeEnds(tx, call.callId, call.ends);
    // How the call was recorded (columns of migration 0006); left null for a call that does not say.
    const audioId =
      facts.audioRecordingId !== undefined && RECORDING_ID.test(facts.audioRecordingId) ? facts.audioRecordingId : null;
    if (facts.recordingMode !== undefined || audioId !== null) {
      await tx.run('update calls set recording_mode = ?, audio_recording_id = ? where id = ?', [
        facts.recordingMode ?? null,
        audioId,
        call.callId,
      ]);
    }
    // A column of migration 0051; only with the audio it is measured to.
    if (audioId !== null && facts.audioLeadMs !== undefined && Number.isSafeInteger(Math.round(facts.audioLeadMs))) {
      await tx.run('update calls set audio_lead_ms = ? where id = ?', [
        Math.max(0, Math.round(facts.audioLeadMs)),
        call.callId,
      ]);
    }
    // A column of migration 0085, the same way.
    if (audioId !== null && facts.audioEndMs !== undefined && Number.isSafeInteger(Math.round(facts.audioEndMs))) {
      await tx.run('update calls set audio_end_ms = ? where id = ?', [
        Math.max(0, Math.round(facts.audioEndMs)),
        call.callId,
      ]);
    }
    const moreIds = (facts.moreAudioRecordingIds ?? []).filter((id) => RECORDING_ID.test(id));
    if (moreIds.length > 0) {
      await tx.run('update calls set more_audio_recording_ids = ? where id = ?', [
        JSON.stringify(moreIds),
        call.callId,
      ]);
    }
    // Columns of migration 0011; null for every call that is not a meeting.
    if (facts.meeting !== undefined) {
      await tx.run('update calls set meeting_id = ?, leave_reason = ? where id = ?', [
        facts.meeting.id,
        facts.meeting.leaveReason,
        call.callId,
      ]);
      if (facts.recordingState !== 'off') await writeCompanion(tx, call.callId, facts.meeting.companion ?? []);
      // Migration 0057: each finding the call had and the turn that mentioned it (PANT-3342).
      for (const [idx, use] of findingUses(facts.meeting.research ?? [], turns).entries()) {
        await tx.run('insert into call_research (call_id, idx, claim, source, said_at) values (?, ?, ?, ?, ?)', [
          call.callId,
          idx,
          use.claim,
          use.source,
          use.saidAt ?? null,
        ]);
      }
      const unheard = facts.meeting.unheard ?? [];
      const began = Date.parse(facts.startedAt || call.endedAt);
      await writeUnheard(tx, call.callId, began, unheard);
      if (facts.meeting.leaveReason === 'lost' && !stillUnheard(unheard)) {
        const outAfter = Date.parse(call.endedAt) - began;
        await openGap(tx, call.callId, outAfter, facts.meeting.gap ?? 'connection');
      }
    }
    await closePicks(tx, facts);
    // Columns of migration 0056; null for a call that wore no stored assistant.
    if (facts.assistant !== undefined) {
      await tx.run('update calls set assistant = ?, assistant_from = ? where id = ?', [
        facts.assistant.assistant,
        facts.assistant.from,
        call.callId,
      ]);
    }
    for (const turn of turns) {
      await tx.run('insert into call_turns (call_id, idx, role, text) values (?, ?, ?, ?)', [
        call.callId,
        turn.idx,
        turn.role,
        turn.text,
      ]);
      // A column of migration 0049; null for a turn that carries no time.
      const atMs = turnTime(turn.atMs);
      if (atMs !== null) {
        await tx.run('update call_turns set at_ms = ? where call_id = ? and idx = ?', [atMs, call.callId, turn.idx]);
      }
      // A column of migration 0012; only a meeting service names who speaks.
      if (turn.speaker !== undefined) {
        await tx.run('update call_turns set speaker = ? where call_id = ? and idx = ?', [
          turn.speaker,
          call.callId,
          turn.idx,
        ]);
      }
    }
    // Notes by topic with owned action items (PANT-3308), written in the background from what is kept.
    if (facts.recordingState !== 'off' && turns.some((t) => t.role === 'party')) {
      await tx.run('insert into call_notes (call_id) values (?)', [call.callId]);
    }
    // The call goes on its caller's card after this (calls/card-queue.ts). Only what is kept, and only of a
    // caller the carrier vouches for.
    if (
      call.callerAssurance !== undefined &&
      call.callerAssurance !== 'claimed' &&
      turns.some((t) => t.role === 'party')
    ) {
      await tx.run("insert into card_updates (call_id, state) values (?, 'waiting')", [call.callId]);
    }
    // Never import a second recorder's full transcript after a stop or opt-out.
    if (
      facts.recordingState === 'on' &&
      (facts.meeting ||
        facts.channelId.startsWith('channel.phone-') ||
        (facts.channelId === 'channel.local' && facts.runtimeId !== 'text'))
    ) {
      await tx.run(
        `insert into call_comparisons(call_id,source)
        select ?,json_extract(document,'$.adapters.notes_source.id') from settings
        where json_extract(document,'$.adapters.notes_source.id') is not null`,
        [call.callId],
      );
    }
    if (call.message) await insertMessage(tx, call.message, call.callId);
    if (inTransaction) await inTransaction(tx, call.callId);
    await auditCall(tx, store.receptionistId, call, actor, call.callId);
  });
}

/** The greeting and the assistant picked for this person were for this call: the next one picks again. */
async function closePicks(tx: Store, { greetedContact, assistant }: CallFacts): Promise<void> {
  // Migration 0073.
  if (greetedContact !== undefined) {
    await tx.run('update greeting_picks set open = 0 where contact_id = ?', [greetedContact]);
  }
  // Migration 0056.
  if (assistant !== undefined) {
    await tx.run('update assistant_picks set open = 0 where contact_id = ?', [assistant.contactId]);
  }
}

const auditCall = (tx: Store, receptionistId: string, call: CallWrite, actor: AuditActor, subjectId: string) =>
  writeAudit(tx, {
    kind: 'call_recorded',
    actor,
    receptionistId,
    at: call.endedAt,
    subjectId,
    outcomeKind: call.outcome.kind,
    runtimeId: call.facts.runtimeId,
    modelId: call.facts.modelId,
  });

/** A missed call no conversation ran for (PANT-3654): the line answered busy, or the phone company lists it unseen. */
export interface MissedCallWrite {
  /** Cardea's id of the call: the carrier's call id for a busy answer, a new id for an unseen call. */
  callId: string;
  contactId: string;
  kind: 'busy' | 'unseen';
  /** When the call came in and when it ended, as ISO times; the same when only one is known. */
  startedAt: string;
  endedAt: string;
  channelId: string;
  /** The phone company's id of an unseen call: a second write of the same one stores nothing. */
  carrierCallId?: string;
  ends?: StoredEnds;
}

/**
 * Writes a missed call no conversation ran for, once: an `ended` call with why `missed`, no turns, nothing
 * recorded, and its kind in `missed`. Returns false when the phone company's id of it was already stored.
 */
export async function recordMissedCall(store: ReceptionistStore, call: MissedCallWrite): Promise<boolean> {
  const outcome: CallOutcome = { kind: 'ended', why: 'missed' };
  return store.transaction(async (tx) => {
    if (call.carrierCallId !== undefined) {
      const seen = await tx.get<{ id: string }>('select id from calls where carrier_call_id = ?', [call.carrierCallId]);
      if (seen !== undefined) return false;
    }
    if ((await tx.get<{ id: string }>('select id from calls where id = ?', [call.callId])) !== undefined) return false;
    await tx.run(
      `insert into calls (id, contact_id, started_at, ended_at, channel_id, runtime_id, model_id, rules_hash,
         outcome_kind, outcome_json, counters_json, recording_state, missed, carrier_call_id)
         values (?, ?, ?, ?, ?, 'none', 'none', 'none', ?, ?, '{}', 'off', ?, ?)`,
      [
        call.callId,
        call.contactId,
        call.startedAt,
        call.endedAt,
        call.channelId,
        outcome.kind,
        JSON.stringify(outcome),
        call.kind,
        call.carrierCallId ?? null,
      ],
    );
    if (call.ends !== undefined) await writeEnds(tx, call.callId, call.ends);
    await writeAudit(tx, {
      kind: 'call_recorded',
      actor: 'system',
      receptionistId: store.receptionistId,
      at: call.endedAt,
      subjectId: call.callId,
      outcomeKind: outcome.kind,
      runtimeId: 'none',
      modelId: 'none',
    });
    return true;
  });
}

/** Marks a stored call as missed (PANT-3654), inside the transaction that wrote it. */
export async function markMissed(tx: Store, callId: string, kind: MissedKind): Promise<void> {
  await tx.run('update calls set missed = ? where id = ?', [kind, callId]);
}

/**
 * The `OutcomeSink` for a receptionist's file: `record` is the one write per call. `facts` hands
 * over what the host gathered in memory for the session; `now` stamps `endedAt`;
 * `inTransaction` adds writes to the call's transaction.
 */
export function createSqliteOutcomeSink(
  store: ReceptionistStore,
  deps: {
    facts(sessionId: string): CallFacts;
    now(): string;
    inTransaction?: InCallTransaction;
    ends?: StoredEnds;
  },
): OutcomeSink {
  return {
    async record(entry) {
      await recordCall(
        store,
        {
          callId: entry.sessionId,
          contactId: entry.contactId,
          callerAssurance: entry.callerAssurance,
          ...(deps.ends === undefined ? {} : { ends: deps.ends }),
          outcome: entry.outcome,
          endedAt: deps.now(),
          facts: deps.facts(entry.sessionId),
          ...(entry.message ? { message: entry.message } : {}),
          ...(entry.summary !== undefined ? { summary: entry.summary } : {}),
          ...(entry.memory !== undefined ? { memory: entry.memory } : {}),
        },
        'system',
        deps.inTransaction,
      );
    },
  };
}

interface MessageRow {
  id: string;
  call_id: string | null;
  contact_id: string;
  caller_name: string | null;
  callback_number: string | null;
  reason: string | null;
  note: string | null;
  summary: string;
  created_at: string;
  read_at: string | null;
}

interface ReviewRow {
  call_id: string;
  rating: CallReviewRating;
  note: string;
  tags_json: string;
  areas_json: string;
  reviewed_at: string;
  updated_at: string;
}

const toStoredReview = (row: ReviewRow): StoredCallReview => ({
  callId: row.call_id,
  rating: row.rating,
  note: row.note,
  tags: JSON.parse(row.tags_json) as CallReviewTag[],
  areas: JSON.parse(row.areas_json) as CallReviewAreas,
  reviewedAt: row.reviewed_at,
  updatedAt: row.updated_at,
});

const MESSAGE_COLUMNS =
  'id, call_id, contact_id, caller_name, callback_number, reason, note, summary, created_at, read_at';
const toStoredMessage = (row: MessageRow): StoredMessage => ({
  id: row.id,
  callId: row.call_id,
  contactId: row.contact_id,
  callerName: row.caller_name,
  callbackNumber: row.callback_number,
  reason: row.reason,
  note: row.note,
  summary: row.summary,
  createdAt: row.created_at,
  readAt: row.read_at,
});

const toMessageRecord = (m: StoredMessage): MessageRecord => ({
  id: m.id,
  contactId: m.contactId,
  ...(m.callerName === null ? {} : { callerName: m.callerName }),
  ...(m.callbackNumber === null ? {} : { callbackNumber: m.callbackNumber }),
  ...(m.reason === null ? {} : { reason: m.reason }),
  ...(m.note === null ? {} : { note: m.note }),
  summary: m.summary,
  summaryProvenance: 'summary',
  createdAt: m.createdAt,
  ...(m.readAt === null ? {} : { readAt: m.readAt }),
});

/** Reads and the one later write (`read_at`) over one receptionist's file. */
export function createCallRecordsAccess(store: ReceptionistStore): CallRecordsAccess {
  const events = createSqliteEventStore(store);
  const callIdOf = async (id: string): Promise<string> =>
    (await store.get<{ call_id: string }>('select call_id from call_parts where session_id = ?', [id]))?.call_id ?? id;
  return {
    async listMessages({ unreadOnly, limit }) {
      const rows = await store.all<MessageRow>(
        `select ${MESSAGE_COLUMNS} from messages ${unreadOnly ? 'where read_at is null' : ''}
           order by created_at desc, id desc limit ?`,
        [limit],
      );
      return rows.map(toStoredMessage);
    },
    async getMessage(id) {
      const row = await store.get<MessageRow>(`select ${MESSAGE_COLUMNS} from messages where id = ?`, [id]);
      return row ? toStoredMessage(row) : undefined;
    },
    async markMessageRead(id, at, audit) {
      return store.transaction(async (tx) => {
        const row = await tx.get<{ read_at: string | null }>('select read_at from messages where id = ?', [id]);
        if (row === undefined) return undefined;
        if (row.read_at !== null) return { readAt: row.read_at, changed: false };
        await tx.run('update messages set read_at = ? where id = ? and read_at is null', [at, id]);
        await writeAudit(tx, {
          kind: 'message_read',
          actor: audit.actor,
          receptionistId: store.receptionistId,
          at,
          subjectId: id,
        });
        return { readAt: at, changed: true };
      });
    },
    async firstPhoneId() {
      // Same path as callPathOf: meetings can dial in over a phone carrier too.
      const row = await store.get<{ id: string }>(
        `select id from calls
        where meeting_id is null and channel_id glob 'channel.phone-*'
        order by ended_at, id limit 1`,
        [],
      );
      return row?.id ?? null;
    },
    async listCalls({ limit }) {
      const rows = await store.all<CallRow>(`${CALL_SELECT} order by c.ended_at desc, c.id desc limit ?`, [limit]);
      return rows.map(toStoredCall);
    },
    listPeople: (opts) => listPeople(store, opts),
    conversations: {
      page: (query) => conversationPage(store, query),
      counts: (filter) => countConversations(store, filter),
      callers: (filter) => listCallers(store, filter),
      details: (contactIds) => callerDetails(store, contactIds),
      find: (id) => findRecord(store, id),
      said: (query) => findSaid(store, query),
      figures: (filter) => readFigures(store, filter),
      callTimes: (filter) => readCallTimes(store, filter),
      firstAt: (filter) => readFirstAt(store, filter),
    },
    comparison(id) {
      return store.get<ComparisonRow>('select state,result from call_comparisons where call_id=?', [id]);
    },
    notes(id) {
      return store.get<CallNotesRow>('select state, result from call_notes where call_id = ?', [id]);
    },
    actionItems: (id) => listItems(store, id),
    allActionItems: (opts) => listAllItems(store, opts),
    tickActionItem: (id, index, done, at) => tickItem(store, id, index, done, at),
    changeLabel: (id, change, at) => changeLabel(store, id, change, at),
    ownNotes(meetingId) {
      return createScreenNoteStore(store).list(meetingId);
    },
    async callOfMeeting(meetingId) {
      const row = await store.get<{ id: string }>(
        // What Cardea heard itself comes before what a meeting service wrote down (PANT-4312).
        'select id from calls where meeting_id = ? order by channel_id = ?, ended_at desc, rowid desc limit 1',
        [meetingId, TRANSCRIPT_CHANNEL],
      );
      return row?.id;
    },
    async getCall(asked) {
      // The live view names a conversation by its session: a later part of a meeting is in the call it went on with.
      const id = await callIdOf(asked);
      const row = await store.get<CallRow>(`${CALL_SELECT} where c.id = ?`, [id]);
      if (row === undefined) return undefined;
      const turns = await store.all<
        Omit<StoredTurn, 'speaker' | 'atMs' | 'source'> & {
          speaker: string | null;
          at_ms: number | null;
          source: string | null;
        }
      >('select idx, role, text, speaker, at_ms, source from call_turns where call_id = ? order by idx', [id]);
      return {
        call: toStoredCall(row),
        turns: placed(turns).map(({ speaker, at_ms, source, ...turn }) => ({
          ...turn,
          ...(speaker === null ? {} : { speaker }),
          ...(at_ms === null ? {} : { atMs: at_ms }),
          ...(source === null ? {} : { source }),
        })),
      };
    },
    gaps: (id) => listGaps(store, id),
    linesFrom: (id) => sourceOf(store, id),
    companion: (id) => readCompanion(store, id),
    async research(id) {
      const rows = await store.all<{ claim: string; source: string; said_at: number | null }>(
        'select claim, source, said_at from call_research where call_id = ? order by idx',
        [id],
      );
      return rows.map(({ claim, source, said_at }) => ({
        claim,
        source,
        ...(said_at === null ? {} : { saidAt: said_at }),
      }));
    },
    listUsage: (query) => listUsage(store, query),
    async listEvents(asked, afterSeq, limit) {
      const callId = await callIdOf(asked);
      const row = await store.get<{ id: string }>('select id from calls where id = ?', [callId]);
      if (row === undefined) return undefined;
      return events.list(callId, afterSeq, limit);
    },
    async reviewCall(callId, review) {
      return store.transaction(async (tx) => {
        const exists = await tx.get<{ id: string }>('select id from calls where id = ?', [callId]);
        if (exists === undefined) return undefined;
        const uniqueTags = [...new Set(review.tags)];
        const tagsJson = JSON.stringify(uniqueTags);
        const existing = await tx.get<{ reviewed_at: string; areas_json: string }>(
          'select reviewed_at, areas_json from call_reviews where call_id = ?',
          [callId],
        );
        const reviewedAt = existing?.reviewed_at ?? review.at;
        const areasJson = review.areas === undefined ? (existing?.areas_json ?? '{}') : JSON.stringify(review.areas);
        await tx.run(
          `insert into call_reviews (call_id, rating, note, tags_json, areas_json, reviewed_at, updated_at)
             values (?, ?, ?, ?, ?, ?, ?)
             on conflict(call_id) do update set
               rating = excluded.rating,
               note = excluded.note,
               tags_json = excluded.tags_json,
               areas_json = excluded.areas_json,
               updated_at = excluded.updated_at`,
          [callId, review.rating, review.note, tagsJson, areasJson, reviewedAt, review.at],
        );
        return {
          callId,
          rating: review.rating,
          note: review.note,
          tags: uniqueTags,
          areas: JSON.parse(areasJson) as CallReviewAreas,
          reviewedAt,
          updatedAt: review.at,
        };
      });
    },
    async getReview(callId) {
      const row = await store.get<ReviewRow>(
        'select call_id, rating, note, tags_json, areas_json, reviewed_at, updated_at from call_reviews where call_id = ?',
        [callId],
      );
      return row ? toStoredReview(row) : undefined;
    },
    async listReviews({ rating, tag, limit }) {
      const conditions: string[] = [];
      const params: (string | number)[] = [];
      if (rating !== undefined) {
        conditions.push('rating = ?');
        params.push(rating);
      }
      if (tag !== undefined) {
        conditions.push('exists (select 1 from json_each(tags_json) where value = ?)');
        params.push(tag);
      }
      const where = conditions.length > 0 ? `where ${conditions.join(' and ')}` : '';
      params.push(limit);
      const rows = await store.all<ReviewRow>(
        `select call_id, rating, note, tags_json, areas_json, reviewed_at, updated_at
           from call_reviews ${where}
           order by reviewed_at desc, call_id desc limit ?`,
        params,
      );
      return rows.map(toStoredReview);
    },
    async privateTitles(callId) {
      // Every occurrence of a series has its own row, so this meeting's own title is never private here.
      const rows = await store.all<{ title: string }>(
        `with c as (select contact_id, meeting_id from calls where id = ?),
              own as (select title from meetings where id = (select meeting_id from c)
                      union select title from booking_requests where contact_id = (select contact_id from c))
         select title from (select title from meetings union select title from booking_requests)
          where trim(coalesce(title, '')) <> '' and title not in (select title from own where title is not null)`,
        [callId],
      );
      return rows.map((row) => row.title);
    },
    async saveScore({ callId, judgeModel, judgedAt, result }) {
      const { changes } = await store.run(
        // An erasure or retention sweep while the judge was reading must win.
        `insert into call_scores (call_id, score, judge_model, judged_at, result)
           select id, ?, ?, ?, ? from calls where id = ?
             and (exists (select 1 from call_turns where call_id = calls.id)
               or exists (select 1 from call_events where call_id = calls.id))
           on conflict(call_id) do update set score = excluded.score, judge_model = excluded.judge_model,
             judged_at = excluded.judged_at, result = excluded.result`,
        [result.score, judgeModel, judgedAt, JSON.stringify(result), callId],
      );
      return changes > 0;
    },
    async getScore(callId) {
      const row = await store.get<{ judge_model: string; judged_at: string; result: string }>(
        'select judge_model, judged_at, result from call_scores where call_id = ?',
        [callId],
      );
      if (row === undefined) return undefined;
      return {
        callId,
        judgeModel: row.judge_model,
        judgedAt: row.judged_at,
        result: JSON.parse(row.result) as CallScore,
      };
    },
  };
}

/** `MessageStorePort` over a receptionist's file. A message saved alone has no call link. */
export class SqliteMessageStore implements MessageStorePort {
  readonly #access: CallRecordsAccess;

  constructor(private readonly store: ReceptionistStore) {
    this.#access = createCallRecordsAccess(store);
  }

  async save(record: MessageRecord): Promise<void> {
    await this.store.transaction((tx) => insertMessage(tx, record, null));
  }

  async get(id: string): Promise<MessageRecord | undefined> {
    const message = await this.#access.getMessage(id);
    return message ? toMessageRecord(message) : undefined;
  }

  async list(opts: { unreadOnly?: boolean; limit?: number } = {}): Promise<MessageRecord[]> {
    const rows = await this.#access.listMessages({ unreadOnly: opts.unreadOnly === true, limit: opts.limit ?? -1 });
    return rows.map(toMessageRecord);
  }

  async markRead(id: string, at: string): Promise<void> {
    await this.#access.markMessageRead(id, at, { actor: 'system' });
  }
}

/**
 * `CallRecordPort` over a receptionist's file. `save` writes the whole call in one transaction
 * through `recordCall`, with the facts the host gathered (or `UNKNOWN_CALL_FACTS`).
 */
export class SqliteCallStore implements CallRecordPort {
  readonly #access: CallRecordsAccess;

  constructor(
    private readonly store: ReceptionistStore,
    private readonly facts: (callId: string) => CallFacts = () => UNKNOWN_CALL_FACTS,
    private readonly inTransaction?: InCallTransaction,
  ) {
    this.#access = createCallRecordsAccess(store);
  }

  async save(record: CallRecord): Promise<void> {
    await recordCall(
      this.store,
      {
        callId: record.callId,
        contactId: record.contactId,
        outcome: record.outcome,
        endedAt: record.endedAt,
        facts: this.facts(record.callId),
        ...(record.summary !== undefined ? { summary: record.summary } : {}),
        ...(record.memory !== undefined ? { memory: record.memory } : {}),
      },
      'system',
      this.inTransaction,
    );
  }

  async get(callId: string): Promise<CallRecord | undefined> {
    const found = await this.#access.getCall(callId);
    return found ? toCallRecord(found.call) : undefined;
  }

  async list(opts: { limit?: number } = {}): Promise<CallRecord[]> {
    return (await this.#access.listCalls({ limit: opts.limit ?? -1 })).map(toCallRecord);
  }
}

function toCallRecord(call: StoredCall): CallRecord {
  return {
    callId: call.id,
    contactId: call.contactId,
    outcome: call.outcome,
    ...(call.messageId === null ? {} : { messageId: call.messageId }),
    ...(call.summary === null ? {} : { summary: call.summary }),
    ...(call.memory === null ? {} : { memory: call.memory as CallMemoryNote }),
    endedAt: call.endedAt,
  };
}

/** `OperationServices.callRecords` over the open receptionist handles of one home. */
export function callRecordsFromStores(stores: ReceptionistStores): (slug: Slug) => Promise<CallRecordsAccess> {
  return async (slug) => createCallRecordsAccess(await stores.get(slug));
}
