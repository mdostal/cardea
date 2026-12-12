// The transcript as an accessible log. Caller lines go through `UntrustedText` ("Caller, untrusted
// data"); the receptionist's and the operator's lines are plain text nodes. Event lines (decision,
// monitor, forward) are fixed phrases from `text.ts`. The log follows new lines unless the operator
// has scrolled up; then a "New lines" button brings them back to the end.
import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../components/Button';
import { UntrustedText } from '../components/UntrustedText';
import type { Line } from './reduce';
import { eventLineText } from './text';

/** How close to the bottom (px) still counts as "at the end". */
const NEAR_END = 24;

function NotStored({ stored }: { stored: boolean }) {
  return stored ? null : <span className="tag not-stored">not stored</span>;
}

function LineItem({ line }: { line: Line }) {
  if (line.kind === 'event') {
    return (
      <li className="event-line" data-seq={line.seq} data-event={line.event}>
        {eventLineText(line)}
      </li>
    );
  }
  if (line.kind === 'party') {
    return (
      <li className="party" data-seq={line.seq}>
        <UntrustedText text={line.text.text} source="party" truncated={line.text.truncated} />
        <NotStored stored={line.stored} />
      </li>
    );
  }
  return (
    <li className={line.kind === 'operator' ? 'cardea operator' : 'cardea'} data-seq={line.seq}>
      <span className="who">{line.kind === 'operator' ? 'Operator' : 'Cardea'}</span>
      <span className="said">{line.text.text}</span>
      <NotStored stored={line.stored} />
    </li>
  );
}

export function LiveTranscript({ lines }: { lines: readonly Line[] }) {
  const ref = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);
  const [unseen, setUnseen] = useState(false);
  const last = lines.at(-1)?.seq;

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a new last line arrives
  useLayoutEffect(() => {
    const log = ref.current;
    if (!log) return;
    if (pinned.current) log.scrollTop = log.scrollHeight;
    else setUnseen(true);
  }, [last]);

  function onScroll() {
    const log = ref.current;
    if (!log) return;
    pinned.current = log.scrollHeight - log.scrollTop - log.clientHeight <= NEAR_END;
    if (pinned.current) setUnseen(false);
  }

  function toEnd() {
    const log = ref.current;
    pinned.current = true;
    setUnseen(false);
    if (log) log.scrollTop = log.scrollHeight;
  }

  return (
    <div className="live-log-wrap">
      <ol ref={ref} className="transcript live-log" role="log" aria-live="polite" aria-label="Transcript" onScroll={onScroll}>
        {lines.map((line) => (
          <LineItem key={line.seq} line={line} />
        ))}
      </ol>
      {unseen ? (
        <Button variant="secondary" className="new-lines" onClick={toEnd}>
          New lines
        </Button>
      ) : null}
    </div>
  );
}
