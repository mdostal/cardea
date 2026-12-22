// One wizard step on one screen: its title and help, one Field per field it asks, a SecretHandOff
// for each `secret` field (a HeldSecret for a new receptionist's calendar link), the problems `wizard.next` reported beside their fields, and Back and
// Next. A `silent` field is not shown; it keeps its default, as at the terminal. Nothing here checks
// an answer: the plan's own rules, through `wizard.next`, are the only validation. A choice's two
// buttons read its skip field's own labels; "How it is built" lists its pieces, each marked when it
// is the recommended one.
import type { FormEvent } from 'react';
import type { WizardAnswers, WizardNext, WizardStepView } from '../api/operations';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { Field } from './Field';
import { HeldSecret } from './HeldSecret';
import { waitsForProtectedValue } from './protected-values';
import { SecretHandOff } from './SecretHandOff';
import { StackList } from './StackList';

export interface StepFormProps {
  step: WizardStepView;
  answers: WizardAnswers;
  onChange(name: string, value: string | boolean): void;
  /** The problems to show: those `wizard.next` reported for this step after its Next. */
  problems: WizardNext['problems'];
  protectedValues: WizardNext['protected_values'];
  /** The values typed for protected fields held for approval; never part of `answers`. */
  heldValues?: Readonly<Record<string, string>>;
  onHeldChange?(name: string, value: string): void;
  refresh(): void;
  onNext(skip?: boolean): void;
  /** Answers this step and the rest as Next would, with their starting answers, up to the review. */
  onReview?: () => void;
  onBack?: () => void;
  busy?: boolean;
}

/** Unwrap terminal prose while retaining paragraph and list boundaries. */
function browserHelp(text: string, slug: string | boolean | undefined) {
  return text
    .replaceAll('`', '')
    .replaceAll('<slug>', typeof slug === 'string' ? slug : 'your-short-name')
    .replace(/Press Enter for /gi, 'Choose ')
    .replace(/Press Enter to leave a line out/gi, 'Leave a line blank to omit it')
    .replace(/Press Enter to/gi, 'Choose No to')
    .replace(/([^\n])\n(?!\n|\s*([-*•]|\d+\. )| {2})/g, '$1 ');
}

export function StepForm({
  step,
  answers,
  onChange,
  problems,
  protectedValues,
  heldValues = {},
  onHeldChange,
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

  // The skip field's labels name the two buttons ("Skip for now" / "Set up now", "Use the recommended
  // set" / "Choose each piece"); a field without them keeps the usual names.
  const skipLabels = step.fields.find((field) => field.name === step.skipField)?.labels;
  const skipText = capitalized(skipLabels?.yes) ?? 'Skip for now';
  const goText = step.skipField ? (capitalized(skipLabels?.no) ?? 'Set up now') : 'Next';
  // With a stack list, the help's first line introduces it; the rest is the same list as text.
  const help = step.stack ? step.help?.split('\n')[0] : step.help;

  // The account step has only secrets. On first setup wizard.next defers both to the same command.
  const plivo =
    step.id === 'numbers.plivo.number'
      ? protectedValues.find((value) => value.field === 'numbers.plivo.AUTH_ID' && value.after_apply)
      : undefined;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    onNext();
  };

  return (
    <form className="step-form" onSubmit={submit} aria-labelledby="step-title" noValidate>
      <h2 id="step-title">{step.title}</h2>
      {help ? <p className="step-help">{browserHelp(help, answers.slug)}</p> : null}
      {plivo ? (
        <section className="card secret-hand-off">
          <h3>Plivo account</h3>
          <p>
            After setup, run this command in a terminal and enter your Plivo Auth ID and Auth Token from the Plivo
            dashboard when asked.
          </p>
          <pre className="command">
            <code>{plivo.command}</code>
          </pre>
        </section>
      ) : null}
      {step.stack ? <StackList rows={step.stack} /> : null}
      {step.fields.map((field) => {
        if (field.silent || field.name === step.skipField) return null;
        if (field.kind === 'secret') {
          const held = protectedValues.find((value) => value.field === field.name);
          if (held?.held_for_approval && onHeldChange) {
            return (
              <HeldSecret
                key={field.name}
                field={field}
                value={heldValues[field.name] ?? ''}
                onChange={(value) => onHeldChange(field.name, value)}
              />
            );
          }
          return <SecretHandOff key={field.name} field={field} held={held} refresh={refresh} />;
        }
        return (
          <Field
            key={field.name}
            field={field.help ? { ...field, help: browserHelp(field.help, answers.slug) } : field}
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
            {skipText}
          </Button>
        ) : null}
        {onReview ? (
          <Button variant="secondary" disabled={busy || secretMissing} onClick={onReview}>
            Skip to review
          </Button>
        ) : null}
        <Button type="submit" disabled={busy || secretMissing}>
          {goText}
        </Button>
      </div>
    </form>
  );
}

function capitalized(text: string | undefined): string | undefined {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : undefined;
}
