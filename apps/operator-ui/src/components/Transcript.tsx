// A conversation, turn by turn, from the event stream: what the party said (`turn.heard`) and what
// the receptionist or the operator said (`reply.spoken`). Every line is outside text, so every line
// goes through `UntrustedText`. A stored line carries `data.atMs`, its offset from the start of the
// call, and shows it as `mm:ss`; a live line and a line of a call stored before times were kept show none.
import type { StreamEvent } from '../api/events';
import { firstUntrusted, UntrustedText } from './UntrustedText';

const SPOKEN = new Set(['turn.heard', 'reply.spoken']);

/** An offset in milliseconds as `mm:ss`; minutes go past 59 on a call longer than an hour. */
export function clockTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

export function Transcript({ events }: { events: readonly StreamEvent[] }) {
  const lines = events.filter((event) => SPOKEN.has(event.type));
  if (lines.length === 0) return null;
  return (
    <ol className="transcript" aria-label="Transcript">
      {lines.map((event) => {
        const text = firstUntrusted(event.untrusted);
        if (!text) return null;
        const ours = event.type === 'reply.spoken';
        const atMs = event.data.atMs;
        return (
          <li key={event.seq} className={ours ? 'cardea' : undefined} data-seq={event.seq}>
            {typeof atMs === 'number' && atMs >= 0 ? <time className="at">{clockTime(atMs)}</time> : null}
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
