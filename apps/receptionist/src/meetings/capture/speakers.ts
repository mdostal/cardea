// Who said a captured segment (PANT-2762). The microphone is the operator; the room is everyone else.
// A remote speaker is named only when the diarizer is sure and the name is one the meeting is known to
// have (its participant list or its chat); every other remote segment is `unknown`, never a guess.
//
// The diarizer is an adapter: `none`, built here, splits nobody. Provider diarization and a local model
// plug in behind the same interface later.
import type { CaptureTrack, Diarizer, SegmentSpeaker } from './types.js';

/** Below this a diarizer's guess names nobody. */
export const NAMING_CONFIDENCE = 0.8;

export const noDiarizer: Diarizer = Object.freeze({
  id: 'diarize.none',
  speaker: () => ({ label: 'unknown', confidence: 0 }),
});

const fold = (name: string) => name.normalize('NFKC').trim().toLowerCase();

export function speakerOf(
  track: CaptureTrack,
  segment: { text: string; atMs: number },
  diarizer: Diarizer,
  participants: readonly string[],
): SegmentSpeaker {
  if (track === 'mic') return { speaker: 'operator' };
  const guess = diarizer.speaker(segment, participants);
  if (guess.name === undefined || !(guess.confidence >= NAMING_CONFIDENCE)) return { speaker: 'unknown' };
  const wanted = fold(guess.name);
  const known = participants.find((name) => fold(name) === wanted);
  return known === undefined ? { speaker: 'unknown' } : { speaker: 'named', name: known };
}
