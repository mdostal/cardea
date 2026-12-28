// A `secret` field is never an input in the browser (B6b.22, D41): the step says so, keeps the exact
// terminal command `wizard.next` named for it closed under "At a terminal" (PANT-3649), and turns to a tick once `wizard.next` reports the
// value held. While the value is missing and the page is visible, it asks again every five seconds.
// It only ever learns whether a value is held, never the value. For a new receptionist the page after setup
// takes the key (PANT-3412), so the step only says that (PANT-3452).
import { useEffect } from 'react';
import type { WizardFieldView, WizardNext } from '../api/operations';
import { AtATerminal } from '../components/AtATerminal';
import { StatusLine } from '../components/StatusLine';

export const SECRET_NOTE = 'No page in setup takes this secret yet; a browser never shows one';
export const KEY_NEXT =
  'Nothing to do here: you paste this key on the page after setup. Have it ready, or add it later.';
export const POLL_MS = 5000;

export type ProtectedValue = WizardNext['protected_values'][number];

export interface SecretHandOffProps {
  field: WizardFieldView;
  /** What `wizard.next` said about this field; absent until it has answered. */
  held: ProtectedValue | undefined;
  /** Asks `wizard.next` again; the new answer comes back through `held`. */
  refresh(): void;
}

function visible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

export function SecretHandOff({ field, held, refresh }: SecretHandOffProps) {
  const waiting = held !== undefined && !held.present && !held.after_apply && !held.at_approval;

  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      if (visible()) refresh();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, refresh]);

  if (held?.after_apply && !held.present) {
    return (
      <section className="card secret-hand-off" data-field={field.name} aria-label={field.label}>
        <h3>{field.label}</h3>
        <p className="handoff-text">{KEY_NEXT}</p>
      </section>
    );
  }

  return (
    <section className="card secret-hand-off" data-field={field.name} aria-label={`${field.label}: not typed here`}>
      <h3>{field.label}</h3>
      <p className="handoff-text">{SECRET_NOTE}.</p>
      <AtATerminal command={held?.command ?? ''} />
      {held?.present ? (
        <StatusLine tone="ok">Set</StatusLine>
      ) : held?.at_approval ? (
        <StatusLine tone="info">Type it in the page when you approve this change, on the Approvals page.</StatusLine>
      ) : (
        <StatusLine tone="warn">Not set yet. This box shows a tick when it is set.</StatusLine>
      )}
    </section>
  );
}
