// A button for an operation that may answer `confirm_required`. `run` receives a `confirm` function
// to pass to `client.call`; when the operation asks, the exact confirmation text is shown here and
// the client resends with `confirm` once the operator accepts. Declining changes nothing.
import { useEffect, useId, useRef, useState } from 'react';
import type { Confirm } from '../api/client';
import { Button, type ButtonVariant } from './Button';

export interface ConfirmButtonProps {
  label: string;
  /** The word on the button where the row already says what it is about; `label` stays its full name. */
  short?: string | undefined;
  run(confirm: Confirm): Promise<unknown>;
  variant?: ButtonVariant;
  disabled?: boolean;
}

export function ConfirmButton({ label, short, run, variant = 'primary', disabled = false }: ConfirmButtonProps) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const answer = useRef<((accepted: boolean) => void) | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const no = useRef<HTMLButtonElement>(null);
  const id = useId();
  const asked = asking !== null;
  const wasAsked = useRef(false);

  // The question takes the focus, on the answer that changes nothing; afterwards it goes back to the button.
  useEffect(() => {
    if (asked) {
      wasAsked.current = true;
      no.current?.focus();
    } else if (wasAsked.current && !busy) {
      wasAsked.current = false;
      if (document.activeElement === document.body) opener.current?.focus();
    }
  }, [asked, busy]);

  const confirm: Confirm = (text) =>
    new Promise<boolean>((resolve) => {
      answer.current = resolve;
      setAsking(text);
    });

  const reply = (accepted: boolean) => {
    answer.current?.(accepted);
    answer.current = null;
    setAsking(null);
  };

  const onClick = async () => {
    setBusy(true);
    try {
      await run(confirm);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        ref={opener}
        variant={variant}
        disabled={disabled || busy}
        onClick={onClick}
        aria-label={short ? label : undefined}
      >
        {short ?? label}
      </Button>
      {asking !== null ? (
        <div
          role="alertdialog"
          aria-modal="false"
          aria-label="Confirm"
          aria-describedby={`${id}-ask ${id}-text`}
          className="card confirm-here"
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            reply(false);
          }}
        >
          <p id={`${id}-ask`}>Are you sure?</p>
          <p id={`${id}-text`} className="dialog-text">
            {asking}
          </p>
          <div className="actions">
            <Button ref={no} variant="secondary" onClick={() => reply(false)}>
              Cancel
            </Button>
            <Button variant={variant} onClick={() => reply(true)}>
              Confirm
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );
}
