// The confirmation of a live control: a sheet from the bottom on a phone, a centred card on a wide
// screen. It shows the exact text the operation asked to have confirmed, which the client sends back
// word for word, and two buttons. It is a native modal dialog: focus stays in it, Escape cancels, and
// focus goes back to the control afterwards. An answer sends the sheet back the way it came before it goes (PANT-3618),
// unless less motion was asked for; the answer is given once, however many presses or Escapes come during the way back.
import { useId, useLayoutEffect, useRef } from 'react';
import { useLeave } from '../app/motion';
import { Button, type ButtonVariant } from '../components/Button';

export interface ConfirmSheetProps {
  /** The question in a few words, such as "Put this call through to Front desk?". */
  title: string;
  /** What will happen, in one sentence. */
  detail: string;
  /** The exact confirmation text from the operation. */
  text: string;
  /** The label of the button that goes ahead. */
  action: string;
  variant?: ButtonVariant;
  onAnswer(accepted: boolean): void;
}

export function ConfirmSheet({ title, detail, text, action, variant = 'primary', onAnswer }: ConfirmSheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const danger = variant === 'danger';
  const leave = useLeave(ref);
  const answered = useRef(false);
  const answer = (accepted: boolean) => {
    if (answered.current) return;
    answered.current = true;
    leave(() => onAnswer(accepted));
  };

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    // The button that cannot be undone is never the one under a stray Enter.
    dialog.querySelector<HTMLButtonElement>(danger ? '[data-answer="no"]' : '[data-answer="yes"]')?.focus();
    return () => dialog.close();
  }, [danger]);

  return (
    <dialog
      ref={ref}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-detail ${id}-text`}
      className="confirm-sheet"
      onCancel={(event) => {
        event.preventDefault();
        answer(false);
      }}
      onClose={() => {
        // Browsers let a second Escape close the dialog without asking; that is a no as well, and it goes at once.
        if (ref.current?.open || answered.current) return;
        answered.current = true;
        onAnswer(false);
      }}
    >
      <h2 id={`${id}-title`}>{title}</h2>
      <p id={`${id}-detail`}>{detail}</p>
      <p id={`${id}-text`} className="dialog-text">
        {text}
      </p>
      <div className="sheet-actions">
        <Button variant="secondary" data-answer="no" onClick={() => answer(false)}>
          Cancel
        </Button>
        <Button variant={variant} data-answer="yes" onClick={() => answer(true)}>
          {action}
        </Button>
      </div>
    </dialog>
  );
}
