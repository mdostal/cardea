// A conversation, turn by turn, from the event stream: what the party said (`turn.heard`) and what
// the receptionist or the operator said (`reply.spoken`). Every line is outside text, so every line
// goes through `UntrustedText`.
import type { StreamEvent } from '../api/events';
import { firstUntrusted, UntrustedText } from './UntrustedText';

const SPOKEN = new Set(['turn.heard', 'reply.spoken']);

export function Transcript({ events }: { events: readonly StreamEvent[] }) {
  const lines = events.filter((event) => SPOKEN.has(event.type));
  if (lines.length === 0) return null;
  return (
    <ol className="transcript" aria-label="Transcript">
      {lines.map((event) => {
        const text = firstUntrusted(event.untrusted);
        if (!text) return null;
        const ours = event.type === 'reply.spoken';
        return (
          <li key={event.seq} className={ours ? 'cardea' : undefined} data-seq={event.seq}>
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
