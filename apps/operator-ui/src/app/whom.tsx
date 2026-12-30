// Whom a receptionist answers for (PANT-4260): a company, or a person. "Personal" is a choice of its own wherever a
// company is asked for or shown, with a name or without. The written form is the server's
// (`apps/receptionist/src/store/answers-for.ts`): "Personal", "Personal: Ann Example", or a company's name; a contract
// test keeps the two in step.
import { useId, useState } from 'react';

export const PERSONAL = 'Personal';
/** Said in place of a name where a sentence needs somebody. */
export const SOMEBODY = 'the person I answer for';

const PERSONAL_FORM = /^personal\s*(?::\s*(.*))?$/isu;

/** The person's own name, `''` for one who gave none, or undefined for a company. */
export function personOf(brand: string): string | undefined {
  const found = PERSONAL_FORM.exec(brand.trim());
  return found === null ? undefined : (found[1] ?? '').trim();
}

export const isPersonal = (brand: string): boolean => personOf(brand) !== undefined;

export const personalBrand = (name = ''): string => (name.trim() === '' ? PERSONAL : `${PERSONAL}: ${name.trim()}`);

/** Whom callers hear it answers for. */
export function spokenName(brand: string): string {
  const person = personOf(brand);
  return person === undefined ? brand : person || SOMEBODY;
}

/** `{answers_for}` filled in; for somebody without a name the words around it go too. */
export function fillAnswersFor(template: string, spoken: string): string {
  const said =
    spoken === SOMEBODY ? template.replace(/,?\s+(?:with|from|at|for|of)\s+\{answers_?for\}/giu, '') : template;
  return said.replaceAll('{answers_for}', spoken).replaceAll('{answersFor}', spoken);
}

const NAME_MAX = 60;

interface WhomFieldProps {
  /** The written form; empty while nothing is chosen, which is a company without a name yet. */
  value: string;
  onChange(brand: string): void;
  legend?: string;
  /** What the box for a company's name is called; null where the page asks for the company in its own way. */
  companyLabel?: string | null;
  disabled?: boolean;
  problem?: string | undefined;
}

/** "A company" or "Personal", and the name that belongs to the choice. */
export function WhomField({
  value,
  onChange,
  legend = 'Who is it for?',
  companyLabel = 'Name of the company',
  disabled = false,
  problem,
}: WhomFieldProps) {
  const id = useId();
  const person = personOf(value);
  const personal = person !== undefined;
  // Each choice keeps what was typed for it, so that looking at the other one loses nothing.
  const [company, setCompany] = useState(personal ? '' : value);
  const [own, setOwn] = useState(person ?? '');
  return (
    <fieldset className="choices whom" data-personal={personal}>
      <legend className="lbl">{legend}</legend>
      <label className="choice">
        <input
          type="radio"
          name={id}
          checked={!personal}
          disabled={disabled}
          onChange={() => onChange(isPersonal(company) ? '' : company)}
        />
        <span>
          <strong>A company</strong>
        </span>
      </label>
      <label className="choice">
        <input
          type="radio"
          name={id}
          checked={personal}
          disabled={disabled}
          onChange={() => {
            if (!personal) setCompany(value);
            onChange(personalBrand(own));
          }}
        />
        <span>
          <strong>{PERSONAL}</strong>
          <span className="small muted"> For you, not for a company</span>
        </span>
      </label>
      {!personal && companyLabel === null ? null : (
        <>
          <label className="lbl" htmlFor={`${id}-name`}>
            {personal ? 'Your name (optional)' : companyLabel}
          </label>
          <input
            id={`${id}-name`}
            className="field"
            autoComplete={personal ? 'name' : 'organization'}
            maxLength={NAME_MAX}
            value={personal ? own : value}
            disabled={disabled}
            aria-invalid={problem ? true : undefined}
            aria-describedby={`${id}-help`}
            onChange={(event) => {
              const typed = event.target.value;
              if (personal) {
                setOwn(typed);
                onChange(personalBrand(typed));
              } else {
                setCompany(typed);
                onChange(typed);
              }
            }}
          />
          {problem ? (
            <p id={`${id}-help`} className="field-problem" role="alert">
              {problem}
            </p>
          ) : (
            <p id={`${id}-help`} className="small muted">
              {personal
                ? 'Callers hear your name. Without one, your receptionist simply says who it is.'
                : 'Callers hear this name.'}
            </p>
          )}
        </>
      )}
    </fieldset>
  );
}
