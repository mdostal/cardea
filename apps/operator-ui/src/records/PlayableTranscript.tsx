// The transcript of a call or a meeting with its sound: a player, and a play button on each line with a time.
import { useMemo } from 'react';
import type { StreamEvent } from '../api/events';
import type { CallRecord } from '../api/operations';
import { StatusLine } from '../components/StatusLine';
import { clockTime, Transcript } from '../components/Transcript';
import { recordingOffset, usePlayback } from './Playback';

/** Whether the sound was kept and this sign-in may play it. */
export const isAudible = (call: CallRecord) => call.recording_mode === 'audio' && call.audio_recording_id !== null;

export function PlayableTranscript({
  slug,
  call,
  turns,
  found = null,
}: {
  slug: string;
  call: CallRecord;
  turns: readonly StreamEvent[];
  /** The line a search led to. */
  found?: number | null;
}) {
  const { playAt, time, player } = usePlayback(slug, call.id, call.audio_lead_ms);
  const playingSeq = useMemo(() => {
    if (time === null) return null;
    let playing: number | null = null;
    let reached = -1;
    for (const turn of turns) {
      const atMs = turn.data.atMs;
      if (typeof atMs !== 'number') continue;
      const offset = recordingOffset(atMs, call.audio_lead_ms);
      if (offset <= time && offset >= reached) {
        playing = turn.seq;
        reached = offset;
      }
    }
    return playing;
  }, [time, turns, call.audio_lead_ms]);
  const ended = call.audio_end_ms ?? null;
  return (
    <>
      {player}
      {ended === null ? null : (
        <StatusLine still tone="warn">
          The sound stopped at {clockTime(ended)}. What was said later is written down only.
        </StatusLine>
      )}
      <Transcript events={turns} playback={{ onPlay: playAt, playingSeq }} found={found} />
    </>
  );
}
