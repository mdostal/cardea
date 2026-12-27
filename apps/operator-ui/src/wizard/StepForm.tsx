// One wizard step on one screen: its title and help, one Field per field it asks, a SecretHandOff
// for each `secret` field (a HeldSecret for a new receptionist's calendar link), the problems `wizard.next` reported beside their fields, and Back and
// Next. A `silent` field is not shown; it keeps its default, as at the terminal. Nothing here checks
// an answer: the plan's own rules, through `wizard.next`, are the only validation. A choice's two
// buttons read its skip field's own labels; "How it is built" lists its pieces, each marked when it
// is the recommended one.
import type { FormEvent } from 'react';
import type { WizardAnswers, WizardNext, WizardStepView } from '../api/operations';
import { AtATerminal } from '../components/AtATerminal';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { Field } from './Field';
import { HeldSecret } from './HeldSecret';
import { PickGrid } from './PickGrid';
import { waitsForProtectedValue } from './protected-values';
import { SecretHandOff } from './SecretHandOff';
import { StackList } from './StackList';
import { WithLinks } from './WithLinks';

export interface StepFormProps {
  step: WizardStepView;
  answers: WizardAnswers;
  onChange(name: string, value: string | boolean): void;
  /** The problems to show: those `wizard.next` reported for this step after its Next. */
  problems: WizardNext['problems'];
  protectedValues: WizardNext['protected_values'];
  /** The values typed for protected fields held for approval; never part of `answers`. */
  heldValues?: Readonly<Record<string, string>>;
  onHeldChange?(name: string, value: string, label: string): void;
  refresh(): void;
  onNext(skip?: boolean): void;
  /** Answers this step and the rest as Next would, with their starting answers, up to the review. */
  onReview?: () => void;
  onBack?: () => void;
  busy?: boolean;
}

/**
 * A help line that sends a person to a terminal (PANT-3649): one with a `cardea` command, or one that says a
 * change is made at a terminal. The recording paths' "Typing at the terminal" names a channel, not a step to take.
 */
const TERMINAL_LINE = /`?\bcardea [a-z]|(?<!Typing )\b(?:at|in) (?:the|a|this) terminal\b/i;

/**
 * A step's help split for the page: the lines a person reads, and the lines kept closed under "At a terminal".
 * The same help reads in full at the terminal; on the page those lines are what no page does yet, or what is
 * decided at a terminal on purpose (D41), listed in `docs/operator-ui.md`.
 */
export function pageHelp(text: string): { page: string; terminal: string[] } {
  const page: string[] = [];
  const terminal: string[] = [];
  for (const line of text.split('\n')) (TERMINAL_LINE.test(line) ? terminal : page).push(line);
  return { page: page.join('\n'), terminal };
}

/** Unwrap terminal prose; a line that ends a sentence stays a line of its own, as do paragraphs and lists. */
function browserHelp(text: string, slug: string | boolean | undefined) {
  return text
    .replaceAll('`', '')
    .replaceAll('<slug>', typeof slug === 'string' ? slug : 'your-short-name')
    .replace(/Press Enter for /gi, 'Choose ')
    .replace(/Press Enter to leave a line out/gi, 'Leave a line blank to omit it')
    .replace(/Press Enter to/gi, 'Choose No to')
    .replace(/([^\n])(?<![.!?:]["”)]?)\n(?!\n|\s*([-*•]|\d+\. )| {2})/g, '$1 ');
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
  const fullHelp = step.stack ? step.help?.split('\n')[0] : step.help;
  // Unwrapped first, so a sentence broken over two lines moves as one.
  const { page: help, terminal: terminalHelp } = pageHelp(browserHelp(fullHelp ?? '', answers.slug));
  // On "How it is built" the recommended set is the primary button and what Enter takes; choosing each
  // piece is the expert path (PANT-3162, walkthrough #12).
  const recommendedFirst = step.stack !== undefined && step.skipField !== undefined;

  const inGrid = new Set((step.grid?.rows ?? []).flatMap((row) => [row.pick, row.usual]));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    onNext(recommendedFirst ? true : undefined);
  };

  return (
    <form className="step-form" onSubmit={submit} aria-labelledby="step-title" noValidate>
      <h2 id="step-title">{step.title}</h2>
      {help ? (
        <p className="step-help">
          <WithLinks text={help} />
        </p>
      ) : null}
      {terminalHelp.length > 0 ? (
        <AtATerminal className="step-help">
          {terminalHelp.map((line) => (
            <p key={line} className="small">
              {line}
            </p>
          ))}
        </AtATerminal>
      ) : null}
      {step.stack ? <StackList rows={step.stack} /> : null}
      {step.grid ? <PickGrid step={step} answers={answers} onChange={onChange} problemOf={problemOf} /> : null}
      {step.fields.map((field) => {
        if (field.silent || field.name === step.skipField || inGrid.has(field.name)) return null;
        if (field.kind === 'secret') {
          const held = protectedValues.find((value) => value.field === field.name);
          if (held?.held_for_approval && onHeldChange) {
            return (
              <HeldSecret
                key={field.name}
                field={field}
                value={heldValues[field.name] ?? ''}
                onChange={(value) => onHeldChange(field.name, value, field.label)}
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
          <Button
            variant="secondary"
            disabled={busy || (recommendedFirst && secretMissing)}
            onClick={() => onNext(recommendedFirst ? undefined : true)}
          >
            {recommendedFirst ? goText : skipText}
          </Button>
        ) : null}
        {onReview ? (
          <Button variant="secondary" disabled={busy || secretMissing} onClick={onReview}>
            Skip to review
          </Button>
        ) : null}
        <Button type="submit" disabled={busy || (!recommendedFirst && secretMissing)}>
          {recommendedFirst ? skipText : goText}
        </Button>
      </div>
    </form>
  );
}

function capitalized(text: string | undefined): string | undefined {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : undefined;
}
