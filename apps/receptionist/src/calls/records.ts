// The stored calls and messages of one receptionist as its readers see them (s1-call-records-ops).
// Declared here, beside the store that writes them, so the call path never imports the operations
// layer (B5.27); `operations/types.ts` re-exports them for the operation handlers.

import type { ContactRef } from '@cardea/conversation';
import type { NumberCheck } from '../contracts/channel.js';
import type { LeaveReason, MeetingPlatform } from '../contracts/meeting.js';
import type { ComparisonRow } from '../contracts/notes-source.js';
import type { CallOutcome } from '../contracts/outcome.js';
import type { CallEvent } from '../events/sqlite-event-store.js';
import type { AuditActor } from '../log/audit.js';
import type { FindingUse } from '../meetings/findings.js';
import type { StoredScreenNote } from '../screen/notes.js';
import type { CallScore } from './judge.js';
import type { JudgeArea } from './judge-facts.js';
import type { MissedKind } from './missed.js';
import type { UsagePage, UsageQuery } from './usage.js';

/** A stored message as the operations read it (s1-call-records-ops). Caller fields are untrusted text. */
export interface StoredMessage {
  id: string;
  callId: string | null;
  contactId: string;
  callerName: string | null;
  callbackNumber: string | null;
  reason: string | null;
  note: string | null;
  summary: string;
  createdAt: string;
  readAt: string | null;
}

/** One stored call. `outcome` is the typed `CallOutcome`; `summary` and turn text are untrusted. */
export interface StoredCall {
  id: string;
  contactId: string;
  startedAt: string;
  endedAt: string;
  channelId: string;
  runtimeId: string;
  modelId: string;
  rulesHash: string;
  outcome: CallOutcome;
  counters: Record<string, number>;
  recordingState: 'on' | 'off' | 'stopped';
  transcriptStoppedAtTurn: number | null;
  /** `audio` when the carrier recorded the call, `transcript_only` otherwise; null for a call written before this was kept. */
  recordingMode: 'audio' | 'transcript_only' | null;
  /** The carrier's id of the audio recording; null when no audio was recorded. */
  audioRecordingId: string | null;
  /** The ids of further recordings of the call, when the operator stopped and started it again. */
  moreAudioRecordingIds: readonly string[];
  /** How long after the call started the first audio recording began, in ms; null without audio or for an older call. */
  audioLeadMs: number | null;
  /** When the sound stopped while the transcript went on, in ms from the call's start; null when it did not. */
  audioEndMs: number | null;
  summary: string | null;
  memory: string | null;
  messageId: string | null;
  /** The meeting the conversation was held in; null for every other call. */
  meetingId: string | null;
  /** Why the receptionist left that meeting. */
  leaveReason: LeaveReason | null;
  /** How sure the receptionist was of who called, as the channel (or the operator at the terminal) said. */
  callerAssurance: ContactRef['assurance'];
  /** What the phone network said about the calling number (PANT-3622); null off the phone or for an older call. */
  numberCheck?: NumberCheck | null;
  /** The name the calling number is listed under (PANT-3641): untrusted carrier text, never proof of who called. */
  listedName?: string | null;
  /** The number that called, in E.164 (PANT-3747, D157): outside data, for `read_sensitive` only. */
  callerNumber?: string | null;
  /** True when the caller's number was withheld; null off the phone or for an older call. */
  numberWithheld?: boolean | null;
  /** The id of the line that was dialled; null off the phone or for an older call. */
  lineId?: string | null;
  /** The assistant that answered; null when none was stored. */
  assistant?: string | null;
  /** The kind of missed call it was (PANT-3654): a phone caller who got nobody and left no word; null otherwise. */
  missed?: MissedKind | null;
  /** The name the caller gave in this call, in the message or the booking request it led to: untrusted text. */
  callerName?: string | null;
  /** The summary of the message it led to, for a call kept without one of its own: untrusted text. */
  messageSummary?: string | null;
  /** What the operator said it was with `calls.label` (PANT-4926); null when nobody did. */
  label?: import('./conversations.js').CallLabel | null;
  /** When the operator archived it with `calls.archive`; null when it is not archived. */
  archivedAt?: string | null;
}

/** One person a receptionist has talked to (PANT-3425). Every text is what the person gave: untrusted. */
export interface StoredPerson {
  contactId: string;
  /** Newest first, each once. One device or number can be several people. */
  names: readonly string[];
  phone: string | null;
  email: string | null;
  lastAt: string;
  conversations: number;
}

/** How a conversation reached the receptionist. */
export const CALL_PATHS = ['phone', 'browser_voice', 'terminal', 'meeting'] as const;
export type CallPath = (typeof CALL_PATHS)[number];

/** Who vouched for a caller: the operator at the terminal, or the channel itself (a carrier on a phone). */
export const VOUCHERS = ['terminal', 'channel'] as const;
export type VouchedBy = (typeof VOUCHERS)[number];

/**
 * Who vouched for the caller of a stored call; null for a claimed one. A terminal conversation is a claim
 * unless the operator vouched for it with `cardea talk --vouched` (PANT-3005), so there it was the terminal.
 */
export function vouchedByOf(call: Pick<StoredCall, 'channelId' | 'callerAssurance'>): VouchedBy | null {
  if (call.callerAssurance === 'claimed') return null;
  return call.channelId === 'channel.console' ? 'terminal' : 'channel';
}

/** The path of a stored call; null for a typed conversation in a text channel or on the Talk page. */
export function callPathOf(call: Pick<StoredCall, 'channelId' | 'runtimeId' | 'meetingId'>): CallPath | null {
  // A meeting joined by its dial-in number runs on the phone channel and is a meeting all the same.
  if (call.meetingId !== null) return 'meeting';
  if (call.channelId.startsWith('channel.phone-')) return 'phone';
  // A call another company's voice agent answered on the receptionist's number (s28-phone-agent).
  if (call.channelId.startsWith('phone_agent.')) return 'phone';
  if (call.channelId === 'channel.console') return 'terminal';
  if (call.channelId === 'channel.local' && call.runtimeId !== 'text') return 'browser_voice';
  return null;
}

export interface StoredTurn {
  idx: number;
  role: 'party' | 'assistant' | 'operator';
  text: string;
  /** Who a meeting service said was speaking: its own text, untrusted, for the operator only. */
  speaker?: string;
  /** Milliseconds from the start of the call to when the line was said; absent for a call stored before this was kept. */
  atMs?: number;
  /** The adapter whose transcript the line is from, when Cardea did not hear it itself (PANT-4312). */
  source?: string;
}

/** The notes job of a call as stored (PANT-3308): `result` is set once the state is `written`. */
export interface CallNotesRow {
  state: 'waiting' | 'written' | 'failed';
  result: string | null;
}

/** Operator rating of a finished call or meeting (s7-call-review, D63). */
export const CALL_REVIEW_RATINGS = ['good', 'needs_work'] as const;
export type CallReviewRating = (typeof CALL_REVIEW_RATINGS)[number];

/** Closed tag set for call reviews (s7-call-review, D63). */
export const CALL_REVIEW_TAGS = ['pitch', 'booking', 'memory', 'tone'] as const;
export type CallReviewTag = (typeof CALL_REVIEW_TAGS)[number];

/** A person's own score per scorecard area of a reviewed call, each a whole number from 0 to 100 (s23-candidates). */
export type CallReviewAreas = Readonly<Partial<Record<JudgeArea, number>>>;

/** One operator review attached to a finished call or meeting. */
export interface StoredCallReview {
  callId: string;
  rating: CallReviewRating;
  note: string;
  tags: readonly CallReviewTag[];
  /** Empty when the person scored no area. */
  areas: CallReviewAreas;
  reviewedAt: string;
  updatedAt: string;
}

/** The scorecard of a finished call (PANT-3286). Its quotes and reasons are untrusted text. */
export interface StoredCallScore {
  callId: string;
  judgeModel: string;
  judgedAt: string;
  result: CallScore;
}

/** One receptionist's calls and messages, read from its own database file only (D10). */
export interface CallRecordsAccess {
  /** The stretches Cardea was out of a meeting's call (PANT-4247); none for a call that ran through. */
  gaps?(id: string): Promise<import('./gaps.js').CallGap[]>;
  /** The meeting service whose own transcript lines of this call are from (PANT-4312); undefined when none are. */
  linesFrom?(id: string): Promise<{ platform: MeetingPlatform } | undefined>;
  companion?(id: string): Promise<import('../meetings/companion/record.js').CompanionEntry[]>;
  listMessages(opts: { unreadOnly: boolean; limit: number }): Promise<StoredMessage[]>;
  getMessage(id: string): Promise<StoredMessage | undefined>;
  /** Sets `read_at` once and writes the `message_read` audit row in the same transaction; undefined when no such message. */
  markMessageRead(
    id: string,
    at: string,
    audit: { actor: AuditActor },
  ): Promise<{ readAt: string; changed: boolean } | undefined>;
  firstPhoneId(): Promise<string | null>;
  listCalls(opts: { limit: number }): Promise<StoredCall[]>;
  /** The people behind the calls, messages and booking requests, newest first (PANT-3425). */
  listPeople?(opts: { limit: number; offset: number; search?: string }): Promise<{
    people: StoredPerson[];
    total: number;
  }>;
  /** What the lists across receptionists read of this one file (PANT-3747). */
  conversations?: import('./conversations.js').ConversationReads;
  comparison?(id: string): Promise<ComparisonRow | undefined>;
  /** The notes job of a call (PANT-3308); undefined when none was queued. `result` is a JSON `CallNotes`. */
  notes?(id: string): Promise<CallNotesRow | undefined>;
  /** The action items of a call's notes, as rows with their done marks (PANT-3658); empty when none. */
  actionItems?(id: string): Promise<import('./action-items.js').ActionItem[]>;
  /** Action items of every call, open ones first by day due (PANT-3658); done ones only when `done`. */
  allActionItems?(opts: { done: boolean; limit: number }): Promise<import('./action-items.js').ActionItem[]>;
  /** Sets or clears one item's done mark; undefined when the call has no such item. */
  tickActionItem?(
    id: string,
    index: number,
    done: boolean,
    at: string,
  ): Promise<{ doneAt: string | null; changed: boolean } | undefined>;
  /**
   * Marks a call `real`, `test` or `spam` (null clears it) and archives it or takes it back (PANT-4926); undefined when
   * there is no such call. What the change leaves out stays as it is.
   */
  changeLabel?(
    id: string,
    change: import('./labels.js').LabelChange,
    at: string,
  ): Promise<(import('./labels.js').LabelState & { changed: boolean }) | undefined>;
  /** The operator's own call-screen notes of a meeting (s24-own-notes), the oldest first. */
  ownNotes?(meetingId: string): Promise<StoredScreenNote[]>;
  /** The recorded call a meeting was held in, the latest when it was joined twice (PANT-3658). */
  callOfMeeting?(meetingId: string): Promise<string | undefined>;
  getCall(id: string): Promise<{ call: StoredCall; turns: StoredTurn[] } | undefined>;
  /** The public findings a meeting call had and where the assistant mentioned each (PANT-3342). */
  research?(id: string): Promise<FindingUse[]>;
  /** The kept conversation events of a call with `seq > afterSeq`, oldest first; undefined when no such call. */
  listEvents(callId: string, afterSeq: number, limit: number): Promise<CallEvent[] | undefined>;
  /** Finished calls and meetings with their usage facts, newest first, paged (PANT-2889, PANT-3635). */
  listUsage?(opts: UsageQuery): Promise<UsagePage>;
  /**
   * Stores or updates the operator review for a finished call; undefined when no such call exists. `areas` replaces
   * the scores per area when given (empty clears them) and keeps them when left out.
   */
  reviewCall(
    callId: string,
    review: {
      rating: CallReviewRating;
      note: string;
      tags: readonly CallReviewTag[];
      areas?: CallReviewAreas;
      at: string;
    },
  ): Promise<StoredCallReview | undefined>;
  /** Returns the review for one call, or undefined when the call has not been reviewed. */
  getReview(callId: string): Promise<StoredCallReview | undefined>;
  /** Lists call reviews, newest first, optionally filtered by rating and/or tag. */
  listReviews(opts: { rating?: CallReviewRating; tag?: CallReviewTag; limit: number }): Promise<StoredCallReview[]>;
  /** Titles the caller of this call must not hear: other meetings and other people's bookings (PANT-3286). */
  privateTitles(callId: string): Promise<string[]>;
  /** Stores or replaces a call's score; false when the call's text was erased meanwhile, and nothing is kept. */
  saveScore(score: StoredCallScore): Promise<boolean>;
  /** The score of one call, or undefined when it has not been judged. */
  getScore(callId: string): Promise<StoredCallScore | undefined>;
}
