// A new receptionist's calendar link, the one protected value the browser may take (D41). It is a
// password box, kept in this page's memory only and sent once, with the setup itself. The calendar
// then waits as a pending approval: nothing of it is used, and the link is kept secret, until a person
// approves it at the terminal. Left empty, the calendar is set up at the terminal later.
import { useId } from 'react';
import type { WizardFieldView } from '../api/operations';
import { StatusLine } from '../components/StatusLine';

export const HELD_NOTE = 'Kept secret until approved';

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
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-describedby={`${id}-note`}
      />
      <p id={`${id}-note`} className="small muted field-help">
        It is sent once, with the setup. The calendar then waits for your approval at the terminal: until you run cardea
        approve, nothing of it is used and the link is not shown anywhere.
      </p>
      {value === '' ? (
        <StatusLine tone="info">Left empty, the calendar is set up at the terminal later.</StatusLine>
      ) : null}
    </section>
  );
}
