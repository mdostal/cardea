// The browser front end of the setup wizard: the third, after the interactive terminal and the
// answers file, over the same plan (D16 to D19). Every step comes from `wizard.next`, which builds
// the foundation plan from the answers so far; this screen draws the step it names, sends the
// answers back on Next and shows what the plan's own rules said. It has no plan, no rule and no
// adapter of its own.
//
// The draft answers live in this component's memory only: never in localStorage, sessionStorage, a
// cookie or the address. A protected value is never an answer here (SecretHandOff); a new
// receptionist's calendar link is typed apart from the answers (HeldSecret), is never sent to
// `wizard.next`, and goes only with `receptionist.add`, which holds it for approval. Applying runs the
// existing operations: `receptionist.add` with the whole answers document for a new receptionist
// (one transactional apply, so a retry never adds it twice), `settings.wizard` for one capability.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'wouter';
import type { CallResult, Confirm } from '../api/client';
import type { MadeRole, WizardAnswers, WizardNext, WizardStepView } from '../api/operations';
import { useNameOf } from '../app/receptionists';
import { useServices } from '../app/services';
import { StatusLine } from '../components/StatusLine';
import { Finished, leftForLater, type MissingKey } from './Finished';
import { HELD_CARD_TITLE, HELD_NOTE } from './HeldSecret';
import { waitsForProtectedValue } from './protected-values';
import { Review, type ReviewCard } from './Review';
import { StepForm } from './StepForm';

/** The keys the new receptionists still lack; a calendar link has its own note. */
function missingKeys(values: WizardNext['protected_values'], slug: string, made: readonly MadeRole[]): MissingKey[] {
  const own = values
    .filter((v) => !v.present && !v.held_for_approval && !v.optional)
    .filter((v) => !v.at_approval)
    .map((v) => ({ adapter: v.field.replace(/\.[^.]+$/, ''), command: v.command, slug }));
  // The other roles name the same keys, each with its own short name in the command (PANT-3395).
  const adapterOf = (command: string, other: string) =>
    own.find((key) => key.command.replace(` ${slug} `, ` ${other} `) === command)?.adapter ?? '';
  const others = made
    .filter((one) => one.slug !== slug)
    .flatMap((one) =>
      one.key_commands.map((command) => ({ adapter: adapterOf(command, one.slug), command, slug: one.slug })),
    );
  return [...own, ...others];
}

export interface WizardProps {
  /** The receptionist being reconfigured; left out to set up a new one. */
  slug?: string;
  /** Reconfigure only this capability (needs `slug`). */
  capability?: string;
  /** Answers given already on the page the wizard sits in: their questions are not asked. */
  start?: WizardAnswers;
  /** True inside another page, which has the title already. */
  inside?: boolean;
  /** The business a new receptionist answers for, already known: it is not asked again (PANT-3519). */
  company?: string;
}

/** The answer that names the business. */
const BRAND = 'brand';
const asksBrand = (step: WizardStepView | null) => step?.fields.some((field) => field.name === BRAND) === true;

/** The step that asks for the business, once that is known: only the short name is left to look at. */
function withoutCompany(step: WizardStepView): WizardStepView {
  if (!asksBrand(step)) return step;
  return {
    ...step,
    title: 'A short name for this one',
    help: undefined,
    fields: step.fields.filter((field) => field.name !== BRAND),
  };
}

/** The answer a step starts from: an earlier answer, else the suggestion, else the default. */
function withStarts(step: WizardStepView, answers: WizardAnswers): WizardAnswers {
  const next = { ...answers };
  for (const field of step.fields) {
    if (field.kind === 'secret' || next[field.name] !== undefined) continue;
    const start = (field.silent ? undefined : field.suggested) ?? field.default;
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

/** How long typing rests before a suggestion made from it is asked for again. */
export const SUGGEST_DELAY_MS = 250;

/** Suggestions on required yes/no questions (including both recording choices) need a visible Next. */
function needsDecision(step: WizardStepView) {
  return step.fields.some(
    (field) =>
      field.name !== step.skipField &&
      !field.silent &&
      field.kind === 'boolean' &&
      field.required &&
      field.default === undefined,
  );
}

/** "Skip to review" passes at most this many steps; a plan is far shorter. */
const MAX_SKIPPED_STEPS = 60;

const text = (value: string | boolean | undefined) => (typeof value === 'string' ? value : '');

/**
 * What a change under Settings ends with. A run that kept everything as it was says so: it used to read "Applied",
 * and the page before it offered the same step again (PANT-3608).
 */
function SettingApplied({ changed, notes }: { changed: boolean; notes: readonly string[] }) {
  return (
    <>
      {changed ? (
        <StatusLine tone="ok">Saved. It is in use now.</StatusLine>
      ) : (
        <StatusLine tone="info">Nothing changed: what you chose is how it is set up already.</StatusLine>
      )}
      {notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
      <p className="links">
        <Link href="/home">Home</Link> <Link href="/settings">All settings</Link>
      </p>
    </>
  );
}

export function Wizard({ slug, capability, company, start, inside = false }: WizardProps) {
  const { client } = useServices();
  const nameOf = useNameOf();
  const [begin] = useState<WizardAnswers>(start ?? {});
  const [answers, setAnswers] = useState<WizardAnswers>(begin);
  /** Calendar links typed for a new receptionist, by field: in memory only, never in `answers`. */
  const [heldValues, setHeldValues] = useState<Record<string, string>>({});
  /** What `receptionist.add` said about the calendar, for the finished page (PANT-3321). */
  const [calendarNotes, setCalendarNotes] = useState<readonly string[]>([]);
  /** Every role `receptionist.add` made and who does it, for the finished page (PANT-3395). */
  const [made, setMade] = useState<readonly MadeRole[]>([]);
  /** The label each held value was typed under, so the review names it in words. */
  const [heldLabels, setHeldLabels] = useState<Record<string, string>>({});
  const [plan, setPlan] = useState<WizardNext | null>(null);
  /** The step on screen, or null for the review once the plan is complete. */
  const [shown, setShown] = useState<WizardStepView | null>(null);
  const [history, setHistory] = useState<{ step: WizardStepView; answers: WizardAnswers; plan: WizardNext }[]>([]);
  const [problems, setProblems] = useState<WizardNext['problems']>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const answersRef = useRef(answers);
  answersRef.current = answers;
  /** The value each following field was last filled with: while it still holds that, the person has not changed it. */
  const filled = useRef<Record<string, string>>({});
  const suggestTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Only the newest suggestion is used; an older reply arriving late is dropped. */
  const suggestTicket = useRef(0);

  const ask = useCallback(
    async (given: WizardAnswers) => {
      const send = async (answers: WizardAnswers) => {
        const input = {
          answers,
          ...(slug ? { slug } : {}),
          ...(capability ? { capability } : {}),
        };
        const result = await client.call('wizard.next', input);
        if (result.kind !== 'done') throw new Error('wizard.next does not wait for approval');
        return result.data;
      };
      const data = await send(given);
      // The known business is answered where the plan asks for it, not before: given up front, the plan takes the
      // run for a script and stops asking for the assistant's name.
      if (!company || given[BRAND] !== undefined || !asksBrand(data.next)) return data;
      const known = await send({ ...given, [BRAND]: company });
      if (!known.next) return known;
      const fields = known.next.fields.map((f) => (f.name === BRAND ? { ...f, suggested: company } : f));
      return { ...known, next: { ...known.next, fields } };
    },
    [client, slug, capability, company],
  );

  const show = useCallback((data: WizardNext, given: WizardAnswers) => {
    setPlan(data);
    setShown(data.next);
    setAnswers(data.next ? withStarts(data.next, given) : given);
  }, []);

  useEffect(() => {
    let live = true;
    ask(begin).then(
      (data) => {
        if (live) show(data, begin);
      },
      (error: unknown) => {
        if (live) setFailed(error instanceof Error ? error.message : 'The wizard is unavailable.');
      },
    );
    return () => {
      live = false;
    };
  }, [ask, show, begin]);

  useEffect(() => () => clearTimeout(suggestTimer.current), []);

  /**
   * A field whose suggestion is made from another (the short name from the name callers hear,
   * PANT-2741) follows that one as the person types, until they change it themselves. The plan makes
   * the suggestion: the step is asked for again without the following field, after typing rests.
   */
  const follow = (step: WizardStepView, name: string, given: WizardAnswers) => {
    const followers = step.fields.filter((field) => field.suggestedFrom === name).map((field) => field.name);
    if (followers.length === 0) return;
    clearTimeout(suggestTimer.current);
    suggestTimer.current = setTimeout(() => {
      const ticket = ++suggestTicket.current;
      const without = Object.fromEntries(Object.entries(given).filter(([key]) => !followers.includes(key)));
      ask(without).then(
        (data) => {
          if (ticket !== suggestTicket.current || data.next?.id !== step.id) return;
          const current = answersRef.current;
          const updates: WizardAnswers = {};
          for (const follower of followers) {
            const now = current[follower];
            if (now !== undefined && now !== '' && now !== filled.current[follower]) continue;
            const suggested = data.next.fields.find((field) => field.name === follower)?.suggested;
            const value = typeof suggested === 'string' ? suggested : '';
            filled.current[follower] = value;
            updates[follower] = value;
          }
          if (Object.keys(updates).length > 0) setAnswers((latest) => ({ ...latest, ...updates }));
        },
        () => {},
      );
    }, SUGGEST_DELAY_MS);
  };

  /**
   * The following fields the person has not changed, filled from the suggestions of `fresh` (the same
   * step as the plan returned it). `undefined` when none was filled: nothing to ask again with.
   */
  const suggestedFill = (fresh: WizardStepView, given: WizardAnswers): WizardAnswers | undefined => {
    const updates: WizardAnswers = {};
    for (const field of fresh.fields) {
      if (field.suggestedFrom === undefined || typeof field.suggested !== 'string' || field.suggested === '') continue;
      const now = given[field.name];
      if (now !== undefined && now !== '' && now !== filled.current[field.name]) continue;
      if (now === field.suggested) continue;
      filled.current[field.name] = field.suggested;
      updates[field.name] = field.suggested;
    }
    return Object.keys(updates).length > 0 ? { ...given, ...updates } : undefined;
  };

  /** Leaving a step drops a suggestion still on its way: it was made for the step left behind. */
  const stopFollowing = () => {
    clearTimeout(suggestTimer.current);
    suggestTicket.current += 1;
  };

  const change = (name: string, value: string | boolean) => {
    setAnswers((current) => ({ ...current, [name]: value }));
    if (shown !== null) follow(shown, name, { ...answersRef.current, [name]: value });
  };

  /** Asks again with the same answers: only whether protected values are held can have changed. */
  const refresh = useCallback(() => {
    ask(answersRef.current).then(
      (data) => setPlan(data),
      () => {},
    );
  }, [ask]);

  const next = async (skip = false) => {
    if (shown === null || !plan) return;
    stopFollowing();
    let given = answered(shown, answers, skip);
    setBusy(true);
    setFailed(null);
    try {
      let data = await ask(given);
      // Next pressed before a suggestion arrived (PANT-3163): the refusal carries it; fill and ask once more.
      const fill = data.next?.id === shown.id ? suggestedFill(data.next, given) : undefined;
      if (fill !== undefined) {
        given = fill;
        data = await ask(given);
      }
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
   * the rest"). It stops at the first step that needs the operator: a decision without a default,
   * a refusal or a missing protected value. Back still goes one step at a time.
   */
  const toReview = async () => {
    if (shown === null || !plan) return;
    stopFollowing();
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
        if (data.next === null || needsDecision(data.next) || waitsForProtectedValue(data.next, data)) {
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
    stopFollowing();
    setHistory((steps) => steps.slice(0, -1));
    setProblems([]);
    // Restore the draft at this step so skipping after Back drops abandoned branch answers.
    setPlan(previous.plan);
    setAnswers(previous.answers);
    setShown(previous.step);
  };

  /** The calendar links to send with the setup: typed, and still asked for by the plan. */
  const heldToSend = Object.fromEntries(
    (plan?.protected_values ?? [])
      .filter((value) => value.held_for_approval && (heldValues[value.field] ?? '').trim() !== '')
      .map((value) => [value.field, heldValues[value.field] ?? '']),
  );

  /** What `receptionist.add` answered, at once or after the approval: the roles, the calendar's notes, what is next. */
  const taken = (data: { next?: string; roles?: MadeRole[]; calendar_notes?: string[] }): string => {
    const next = data.next ?? '';
    if (data.roles) setMade(data.roles);
    if (!data.calendar_notes?.length) return next;
    setCalendarNotes(data.calendar_notes);
    return next;
  };

  const apply = async (confirm: Confirm): Promise<CallResult<{ next?: string }>> => {
    if (slug && capability) return client.call('settings.wizard', { ...answers, slug, capability }, { confirm });
    const result = await client.call(
      'receptionist.add',
      {
        ...answers,
        ...heldToSend,
        slug: text(answers.slug),
        brand: text(answers.brand),
        blurb: text(answers.blurb),
      },
      { confirm },
    );
    // The calendar's pending approval is part of what comes next: on the finished page of a new
    // receptionist, in its own lines.
    if (result.kind !== 'done') return result;
    return { ...result, data: { ...result.data, next: taken(result.data) } };
  };
  // One card per section, as the server reads the answers; the values held for approval get their own.
  const held = Object.keys(heldToSend).map((field) => `${heldLabels[field] ?? field}: ${HELD_NOTE.toLowerCase()}`);
  const reviewCards: ReviewCard[] = [
    ...(plan?.review_sections ?? (plan?.review.length ? [{ title: 'Changes', lines: plan.review }] : [])),
    ...(held.length ? [{ title: HELD_CARD_TITLE, lines: held }] : []),
  ];

  // A new step takes the focus with its title; an answer that was not taken takes it to the box that needs a look.
  const place = useRef<HTMLElement>(null);
  const shownId = plan ? (shown?.id ?? 'review') : undefined;
  const lastId = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (shownId === undefined || lastId.current === shownId) return;
    const first = lastId.current === undefined;
    lastId.current = shownId;
    const title = first ? null : place.current?.querySelector<HTMLElement>('#step-title, h2');
    if (!title) return;
    title.tabIndex = -1;
    title.focus();
  }, [shownId]);
  useEffect(() => {
    if (problems.length > 0) place.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [problems]);

  const all = plan?.steps ?? [];
  // Talk first defers every section after the model on the server, without asking its skip question.
  const { connect, later } = leftForLater(all, answers);
  const stillMissing = useMemo(
    () => missingKeys(plan?.protected_values ?? [], text(answers.slug), made),
    [plan, answers.slug, made],
  );
  const choices = all.filter((step) => step.skipField);
  const steps = choices.length ? choices : all;
  const current = plan?.progress.index ?? 0;
  /** The sections already passed. A page that is in none sits after them: before the first, between two, or last. */
  const passedChoices = all.slice(0, current).filter((step) => step.skipField).length;
  const at = choices.length
    ? (shown?.choiceIndex ?? (passedChoices === choices.length ? choices.length : passedChoices - 1))
    : current;
  const section = shown?.section;
  const progressLabel =
    shown === null
      ? 'Review'
      : section !== undefined
        ? `${section.title} · step ${section.step} of ${section.of}`
        : choices.length > 0 && shown.choiceIndex === undefined && passedChoices < choices.length
          ? // After the first section (the model) comes the test talk; the pages between later ones are settings.
            passedChoices <= 1
            ? 'Try it first'
            : 'A few settings'
          : (steps[at]?.title ?? 'Final settings');
  const total = plan?.progress.total ?? 0;
  const title = capability
    ? `Reconfigure ${capability}`
    : company
      ? 'Add another receptionist'
      : 'Set up your assistants';

  return (
    <section
      aria-label={inside ? title : undefined}
      aria-labelledby={inside ? undefined : 'screen-title'}
      className="wizard"
      ref={place}
    >
      {inside ? null : <h1 id="screen-title">{title}</h1>}
      {slug && !inside ? <p className="small muted">{nameOf(slug)}</p> : null}
      {company ? <p className="small muted">For {company}, the business you already set up.</p> : null}
      {plan ? (
        <>
          <p className="small muted wizard-progress">
            {choices.length ? progressLabel : `Step ${Math.min(at + 1, steps.length)} / ${steps.length}`}
          </p>
          {total > 0 ? (
            <progress
              className="wizard-bar"
              aria-label="Setup progress"
              max={total}
              value={shown === null ? total : Math.min(current, total)}
            />
          ) : null}
          <ol className="dots" aria-hidden="true">
            {steps.map((step, index) => (
              <li key={step.id} className={index <= at ? 'step-dot on' : 'step-dot'} />
            ))}
          </ol>
        </>
      ) : null}
      {failed ? <StatusLine tone="bad">{failed}</StatusLine> : null}
      {plan && shown ? (
        <StepForm
          step={company ? withoutCompany(shown) : shown}
          answers={answers}
          onChange={change}
          problems={problems}
          protectedValues={plan.protected_values}
          heldValues={heldValues}
          onHeldChange={(name, value, label) => {
            setHeldValues((current) => ({ ...current, [name]: value }));
            setHeldLabels((current) => ({ ...current, [name]: label }));
          }}
          refresh={refresh}
          onNext={next}
          onReview={needsDecision(shown) ? undefined : toReview}
          onBack={history.length > 0 ? back : undefined}
          busy={busy}
        />
      ) : null}
      {plan && shown === null ? (
        <Review
          cards={reviewCards}
          label={slug ? 'Apply' : 'Create'}
          apply={apply}
          taken={(data) => taken(data) || null}
          onBack={history.length > 0 ? back : undefined}
          // A new receptionist gets a finished page with its commands and a way to talk to it (PANT-3007, PANT-3321).
          {...(slug
            ? { after: (changed: boolean) => <SettingApplied changed={changed} notes={calendarNotes} /> }
            : {
                finished: (next: string | null) => (
                  <Finished
                    company={text(answers.brand)}
                    slug={text(answers.slug)}
                    browserVoice={answers['reach.browser_voice'] === true}
                    next={next}
                    notes={calendarNotes}
                    made={made}
                    later={later}
                    connect={connect}
                    modelSkipped={answers['model.skip'] === true}
                    keys={stillMissing}
                    assistant={text(answers['assistant.1.name']) || undefined}
                  />
                ),
              })}
        />
      ) : null}
    </section>
  );
}
