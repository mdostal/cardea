// One line for Cardea to say to the caller, word for word. Enter sends, Shift and Enter makes a new
// line, Escape clears. After a send the box is empty and off for two seconds, the server's own limit;
// it stays focused, so a phone keeps its keyboard up. The line is not added to the transcript here: it
// shows there when `reply.spoken` says the caller heard it. A line that was refused comes back into
// the box.
import { type KeyboardEvent, type Ref, useEffect, useId, useRef, useState } from 'react';
import { Button } from '../components/Button';

/** The longest line, in characters as a person counts them; the server's limit. */
export const SAY_MAX = 500;
/** How long the box is off after a send. */
export const SAY_PAUSE_MS = 2_000;

export interface SayBoxProps {
  /** Sends the line; resolves false when it was not spoken. */
  onSay(line: string): Promise<boolean>;
  /** Why the box is off on this call; null when it works. */
  unavailable: string | null;
  ref?: Ref<HTMLTextAreaElement>;
}

export function SayBox({ onSay, unavailable, ref }: SayBoxProps) {
  const id = useId();
  const [line, setLine] = useState('');
  const [waiting, setWaiting] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
    };
  }, []);

  const length = Array.from(line).length;
  const tooLong = length > SAY_MAX;
  const off = unavailable !== null || waiting;
  const ready = !off && !tooLong && line.trim() !== '';

  const send = async () => {
    if (!ready) return;
    const sent = line;
    setLine('');
    setWaiting(true);
    const spoken = await onSay(sent);
    if (!mounted.current) return;
    if (!spoken) {
      setLine(sent);
      setWaiting(false);
      return;
    }
    // Counted from the answer, so the next line is never too early for the server.
    timer.current = setTimeout(() => setWaiting(false), SAY_PAUSE_MS);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter that only accepts a suggestion of an input method is not a send.
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void send();
    } else if (event.key === 'Escape' && !off) {
      setLine('');
    }
  };

  return (
    <form
      className="say"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <label className="sr-only" htmlFor={`${id}-line`}>
        Type a line for Cardea to say
      </label>
      <textarea
        ref={ref}
        id={`${id}-line`}
        className="field"
        rows={1}
        value={line}
        placeholder={unavailable === null ? 'Type a line for Cardea to say' : 'Typing a line is not available'}
        enterKeyHint="send"
        autoComplete="off"
        disabled={unavailable !== null}
        readOnly={waiting}
        aria-disabled={off}
        aria-invalid={tooLong}
        aria-describedby={`${id}-hint`}
        onChange={(event) => setLine(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <Button type="submit" disabled={!ready}>
        Send
      </Button>
      <p id={`${id}-hint`} className="say-hint">
        <span>{unavailable ?? (waiting ? 'Ready again in two seconds.' : 'Enter sends, Escape clears.')}</span>
        <span className={tooLong ? 'say-count bad' : 'say-count'}>
          {length}/{SAY_MAX}
          {tooLong ? ' too long' : ''}
        </span>
      </p>
    </form>
  );
}
