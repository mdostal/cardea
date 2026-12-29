// One wizard field, drawn from its kind alone: `text` and `number` are inputs, `choice` is a set of
// options, `multi` is a set of tick boxes and `boolean` is two options. Labels, help, choices and the yes/no wording all come from the
// step `wizard.next` returned; this file knows no field, capability or adapter by name. A `secret`
// field is never drawn here: StepForm hands it to SecretHandOff, which has no input.
//
// A choice shows each option by its plain label, with what it is for and its cost and speed below it
// (PANT-2740). The raw ids are behind a "Technical names" toggle, closed at first. Every value is
// shown as text, never as markup. A boolean marked `display: 'checkbox'` is one box instead, as in the
// integrations checklist (PANT-3161).
import { useId } from 'react';
import type { WizardChoiceOption, WizardFieldView } from '../api/operations';
import { WhomField } from '../app/whom';
import { WithLinks } from './WithLinks';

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
      <WithLinks text={text} />
    </p>
  ) : null;
}

/** A choice's options: as `wizard.next` worded them, or each choice as it is when it has no words. */
function choiceOptions(field: WizardFieldView): WizardChoiceOption[] {
  const choices = field.choices ?? [];
  // The planned options (PANT-3021) follow the built ones and are not among `choices`.
  const built = (field.options ?? []).filter((option) => option.planned === undefined);
  if (field.options !== undefined && built.length === choices.length) return field.options;
  return choices.map((choice) => ({ value: choice, label: choice }));
}

/** The ticked values of a `multi` answer. */
export function pickedOf(value: FieldValue): string[] {
  return typeof value === 'string' ? value.split(',').filter((id) => id !== '') : [];
}

/** The answer after one box changed, in the order of the choices. */
export function withPick(choices: readonly string[], picked: readonly string[], value: string, on: boolean): string {
  return choices.filter((choice) => (choice === value ? on : picked.includes(choice))).join(',');
}

export function Field({ field, value, onChange, problem }: FieldProps) {
  const id = useId();
  const helpId = `${id}-help`;
  const problemId = `${id}-problem`;
  const described = [field.help ? helpId : '', problem ? problemId : ''].filter(Boolean).join(' ') || undefined;

  if (field.kind === 'boolean' && field.display === 'checkbox') {
    return (
      <div className="wizard-field wizard-check" data-field={field.name} data-kind={field.kind}>
        <label className="opt" htmlFor={id}>
          <input
            id={id}
            type="checkbox"
            checked={value === true}
            onChange={(event) => onChange(event.currentTarget.checked)}
            aria-describedby={described}
            aria-invalid={problem ? true : undefined}
          />
          <span className="opt-text">
            <span>{field.label}</span>
            {field.help ? (
              <span id={helpId} className="small muted opt-about">
                {field.help}
              </span>
            ) : null}
          </span>
        </label>
        <Problem id={problemId} text={problem} />
      </div>
    );
  }

  if (field.kind === 'multi') {
    const picked = pickedOf(value);
    return (
      <fieldset data-field={field.name} data-kind={field.kind} aria-describedby={described}>
        <legend>{field.label}</legend>
        <Help id={helpId} text={field.help} />
        {choiceOptions(field).map((option) => (
          <label key={option.value} className="opt">
            <input
              type="checkbox"
              checked={picked.includes(option.value)}
              onChange={(event) =>
                onChange(withPick(field.choices ?? [], picked, option.value, event.currentTarget.checked))
              }
              aria-invalid={problem ? true : undefined}
            />
            <span className="opt-text">
              <span>{option.label}</span>
              {option.about ? <span className="small muted opt-about">{option.about}</span> : null}
            </span>
          </label>
        ))}
        <Problem id={problemId} text={problem} />
      </fieldset>
    );
  }

  if (field.kind === 'choice' || field.kind === 'boolean') {
    const options: {
      value: string | boolean;
      label: string;
      about?: string;
      note?: string;
      planned?: { ticket: string };
    }[] =
      field.kind === 'boolean'
        ? [
            { value: true, label: field.labels?.yes ?? 'Yes' },
            { value: false, label: field.labels?.no ?? 'No' },
          ]
        : choiceOptions(field);
    const technical = options.filter(
      (option): option is WizardChoiceOption =>
        typeof option.value === 'string' &&
        // Only an id is worth showing: "warm" under "Warm and friendly" tells nobody anything (PANT-3395).
        /[._-]/.test(option.value) &&
        option.planned === undefined &&
        option.value.toLowerCase() !== option.label.toLowerCase(),
    );
    return (
      <fieldset data-field={field.name} data-kind={field.kind} aria-describedby={described}>
        <legend>
          {field.label}
          {field.required || field.label.toLowerCase().includes('(optional)') ? null : (
            <span className="small muted"> (optional)</span>
          )}
        </legend>
        <Help id={helpId} text={field.help} />
        {options.map((option) =>
          option.planned === undefined ? (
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
          ) : (
            // Planned, not built yet (PANT-3021): shown after the built ones, greyed, never selectable. Its
            // words are text; the ticket says what builds it.
            <label key={String(option.value)} className="opt" data-planned="true">
              <input type="radio" name={`${id}-${field.name}`} checked={false} disabled aria-disabled="true" readOnly />
              <span className="opt-text">
                <span>{option.label}</span>
                <span className="opt-planned">
                  Planned, not built yet · <span data-ticket>{option.planned.ticket}</span>
                </span>
                {option.about ? <span className="small muted opt-about">{option.about}</span> : null}
              </span>
            </label>
          ),
        )}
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

  // Whom it answers for: a company, or Personal as a choice of its own (PANT-4260).
  if (field.name === 'brand')
    return (
      <div className="wizard-field" data-field={field.name} data-kind={field.kind}>
        <WhomField
          value={typeof value === 'string' ? value : ''}
          onChange={onChange}
          legend="It answers for"
          companyLabel={field.label}
          problem={problem}
        />
      </div>
    );

  return (
    <div className="wizard-field" data-field={field.name} data-kind={field.kind}>
      <label className="lbl" htmlFor={id}>
        {field.label}
        {field.required || field.label.toLowerCase().includes('(optional)') ? null : (
          <span className="small muted"> (optional)</span>
        )}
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
