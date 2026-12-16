// The browser front end of the setup wizard: the third, after the interactive terminal and the
// answers file, over the same plan (D16 to D19). Every step comes from `wizard.next`, which builds
// the foundation plan from the answers so far; this screen draws the step it names, sends the
// answers back on Next and shows what the plan's own rules said. It has no plan, no rule and no
// adapter of its own.
//
// The draft answers live in this component's memory only: never in localStorage, sessionStorage, a
// cookie or the address. A protected value is never an answer here (SecretHandOff). Applying runs the
// existing operations: `receptionist.add` with the whole answers document for a new receptionist
// (one transactional apply, so a retry never adds it twice), `settings.wizard` for one capability.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CallResult, Confirm } from '../api/client';
import type { WizardAnswers, WizardNext, WizardStepView } from '../api/operations';
import { useServices } from '../app/services';
import { StatusLine } from '../components/StatusLine';
import { waitsForProtectedValue } from './protected-values';
import { Review } from './Review';
import { StepForm } from './StepForm';

export interface WizardProps {
  /** The receptionist being reconfigured; left out to set up a new one. */
  slug?: string;
  /** Reconfigure only this capability (needs `slug`). */
  capability?: string;
}

/** The answer a step starts from: an earlier answer, else the default, else the suggestion. */
function withStarts(step: WizardStepView, answers: WizardAnswers): WizardAnswers {
  const next = { ...answers };
  for (const field of step.fields) {
    if (field.kind === 'secret' || next[field.name] !== undefined) continue;
    const start = field.default ?? (field.silent ? undefined : field.suggested);
    if (start !== undefined) next[field.name] = start;
  }
  return next;
}

/** On Next, a text field left untouched is an empty answer, as Enter at the prompt gives. */
function withEmpties(step: WizardStepView, answers: WizardAnswers): WizardAnswers {
  const next = { ...answers };
  for (const field of step.fields) {
    if (field.kind === 'secret' || field.kind === 'boolean' || next[field.name] !== undefined) continue;
    next[field.name] = '';
  }
  return next;
}

/** What Next sends for a step: a choice step's skip answer, else the answers with untouched text fields empty. */
function answered(step: WizardStepView, answers: WizardAnswers, skip: boolean): WizardAnswers {
  return step.skipField ? { ...answers, [step.skipField]: skip } : withEmpties(step, answers);
}

/** "Skip to review" passes at most this many steps; a plan is far shorter. */
const MAX_SKIPPED_STEPS = 60;

const text = (value: string | boolean | undefined) => (typeof value === 'string' ? value : '');

export function Wizard({ slug, capability }: WizardProps) {
  const { client } = useServices();
  const [answers, setAnswers] = useState<WizardAnswers>({});
  const [plan, setPlan] = useState<WizardNext | null>(null);
  /** The step on screen, or null for the review once the plan is complete. */
  const [shown, setShown] = useState<WizardStepView | null>(null);
  const [history, setHistory] = useState<{ step: WizardStepView; answers: WizardAnswers; plan: WizardNext }[]>([]);
  const [problems, setProblems] = useState<WizardNext['problems']>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const answersRef = useRef(answers);
  answersRef.current = answers;

  const ask = useCallback(
    async (given: WizardAnswers) => {
      const input = {
        answers: given,
        ...(slug ? { slug } : {}),
        ...(capability ? { capability } : {}),
      };
      const result = await client.call('wizard.next', input);
      if (result.kind !== 'done') throw new Error('wizard.next does not wait for approval');
      return result.data;
    },
    [client, slug, capability],
  );

  const show = useCallback((data: WizardNext, given: WizardAnswers) => {
    setPlan(data);
    setShown(data.next);
    setAnswers(data.next ? withStarts(data.next, given) : given);
  }, []);

  useEffect(() => {
    let live = true;
    ask({}).then(
      (data) => {
        if (live) show(data, {});
      },
      (error: unknown) => {
        if (live) setFailed(error instanceof Error ? error.message : 'The wizard is unavailable.');
      },
    );
    return () => {
      live = false;
    };
  }, [ask, show]);

  /** Asks again with the same answers: only whether protected values are held can have changed. */
  const refresh = useCallback(() => {
    ask(answersRef.current).then(
      (data) => setPlan(data),
      () => {},
    );
  }, [ask]);

  const next = async (skip = false) => {
    if (shown === null || !plan) return;
    const given = answered(shown, answers, skip);
    setBusy(true);
    setFailed(null);
    try {
      const data = await ask(given);
      if (data.next?.id === shown.id) {
        // The same step again: the plan's rules did not take these answers; say why beside each field.
        setPlan(data);
        setAnswers(given);
        setProblems(data.problems);
        return;
      }
      setHistory((steps) => [...steps, { step: shown, answers, plan }]);
      setProblems([]);
      show(data, given);
    } catch (error) {
      setFailed(error instanceof Error ? error.message : 'Not taken; try again.');
    } finally {
      setBusy(false);
    }
  };

  /**
   * "Skip to review": this step and every one after it answered as pressing Next through them would, with each
   * step's starting answers and the optional parts skipped for now (PANT-2703; the help says "press Enter through
   * the rest"). It stops at the first step that needs the operator: one whose answers the plan refuses, shown
   * with its messages, or one waiting for a protected value at the terminal. Back still goes one step at a time.
   */
  const toReview = async () => {
    if (shown === null || !plan) return;
    setBusy(true);
    setFailed(null);
    const passed: typeof history = [];
    let step = shown;
    let before = answers;
    let current = plan;
    try {
      for (let hops = 0; hops < MAX_SKIPPED_STEPS; hops += 1) {
        const given = answered(step, before, true);
        const data = await ask(given);
        if (data.next?.id === step.id) {
          setHistory((steps) => [...steps, ...passed]);
          setPlan(data);
          setShown(step);
          setAnswers(given);
          setProblems(data.problems);
          return;
        }
        passed.push({ step, answers: before, plan: current });
        if (data.next === null || waitsForProtectedValue(data.next, data)) {
          setHistory((steps) => [...steps, ...passed]);
          setProblems([]);
          show(data, given);
          return;
        }
        step = data.next;
        before = withStarts(data.next, given);
        current = data;
      }
      // A plan that never ends: show where it got to.
      setHistory((steps) => [...steps, ...passed.slice(0, -1)]);
      setProblems([]);
      setPlan(current);
      setShown(step);
      setAnswers(before);
    } catch (error) {
      setFailed(error instanceof Error ? error.message : 'Not taken; try again.');
    } finally {
      setBusy(false);
    }
  };

  const back = () => {
    const previous = history.at(-1);
    if (previous === undefined) return;
    setHistory((steps) => steps.slice(0, -1));
    setProblems([]);
    // Restore the draft at this step so skipping after Back drops abandoned branch answers.
    setPlan(previous.plan);
    setAnswers(previous.answers);
    setShown(previous.step);
  };

  const apply = async (confirm: Confirm): Promise<CallResult<{ next?: string }>> => {
    if (slug && capability) return client.call('settings.wizard', { ...answers, slug, capability }, { confirm });
    return client.call(
      'receptionist.add',
      { ...answers, slug: text(answers.slug), brand: text(answers.brand), blurb: text(answers.blurb) },
      { confirm },
    );
  };

  const all = plan?.steps ?? [];
  const choices = all.filter((step) => step.skipField);
  const steps = choices.length ? choices : all;
  const current = plan?.progress.index ?? 0;
  const at = choices.length
    ? (shown?.choiceIndex ?? (all.slice(0, current).some((step) => step.skipField) ? choices.length : -1))
    : current;
  const progressLabel = shown === null ? 'Review' : at < 0 ? 'Name and type' : (steps[at]?.title ?? 'Final settings');
  const title = capability ? `Reconfigure ${capability}` : 'Set up a receptionist';

  return (
    <section aria-labelledby="screen-title" className="wizard">
      <h1 id="screen-title">{title}</h1>
      {slug ? <p className="small muted">Receptionist {slug}</p> : null}
      {plan ? (
        <>
          <p className="small muted wizard-progress">
            {choices.length ? progressLabel : `Step ${Math.min(at + 1, steps.length)} / ${steps.length}`}
          </p>
          <ol className="dots" aria-label="Progress">
            {steps.map((step, index) => (
              <li
                key={step.id}
                className={index <= at ? 'step-dot on' : 'step-dot'}
                aria-current={index === at ? 'step' : undefined}
                title={step.title}
              >
                <span className="sr-only">{step.title}</span>
              </li>
            ))}
          </ol>
        </>
      ) : null}
      {failed ? <StatusLine tone="bad">{failed}</StatusLine> : null}
      {plan && shown ? (
        <StepForm
          step={shown}
          answers={answers}
          onChange={(name, value) => setAnswers((current) => ({ ...current, [name]: value }))}
          problems={problems}
          protectedValues={plan.protected_values}
          refresh={refresh}
          onNext={next}
          onReview={toReview}
          onBack={history.length > 0 ? back : undefined}
          busy={busy}
        />
      ) : null}
      {plan && shown === null ? (
        <Review
          lines={plan.review}
          unavailable={plan.unavailable}
          label={slug ? 'Apply' : 'Create the receptionist'}
          apply={apply}
          onBack={history.length > 0 ? back : undefined}
        />
      ) : null}
    </section>
  );
}
