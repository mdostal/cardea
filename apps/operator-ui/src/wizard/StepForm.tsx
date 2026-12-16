// One wizard step on one screen: its title and help, one Field per field it asks, a SecretHandOff
// for each `secret` field, the problems `wizard.next` reported beside their fields, and Back and
// Next. A `silent` field is not shown; it keeps its default, as at the terminal. Nothing here checks
// an answer: the plan's own rules, through `wizard.next`, are the only validation.
import type { FormEvent } from 'react';
import type { WizardAnswers, WizardNext, WizardStepView } from '../api/operations';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { Field } from './Field';
import { waitsForProtectedValue } from './protected-values';
import { SecretHandOff } from './SecretHandOff';

export interface StepFormProps {
  step: WizardStepView;
  answers: WizardAnswers;
  onChange(name: string, value: string | boolean): void;
  /** The problems to show: those `wizard.next` reported for this step after its Next. */
  problems: WizardNext['problems'];
  protectedValues: WizardNext['protected_values'];
  refresh(): void;
  onNext(skip?: boolean): void;
  /** Answers this step and the rest as Next would, with their starting answers, up to the review. */
  onReview?: () => void;
  onBack?: () => void;
  busy?: boolean;
}

export function StepForm({
  step,
  answers,
  onChange,
  problems,
  protectedValues,
  refresh,
  onNext,
  onReview,
  onBack,
  busy = false,
}: StepFormProps) {
  const problemOf = (name: string) =>
    problems
      .filter((problem) => problem.field === name)
      .map((problem) => problem.message)
      .join(' ') || undefined;
  const stepProblems = problems.filter((problem) => problem.field === null);
  // A required protected value has to be held (or wait for apply) before the step can go on.
  const secretMissing = waitsForProtectedValue(step, { protected_values: protectedValues });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    onNext();
  };

  return (
    <form className="step-form" onSubmit={submit} aria-labelledby="step-title" noValidate>
      <h2 id="step-title">{step.title}</h2>
      {step.help ? <p className="step-help">{step.help}</p> : null}
      {step.fields.map((field) => {
        if (field.silent || field.name === step.skipField) return null;
        if (field.kind === 'secret') {
          return (
            <SecretHandOff
              key={field.name}
              field={field}
              held={protectedValues.find((value) => value.field === field.name)}
              refresh={refresh}
            />
          );
        }
        return (
          <Field
            key={field.name}
            field={field}
            value={answers[field.name]}
            onChange={(value) => onChange(field.name, value)}
            problem={problemOf(field.name)}
          />
        );
      })}
      {stepProblems.map((problem) => (
        <StatusLine key={problem.message} tone="bad">
          {problem.message}
        </StatusLine>
      ))}
      <div className="actions">
        {onBack ? (
          <Button variant="secondary" onClick={onBack} disabled={busy}>
            Back
          </Button>
        ) : (
          <span />
        )}
        {step.skipField ? (
          <Button variant="secondary" disabled={busy} onClick={() => onNext(true)}>
            Skip for now
          </Button>
        ) : null}
        {onReview ? (
          <Button variant="secondary" disabled={busy || secretMissing} onClick={onReview}>
            Skip to review
          </Button>
        ) : null}
        <Button type="submit" disabled={busy || secretMissing}>
          {step.skipField ? 'Set up now' : 'Next'}
        </Button>
      </div>
    </form>
  );
}
