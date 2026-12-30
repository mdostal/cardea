// Local capture (PANT-2762, D97): hearing a meeting from the operator's own machine, with no bot in the
// room. Two tracks: `room`, what the meeting app plays (everyone else), and `mic`, the operator's
// microphone. Both are 24 kHz mono 16-bit samples, the shape every streaming speech adapter takes.
//
// Every outside piece is an adapter (D16-D19): where the samples come from (`CaptureSource`), and who
// spoke in the room (`Diarizer`). Speech to text is the meeting speech adapter (`StreamingStt`).

export const CAPTURE_TRACKS = ['room', 'mic'] as const;
export type CaptureTrack = (typeof CAPTURE_TRACKS)[number];

/** What one start captures: both tracks, or the operator's own voice notes with no room audio (D97). */
export const CAPTURE_TRACK_SETS = ['room_and_mic', 'mic'] as const;
export type CaptureTrackSet = (typeof CAPTURE_TRACK_SETS)[number];

/** How the operator told the meeting, before any room audio was opened (D51). */
export const CAPTURE_NOTICES = ['chat', 'aloud'] as const;
export type CaptureNotice = (typeof CAPTURE_NOTICES)[number];

export const CAPTURE_STOP_REASONS = ['done', 'objection', 'removed', 'source_ended', 'service_stopped'] as const;
export type CaptureStopReason = (typeof CAPTURE_STOP_REASONS)[number];

/** The reasons an operator gives for a stop. An objection or a removal stops room audio on that meeting for good. */
export const OPERATOR_STOP_REASONS = ['done', 'objection', 'removed'] as const;
export type OperatorStopReason = (typeof OPERATOR_STOP_REASONS)[number];

export const CAPTURE_SOURCE_IDS = ['pipewire', 'pulse'] as const;
export type CaptureSourceId = (typeof CAPTURE_SOURCE_IDS)[number];

/** The sample rate of every track, and of what the speech adapter is pushed. */
export const CAPTURE_SAMPLE_RATE = 24_000;

/**
 * The one line the operator posts in the meeting chat from their own account, or says aloud, before
 * room audio is opened. Generic by design (D60): it names nobody and links nowhere.
 */
export const CAPTURE_NOTICE_LINE =
  'Heads up: I am taking notes of this meeting on my own computer with Cardea, an AI note-taker that transcribes what is said. Tell me if you would rather I did not, and I will stop.';

/** The same line for a capture whose sound is kept too (PANT-4250): what is told is what is done. */
export const CAPTURE_SOUND_NOTICE_LINE =
  'Heads up: I am recording the sound of this meeting on my own computer and taking notes with Cardea, an AI note-taker that transcribes what is said. Tell me if you would rather I did not, and I will stop and delete the sound.';

export const captureNoticeLine = (sound: boolean) => (sound ? CAPTURE_SOUND_NOTICE_LINE : CAPTURE_NOTICE_LINE);

/** The exact text the operator confirms before a capture starts; it names the meeting and what is opened. */
export function captureConfirmation(slug: string, id: string, tracks: CaptureTrackSet, sound = true): string {
  const kept = sound ? ' The sound is kept too when recording meetings is on.' : '';
  return tracks === 'mic'
    ? `Have ${slug} transcribe your microphone only, as your own voice notes for meeting ${id}. No room audio is opened.${kept}`
    : `Have ${slug} capture meeting ${id} from this machine: what the meeting plays and your microphone are transcribed.${kept} You have told everyone in the meeting.`;
}

/** One open track. `close` releases it: after it returns, no more samples arrive. */
export interface CaptureStream {
  close(): void;
}

export interface CaptureSource {
  readonly id: CaptureSourceId | 'fake';
  /** Opens one track. `ended` is called once if the track ends by itself (the device went away). */
  open(track: CaptureTrack, samples: (chunk: Int16Array) => void, ended: () => void): CaptureStream;
}

/** Who spoke one remote segment, and how sure the diarizer is (0 to 1). `name` only from the participants. */
export interface SpeakerGuess {
  label: string;
  name?: string;
  confidence: number;
}

export interface Diarizer {
  readonly id: string;
  /** Guesses the speaker of one room segment; `participants` are the names the meeting is known to have. */
  speaker(segment: { text: string; atMs: number }, participants: readonly string[]): SpeakerGuess;
}

export type SegmentSpeaker = { speaker: 'operator' } | { speaker: 'unknown' } | { speaker: 'named'; name: string };

export interface CapturedSegment {
  track: CaptureTrack;
  at: string;
  text: string;
  who: SegmentSpeaker;
}
