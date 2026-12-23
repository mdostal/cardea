// A new receptionist's calendar sign-in (a link, a key or a password), the one protected value the browser
// may take (D41). It is a password box, kept in this page's memory only and sent once, with the setup
// itself. The calendar then waits as a pending approval: nothing of it is used, and the value is kept
// secret, until a person approves it at the terminal. Left empty, the calendar is set up at the terminal later.
import { useId } from 'react';
import type { WizardFieldView } from '../api/operations';
import { StatusLine } from '../components/StatusLine';

export const HELD_NOTE = 'Kept secret until approved';
/** The review card that names the values held for approval. */
export const HELD_CARD_TITLE = 'Waiting for approval at the terminal';

/** What the field holds, in the note's words (PANT-3165): "the key", not "the link", for a Cal.com key. */
export function heldWhat(field: Pick<WizardFieldView, 'name' | 'label'>): string {
  const words = `${field.label} ${field.name}`.toLowerCase();
  if (/\bkey\b|_key\b/u.exec(words)) return 'the key';
  if (words.includes('token')) return 'the token';
  if (words.includes('password')) return 'the password';
  if (/link|url|address|feed/u.exec(words)) return 'the link';
  return 'the value';
}

export interface HeldSecretProps {
  field: WizardFieldView;
  value: string;
  onChange(value: string): void;
}

export function HeldSecret({ field, value, onChange }: HeldSecretProps) {
  const id = useId();
  return (
    <section className="card secret-hand-off held-secret" data-field={field.name} aria-label={field.label}>
      <label htmlFor={id}>
        {field.label} <span className="small muted">({HELD_NOTE.toLowerCase()})</span>
      </label>
      <input
        id={id}
        className="field"
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-describedby={`${id}-note`}
      />
      <p id={`${id}-note`} className="small muted field-help">
        It is sent once, with the setup. The calendar then waits for your approval at the terminal: until you run cardea
        approve, nothing of it is used and {heldWhat(field)} is not shown anywhere.
      </p>
      {value === '' ? (
        <StatusLine tone="info">Left empty, the calendar is set up at the terminal later.</StatusLine>
      ) : null}
    </section>
  );
}
