// A conversation, turn by turn, from the event stream: what the party said (`turn.heard`) and what
// the receptionist or the operator said (`reply.spoken`). Every line is outside text, so every line
// goes through `UntrustedText`. A stored line carries `data.atMs`, its offset from the start of the
// call, and shows it as `mm:ss`; a live line and a line of a call stored before times were kept show none.
// With `playback` (a call page with a recording), each timed line has a play button and the line
// playing is marked.
import { useEffect, useRef } from 'react';
import type { StreamEvent } from '../api/events';
import { firstUntrusted, UntrustedText } from './UntrustedText';

const SPOKEN = new Set(['turn.heard', 'reply.spoken']);

/** An offset in milliseconds as `mm:ss`; minutes go past 59 on a call longer than an hour. */
export function clockTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

export interface TranscriptPlayback {
  onPlay(atMs: number): void;
  /** The `seq` of the line playing, or null. */
  playingSeq: number | null;
}

/** A line Cardea did not hear itself: the service whose own transcript it is from (PANT-4312). */
const FROM: Readonly<Record<string, string>> = {
  google_meet: "From Google Meet's transcript",
  zoom: "From Zoom's transcript",
  teams: "From Microsoft Teams' transcript",
  webex: "From Webex's transcript",
  unknown: "From the meeting service's transcript",
};

export function Transcript({
  events,
  playback,
  found = null,
}: {
  events: readonly StreamEvent[];
  playback?: TranscriptPlayback;
  /** The `seq` of the line a search opened: brought into view and marked. */
  found?: number | null;
}) {
  const mark = useRef<HTMLLIElement>(null);
  const there = found !== null && events.some((event) => event.seq === found);
  useEffect(() => {
    if (there) mark.current?.scrollIntoView?.({ block: 'center' });
  }, [there]);
  const lines = events.filter((event) => SPOKEN.has(event.type));
  if (lines.length === 0) return null;
  return (
    <ol className="transcript" aria-label="Transcript">
      {lines.map((event) => {
        const text = firstUntrusted(event.untrusted);
        if (!text) return null;
        const ours = event.type === 'reply.spoken';
        const atMs = typeof event.data.atMs === 'number' && event.data.atMs >= 0 ? event.data.atMs : null;
        const playing = playback !== undefined && playback.playingSeq === event.seq;
        const classes = [ours ? 'cardea' : '', playing ? 'playing' : '', event.seq === found ? 'found' : '']
          .filter(Boolean)
          .join(' ');
        return (
          <li
            key={event.seq}
            ref={event.seq === found ? mark : undefined}
            className={classes || undefined}
            data-seq={event.seq}
            aria-current={playing ? 'true' : undefined}
          >
            {event.seq === found ? <span className="visually-hidden">The line you searched for. </span> : null}
            {atMs !== null && playback ? (
              <span className="when">
                <button
                  type="button"
                  className="play"
                  aria-label={`Play from ${clockTime(atMs)}`}
                  onClick={() => playback.onPlay(atMs)}
                >
                  ▶
                </button>
                <time className="at">{clockTime(atMs)}</time>
              </span>
            ) : atMs !== null ? (
              <time className="at">{clockTime(atMs)}</time>
            ) : null}
            {typeof event.data.from === 'string' ? (
              <span className="small muted">{FROM[event.data.from] ?? FROM.unknown}</span>
            ) : null}
            <UntrustedText
              text={text.text}
              source={text.source}
              truncated={text.truncated}
              label={ours ? (event.data.by === 'operator' ? 'You, through Cardea' : 'Cardea') : undefined}
            />
          </li>
        );
      })}
    </ol>
  );
}
