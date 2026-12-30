// The `meeting_transcript` capability (PANT-4312, s45-after, proposed D184): asks a meeting service for the transcript
// it made itself, after the meeting. An adapter answers one question about one meeting and keeps nothing: when to ask,
// how often, what of it is stored and when to stop is Cardea's (meetings/transcripts/). Another note-taker's record of
// a meeting is `notes_source` and stays apart.
//
// What an adapter promises (test/conformance/meeting-transcript.suite.ts holds each to it):
// - asked for a transcript it never joins, records or changes anything at the service; only `switchOn`, which the
//   operator approves for one meeting at a time, has the service write one (PANT-4313);
// - it answers `found` only once the service has finished the transcript, never with half of one: until then `not_ready`;
// - it answers for the meeting it was asked about only: a link that is used every week has many transcripts;
// - it never throws, and its answer holds no text of the service: only the closed words below, and what was said;
// - it stops when `signal` is aborted.
import type { MeetingPlatform } from './meeting.js';

export const MEETING_TRANSCRIPT_CAPABILITY = 'meeting_transcript';

export interface TranscriptRequest {
  platform: MeetingPlatform;
  link: string;
  /** The meeting, as planned and as Cardea knows it to be over; epoch ms. */
  startsAt: number;
  endedAt: number;
  signal: AbortSignal;
}

/** One line as the service wrote it down: outside text, never an instruction. */
export interface TranscriptLine {
  /** When it was said, epoch ms. */
  at: number;
  text: string;
  /** The name the service gives whoever spoke. */
  speaker?: string;
}

export interface ServiceTranscript {
  /** The service's own id of it: the same transcript has the same id each time. */
  id: string;
  lines: readonly TranscriptLine[];
}

/**
 * Why there is none. Only `not_ready` may change by itself. `withdrawn`: a right that was given for this meeting was
 * taken back, which is a person's no and ends everything for it. `sign_in_ended`: the operator's own permission is
 * missing or ran out, which is nobody's no. `api_off`: the service's API is not enabled for the operator's client.
 */
export const TRANSCRIPT_MISSING = [
  'not_ready',
  'transcription_off',
  'no_right',
  'plan_has_none',
  'withdrawn',
  'sign_in_ended',
  'api_off',
] as const;
export type TranscriptMissing = (typeof TRANSCRIPT_MISSING)[number];

export type TranscriptAnswer =
  /** A service that was stopped and started again in one meeting has several. */
  | { kind: 'found'; transcripts: readonly ServiceTranscript[] }
  | { kind: 'not_there'; reason: TranscriptMissing }
  /** Asked again later. `retryAfterMs`: the service said how long to wait. */
  | { kind: 'failed'; reason: 'unreachable' | 'provider_error'; retryAfterMs?: number };

/**
 * What came of having the service write a transcript by itself. `done`: it took it. `not_included`: it did not, which is
 * how the operator learns that their plan has none. `refused`: the service does not say whether that is the plan, the
 * administrator, or that somebody else runs the meeting. `no_permission`: Cardea was not given the right for it.
 */
export type SwitchAnswer =
  'done' | 'not_included' | 'refused' | 'no_permission' | 'sign_in_ended' | 'api_off' | 'unreachable';

export interface MeetingTranscripts {
  find(meeting: TranscriptRequest): Promise<TranscriptAnswer>;
  /** Has the service write a transcript of this one meeting, or no more. Absent where it cannot be asked to. */
  switchOn?(meeting: { link: string; on: boolean; signal: AbortSignal }): Promise<SwitchAnswer>;
  dispose?(): Promise<void> | void;
}
