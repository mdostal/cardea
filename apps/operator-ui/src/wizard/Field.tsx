// One wizard field, drawn from its kind alone: `text` and `number` are inputs, `choice` is a set of
// options, `boolean` is two options. Labels, help, choices and the yes/no wording all come from the
// step `wizard.next` returned; this file knows no field, capability or adapter by name. A `secret`
// field is never drawn here: StepForm hands it to SecretHandOff, which has no input.
//
// A choice shows each option by its plain label, with what it is for and its cost and speed below it
// (PANT-2740). The raw ids are behind a "Technical names" toggle, closed at first. Every value is
// shown as text, never as markup.
import { useId } from 'react';
import type { WizardChoiceOption, WizardFieldView } from '../api/operations';

export type FieldValue = string | boolean | undefined;

export interface FieldProps {
  field: WizardFieldView;
  value: FieldValue;
  onChange(value: string | boolean): void;
  /** Why the last answer was not taken, shown as fixed text beside the field. */
  problem?: string;
}

function Problem({ id, text }: { id: string; text: string | undefined }) {
  return text ? (
    <p id={id} className="field-problem" role="alert">
      {text}
    </p>
  ) : null;
}

function Help({ id, text }: { id: string; text: string | undefined }) {
  return text ? (
    <p id={id} className="small muted field-help">
      {text}
    </p>
  ) : null;
}

/** A choice's options: as `wizard.next` worded them, or each choice as it is when it has no words. */
function choiceOptions(field: WizardFieldView): WizardChoiceOption[] {
  if (field.options !== undefined && field.options.length === (field.choices ?? []).length) return field.options;
  return (field.choices ?? []).map((choice) => ({ value: choice, label: choice }));
}

export function Field({ field, value, onChange, problem }: FieldProps) {
  const id = useId();
  const helpId = `${id}-help`;
  const problemId = `${id}-problem`;
  const described = [field.help ? helpId : '', problem ? problemId : ''].filter(Boolean).join(' ') || undefined;

  if (field.kind === 'choice' || field.kind === 'boolean') {
    const options: { value: string | boolean; label: string; about?: string; note?: string }[] =
      field.kind === 'boolean'
        ? [
            { value: true, label: field.labels?.yes ?? 'Yes' },
            { value: false, label: field.labels?.no ?? 'No' },
          ]
        : choiceOptions(field);
    const technical = options.filter(
      (option): option is WizardChoiceOption =>
        typeof option.value === 'string' && option.value.toLowerCase() !== option.label.toLowerCase(),
    );
    return (
      <fieldset data-field={field.name} data-kind={field.kind} aria-describedby={described}>
        <legend>
          {field.label}
          {field.required ? null : <span className="small muted"> (optional)</span>}
        </legend>
        <Help id={helpId} text={field.help} />
        {options.map((option) => (
          <label key={String(option.value)} className="opt">
            <input
              type="radio"
              name={`${id}-${field.name}`}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
              aria-invalid={problem ? true : undefined}
            />
            <span className="opt-text">
              <span>{option.label}</span>
              {option.about ? <span className="small muted opt-about">{option.about}</span> : null}
              {option.note ? <span className="small muted opt-note">{option.note}</span> : null}
            </span>
          </label>
        ))}
        {technical.length > 0 ? (
          <details className="technical-names small muted">
            <summary>Technical names</summary>
            <ul>
              {technical.map((option) => (
                <li key={option.value}>
                  {option.label}: <code>{option.value}</code>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        <Problem id={problemId} text={problem} />
      </fieldset>
    );
  }

  return (
    <div className="wizard-field" data-field={field.name} data-kind={field.kind}>
      <label className="lbl" htmlFor={id}>
        {field.label}
        {field.required ? null : <span className="small muted"> (optional)</span>}
      </label>
      <Help id={helpId} text={field.help} />
      <input
        id={id}
        className="field"
        type={field.kind === 'number' ? 'number' : 'text'}
        inputMode={field.kind === 'number' ? 'decimal' : undefined}
        autoComplete="off"
        value={typeof value === 'string' ? value : ''}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={problem ? true : undefined}
        aria-describedby={described}
      />
      <Problem id={problemId} text={problem} />
    </div>
  );
}
