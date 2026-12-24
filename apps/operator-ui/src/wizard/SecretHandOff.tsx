// A `secret` field is never an input in the browser (B6b.22, D41): the step says so, shows the exact
// terminal command `wizard.next` named for it, and turns to a tick once `wizard.next` reports the
// value held. While the value is missing and the page is visible, it asks again every five seconds.
// It only ever learns whether a value is held, never the value.
import { useEffect } from 'react';
import type { WizardFieldView, WizardNext } from '../api/operations';
import { StatusLine } from '../components/StatusLine';

export const SECRET_NOTE = 'Secrets are typed at a terminal, never in a browser';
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

  return (
    <section className="card secret-hand-off" data-field={field.name} aria-label={`${field.label}: needs the terminal`}>
      <h3>{field.label}: needs the terminal</h3>
      <p className="handoff-text">{SECRET_NOTE}. Run:</p>
      <pre className="command">
        <code>{held?.command ?? ''}</code>
      </pre>
      {held?.present ? (
        <StatusLine tone="ok">Set</StatusLine>
      ) : held?.at_approval ? (
        <StatusLine tone="info">Or type it in the page when you approve this change.</StatusLine>
      ) : held?.after_apply ? (
        <StatusLine tone="info">Run it once the receptionist is created; setup goes on without it.</StatusLine>
      ) : (
        <StatusLine tone="warn">Not set yet. This box shows a tick when it is set.</StatusLine>
      )}
    </section>
  );
}
