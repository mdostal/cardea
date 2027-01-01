// The transcript as an accessible log. Caller lines go through `UntrustedText` ("Caller, untrusted
// data"); the receptionist's and the operator's lines are plain text nodes. Event lines (decision,
// monitor, forward) are fixed phrases from `text.ts`. The log follows new lines unless the operator
// has scrolled up; then a "New lines" button brings them back to the end. When translation is on, a
// line's translation sits under it (`TranslationLine`) unless the operator has hidden translations.
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { wantsMotion } from '../app/motion';
import { Button } from '../components/Button';
import { UntrustedText } from '../components/UntrustedText';
import type { EventLine, Line, SpokenLine } from './reduce';
import { TranslationLine } from './TranslationLine';
import { eventLineText } from './text';

/** How close to the bottom (px) still counts as "at the end". */
const NEAR_END = 24;

function NotStored({ stored }: { stored: boolean }) {
  return stored ? null : <span className="tag not-stored">not stored</span>;
}

function Translation({ line, show }: { line: SpokenLine; show: boolean }) {
  return show && line.translation ? <TranslationLine translation={line.translation} /> : null;
}

interface LineItemProps {
  line: Line;
  showTranslation: boolean;
  /** Who the other party is, when it is not a caller. */
  partyLabel?: string | undefined;
  /** The assistant's name in place of "Cardea", drawn as text (PANT-3518). */
  receptionistLabel?: string | undefined;
  /** The opening line is prepared but not said yet: it waits for the guest (PANT-4933). */
  openingPrepared?: boolean | undefined;
}

/** How it decided and what it thought over: for the Live and Talk pages, and in the way in a talk on a setup page. */
const WORKINGS = new Set(['decision', 'verdict', 'memory', 'thought']);
const isSaid = (line: Line) => line.kind !== 'event' || !WORKINGS.has(line.event);

function LineItemView({ line, showTranslation, partyLabel, receptionistLabel, openingPrepared }: LineItemProps) {
  if (line.kind === 'event') {
    const shown = line.question ?? line.answer;
    return (
      <li className="event-line" data-seq={line.seq} data-event={line.event}>
        {eventLineText(line)}
        {shown ? (
          <UntrustedText
            text={shown.text}
            source={line.answer ? 'brain' : 'assistant'}
            truncated={shown.truncated}
            inline
          />
        ) : null}
      </li>
    );
  }
  if (line.kind === 'party') {
    return (
      <li className="party" data-seq={line.seq}>
        <UntrustedText
          text={line.text.text}
          source="party"
          truncated={line.text.truncated}
          label={partyLabel}
          said={partyLabel === 'You' ? '' : undefined}
        />
        <NotStored stored={line.stored} />
        <Translation line={line} show={showTranslation} />
      </li>
    );
  }
  const prepared = openingPrepared === true && line.opening === true;
  return (
    <li
      className={line.kind === 'operator' ? 'cardea operator' : 'cardea'}
      data-seq={line.seq}
      {...(prepared ? { 'data-prepared': '' } : {})}
    >
      <span className="who">{line.kind === 'operator' ? 'Operator' : (receptionistLabel ?? 'Cardea')}</span>
      <span className="said">{line.text.text}</span>
      {prepared ? <span className="tag prepared">prepared, not said yet</span> : null}
      <NotStored stored={line.stored} />
      <Translation line={line} show={showTranslation} />
    </li>
  );
}

/** A line is redrawn only when what it shows changes; the reducer builds new objects on every event. */
function sameLine(a: LineItemProps, b: LineItemProps): boolean {
  const x = a.line;
  const y = b.line;
  if (a.partyLabel !== b.partyLabel || a.receptionistLabel !== b.receptionistLabel) return false;
  if (a.openingPrepared !== b.openingPrepared) return false;
  if (x.seq !== y.seq || x.kind !== y.kind) return false;
  if (x.kind === 'event' || y.kind === 'event') {
    return x.kind === 'event' && y.kind === 'event' && eventLineText(x) === eventLineText(y);
  }
  const shown = (p: LineItemProps, l: SpokenLine) => (p.showTranslation ? l.translation : undefined);
  const s = shown(a, x);
  const t = shown(b, y);
  const sameTranslation =
    s === t ||
    (s !== undefined &&
      t !== undefined &&
      s.language === t.language &&
      s.text.text === t.text.text &&
      s.text.truncated === t.text.truncated);
  return (
    sameTranslation && x.stored === y.stored && x.text.text === y.text.text && x.text.truncated === y.text.truncated
  );
}

const LineItem = memo(LineItemView, sameLine);

/** Retain ask order even if the second lookup completes first. */
export function PendingThoughts({ lines }: { lines: readonly Line[] }) {
  const pending = new Map<string, EventLine>();
  for (const line of lines) {
    if (line.kind !== 'event' || line.event !== 'thought' || !line.targetId) continue;
    if (['told', 'given_up', 'dropped'].includes(line.code)) pending.delete(line.targetId);
    else if (line.code === 'asked' || pending.has(line.targetId)) {
      const question = line.question ?? pending.get(line.targetId)?.question;
      pending.set(line.targetId, { ...line, ...(question ? { question } : {}) });
    }
  }
  if (!pending.size) return null;
  return (
    <ol aria-label="Pending questions">
      {Array.from(pending, ([id, line]) => (
        <li key={id}>
          {eventLineText(line)} {line.question && <UntrustedText {...line.question} inline />}
        </li>
      ))}
    </ol>
  );
}

/** The longest "New lines" is taken to glide. */
const GLIDE_MS = 800;

export function LiveTranscript({
  lines,
  showTranslations = true,
  partyLabel,
  receptionistLabel,
  announce = true,
  quiet = false,
  openingPrepared,
}: {
  lines: readonly Line[];
  /** Off while one speaks with it aloud: a screen reader reading each line would talk over the receptionist. */
  announce?: boolean;
  /** Whether lines show their translations; the panel's switch sets it. */
  showTranslations?: boolean;
  partyLabel?: string | undefined;
  receptionistLabel?: string | undefined;
  /** Only what was said: no lines on how it decided or what it thought over. */
  quiet?: boolean;
  /** The opening line waits for the guest: marked as prepared, not said (PANT-4933). */
  openingPrepared?: boolean;
}) {
  const ref = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);
  /** True while "New lines" glides to the end: the scrolls on the way are not the person scrolling away. */
  const gliding = useRef(false);
  const [unseen, setUnseen] = useState(false);
  const last = lines.at(-1)?.seq;

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a new last line arrives
  useLayoutEffect(() => {
    const log = ref.current;
    if (!log) return;
    if (pinned.current) log.scrollTop = log.scrollHeight;
    else setUnseen(true);
  }, [last]);

  // The log also shrinks and grows with what is under it (the controls); at the bottom it stays there.
  useEffect(() => {
    const log = ref.current;
    if (!log || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) log.scrollTop = log.scrollHeight;
    });
    observer.observe(log);
    return () => observer.disconnect();
  }, []);

  function onScroll() {
    const log = ref.current;
    if (!log) return;
    const near = log.scrollHeight - log.scrollTop - log.clientHeight <= NEAR_END;
    if (gliding.current && !near) return;
    gliding.current = false;
    pinned.current = near;
    if (near) setUnseen(false);
  }

  function toEnd() {
    const log = ref.current;
    pinned.current = true;
    setUnseen(false);
    if (!log) return;
    // "New lines" glides to the end (PANT-3618); with less motion asked it jumps.
    if (wantsMotion() && typeof log.scrollTo === 'function') {
      gliding.current = true;
      // A person who scrolls during the glide stops it; after this the scrolls are theirs again in any case.
      setTimeout(() => {
        gliding.current = false;
      }, GLIDE_MS);
      log.scrollTo({ top: log.scrollHeight, behavior: 'smooth' });
    } else log.scrollTop = log.scrollHeight;
  }

  return (
    <div className="live-log-wrap">
      <ol
        ref={ref}
        className="transcript live-log"
        role="log"
        aria-live={announce ? 'polite' : 'off'}
        aria-label="Transcript"
        onScroll={onScroll}
      >
        {(quiet ? lines.filter(isSaid) : lines).map((line) => (
          <LineItem
            key={line.seq}
            line={line}
            showTranslation={showTranslations}
            partyLabel={partyLabel}
            receptionistLabel={receptionistLabel}
            openingPrepared={openingPrepared}
          />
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
