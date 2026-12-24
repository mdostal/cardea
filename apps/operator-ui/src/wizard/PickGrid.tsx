// The "who does what" step as one table (PANT-3395): a row per role, a column per assistant, a tick for who
// may do it, and in each ticked cell which one is the usual one. The rows and their two fields come from the
// step (`grid`); the assistants are the choices of its first field. On a narrow screen each row becomes a
// card with the assistants listed under the role. Every name is shown as text.
import { useId } from 'react';
import type { WizardAnswers, WizardStepView } from '../api/operations';
import { pickedOf, withPick } from './Field';

export interface PickGridProps {
  step: WizardStepView;
  answers: WizardAnswers;
  onChange(name: string, value: string | boolean): void;
  problemOf(name: string): string | undefined;
}

export function PickGrid({ step, answers, onChange, problemOf }: PickGridProps) {
  const id = useId();
  const rows = step.grid?.rows ?? [];
  const field = (name: string) => step.fields.find((one) => one.name === name);
  const columns = field(rows[0]?.pick ?? '')?.options ?? [];

  return (
    <table className="pick-grid">
      <thead>
        <tr>
          <th scope="col">Role</th>
          {columns.map((column) => (
            <th key={column.value} scope="col">
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const picked = pickedOf(answers[row.pick]);
          const usual = answers[row.usual];
          const problem = problemOf(row.pick) ?? problemOf(row.usual);
          const tick = (value: string, on: boolean) => {
            const next = withPick(field(row.pick)?.choices ?? [], picked, value, on);
            onChange(row.pick, next);
            // The usual one is always one of the ticked: the first, until another is chosen.
            const left = pickedOf(next);
            if (typeof usual !== 'string' || !left.includes(usual)) onChange(row.usual, left[0] ?? '');
          };
          return (
            <tr key={row.pick} data-field={row.pick}>
              <th scope="row">
                {row.label}
                {problem ? (
                  <span className="field-problem" role="alert">
                    {problem}
                  </span>
                ) : null}
              </th>
              {columns.map((column) => {
                const on = picked.includes(column.value);
                return (
                  <td key={column.value}>
                    <label className="pick">
                      <input
                        type="checkbox"
                        aria-label={`${column.label} may do ${row.label}`}
                        checked={on}
                        onChange={(event) => tick(column.value, event.currentTarget.checked)}
                      />
                      <span className="pick-name">{column.label}</span>
                    </label>
                    {on && picked.length > 1 ? (
                      <label className="pick small">
                        <input
                          type="radio"
                          name={`${id}-${row.usual}`}
                          aria-label={`${column.label} is the usual one for ${row.label}`}
                          checked={usual === column.value}
                          onChange={() => onChange(row.usual, column.value)}
                        />
                        <span>Usual one</span>
                      </label>
                    ) : null}
                  </td>
                );
              })}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
