// The wizard runner (R0.16, B6.2): walks the plan and hands the finished answers to `apply`. It has
// two front ends over one plan and one set of rules. The interactive one asks through a prompter (the
// terminal one is cli/prompt.ts); the scripted one, behind `--yes` and `--answers <file>`, asks nothing
// and fails naming the field that has no usable answer. `apply` and `verify` are passed in, so the
// runner knows nothing of the store.
//
// A protected value is never an answer. At the prompt it arrives as a `Secret` and is kept beside the
// answers; a scripted run takes it from the `secrets` map its caller read from files. Either way the
// answers document holds only the marker that the value is held.
import type { AdapterDescriptor, Answers, Registry, Secret } from '@cardea/conversation';
import { FLAYR, FLAYR_KEY, FLAYR_PICK, listFlayr } from '../adapters/character/flayr.js';
import { plannedRefusal } from '../adapters/planned.js';
import { NOT_AVAILABLE } from '../capabilities.js';
import { isCarrierKey } from '../phone/carrier-keys.js';
import { checkFailureLines, checkGuide, guideStepId } from './guide.js';
import {
  type AnswerValue,
  adapterFieldKey,
  adapterTitles,
  buildWizardPlan,
  fieldProblem,
  laterCommand,
  type PlanField,
  type PlanStep,
  progressTitle,
  SECRET_LATER,
  SECRET_PROVIDED,
  stepProblems,
  type TypePreset,
  type WizardPlan,
  type WizardPlanOptions,
} from './plan.js';
import {
  APPLY_STEP_ID,
  keyWithout,
  NUMBERS_CAPABILITY,
  presetOf,
  REVIEW_STEP_ID,
  reviewLines,
  SLUG_KEY,
} from './steps/core.js';
import { normalizeRoleAnswers, type RolesOnFile } from './steps/roles.js';
import { normalizeStackAnswers } from './steps/stack.js';

/** What `apply` receives: the complete answers and the protected values, keyed like their fields. */
export interface WizardApplyInput {
  answers: Answers;
  secrets: ReadonlyMap<string, Secret>;
  /** Values the receptionist already has stored that an answer asks to copy, by the key they were asked under. */
  held?: ReadonlyMap<string, Secret>;
  /** The run's Mnemosyne probe, so apply plans with the choices the run offered (PANT-2794). */
  mnemosyneSpaces?: boolean;
  /** The run was scripted, so apply plans what the run planned (PANT-3220). */
  scripted?: boolean;
}

/** The result of `apply`. A failure names the step that failed; nothing may remain after one. */
export type WizardApplyOutcome = { ok: true; lines?: readonly string[] } | { ok: false; reason: string };

/** Creates what the answers describe. f6-apply-rollback supplies it. */
export type ApplyWizard = (input: WizardApplyInput) => Promise<WizardApplyOutcome>;

/** Checks the result after apply (the receptionist's `doctor`). Optional until apply exists. */
export type VerifyWizard = (answers: Answers) => Promise<{ ok: boolean; lines: readonly string[] }>;

/** Thrown by a prompter when the operator leaves the wizard (Ctrl-C, Esc). */
export class WizardCancelled extends Error {
  constructor() {
    super('Setup was cancelled. Nothing was created.');
    this.name = 'WizardCancelled';
  }
}

/** What the interactive front end needs from a terminal. cli/prompt.ts is the implementation. */
export interface WizardPrompter {
  /** Shows a step's title and help before its questions. */
  step(title: string, help?: string): void;
  /** Shows plain lines: a notice, the review page, a result. */
  say(lines: readonly string[]): void;
  /** Shows why the last answers were not taken. */
  problem(lines: readonly string[]): void;
  /** Asks one `text`, `choice`, `multi` or `boolean` field. `validate` returns why a value is not usable. */
  ask(field: PlanField, validate: (value: string | boolean) => string | undefined): Promise<string | boolean>;
  /** Asks one `secret` field without showing it. `undefined` means it was left empty. */
  askSecret(field: PlanField): Promise<Secret | undefined>;
  confirm(message: string): Promise<boolean>;
}

/** A run that reconfigures one capability of an existing receptionist of type `preset` (B6.8). */
export interface WizardScope {
  preset: TypePreset;
  capability: string;
}

export interface WizardRunOptions {
  registry: Registry;
  /** Set to run only one capability's steps; the answers then hold no identity, type or recording. */
  scope?: WizardScope;
  /** True behind `--yes` and `--answers`: nothing is asked. */
  scripted: boolean;
  /**
   * True for a setup sent from the browser, which can never carry a key (D41). A key such a run
   * needs is then left for later, as at the prompt, and given at the terminal.
   */
  keysLater?: boolean;
  /** Answers already given: flags, or an answers document. */
  answers?: Answers;
  /** The short names of the receptionists that exist, so the suggested short name avoids them. */
  takenSlugs?: readonly string[];
  /** True when a Mnemosyne server with install spaces answers here, so `memory.mnemosyne` is offered (PANT-2794). */
  mnemosyneSpaces?: boolean;
  /** The assistants and pairings already stored, so the role steps offer them (PANT-3336). */
  roles?: RolesOnFile;
  /** Protected values of a scripted run, read from files by the answers loader, keyed like their fields. */
  secrets?: ReadonlyMap<string, Secret>;
  /** Required unless `scripted`. */
  prompter?: WizardPrompter;
  /** Where a scripted run reports its lines. */
  say?(line: string): void;
  apply: ApplyWizard;
  verify?: VerifyWizard;
  /**
   * Set at a real terminal: typed keys are checked live against their provider with the adapter's
   * guide (PANT-3360). Left out (tests, scripts), nothing is checked.
   */
  checkKeys?: typeof globalThis.fetch;
  /**
   * Where an interactive run keeps its answers after every step, so a run left part way picks up there
   * (PANT-3360). The caller clears it once setup has ended.
   */
  progress?: SetupProgress;
}

/**
 * The answers of a setup left part way, kept between runs (PANT-3360). Protected values are never
 * kept: a key step is asked again, and its guide shown again.
 */
export interface SetupProgress {
  read(): { answers: Answers; step: string } | undefined;
  write(answers: Answers, step: string): void;
  clear(): void;
}

export type WizardRunResult =
  { ok: true; answers: Answers; verified: boolean; lines: string[] } | { ok: false; reason: string; cancelled?: true };

/** The one setting setup never raises (conservative automation): responding is turned on by a person, afterwards. */
const MAY_RESPOND = /(^|\.)may_respond$/;

function mayRespondProblem(answers: Answers): string | undefined {
  const key = Object.keys(answers).find((name) => MAY_RESPOND.test(name) && answers[name] !== false);
  return key === undefined
    ? undefined
    : `${key} cannot be set during setup, by a flag, --yes or an answers file. A new receptionist never responds on its own; turn responding on yourself after setup.`;
}

/**
 * The answer that names a planned adapter, as a refusal (PANT-3021): an adapter choice (`adapters.*`),
 * the carrier or where Cardea runs, named by the id the planned list shows. Nothing is created.
 */
function plannedProblem(answers: Answers): string | undefined {
  for (const [key, value] of Object.entries(answers)) {
    if (!(key.startsWith('adapters.') || key === 'reach.carrier' || key === 'where.place' || key === 'where.provider'))
      continue;
    const refused = plannedRefusal(value, key === 'reach.carrier' ? NUMBERS_CAPABILITY : undefined);
    if (refused !== undefined) return `${key}: ${refused}`;
  }
  return undefined;
}

function planOptions(opts: WizardRunOptions): WizardPlanOptions {
  return {
    scripted: opts.scripted,
    ...(opts.takenSlugs === undefined ? {} : { takenSlugs: opts.takenSlugs }),
    ...(opts.mnemosyneSpaces === undefined ? {} : { mnemosyneSpaces: opts.mnemosyneSpaces }),
    ...(opts.roles === undefined ? {} : { roles: opts.roles }),
    ...(opts.scripted === true ? { scripted: true } : {}),
  };
}

/** The plan of these answers: the whole setup, or the one capability of the run's scope. */
function planFor(opts: WizardRunOptions, answers: Answers): WizardPlan {
  const options = planOptions(opts);
  return opts.scope === undefined
    ? buildWizardPlan(opts.registry, presetOf(answers), answers, undefined, options)
    : buildWizardPlan(opts.registry, opts.scope.preset, answers, opts.scope.capability, options);
}

/**
 * The field as the plan has it now: a suggestion made from an earlier answer of the same step (the
 * short name from the name callers hear) is only there once that answer is given, and so are choices
 * that depend on one (the usual assistant among those ticked).
 */
function currentField(opts: WizardRunOptions, stepId: string, field: PlanField, answers: Answers): PlanField {
  if (field.suggestedFrom === undefined && field.dependsOn === undefined) return field;
  const step = planFor(opts, answers).steps.find((candidate) => candidate.id === stepId);
  return step?.fields.find((candidate) => candidate.name === field.name) ?? field;
}

function problemsFor(opts: WizardRunOptions, stepId: string, answers: Answers): string[] {
  return opts.scope === undefined
    ? stepProblems(opts.registry, presetOf(answers), stepId, answers, undefined, planOptions(opts))
    : stepProblems(opts.registry, opts.scope.preset, stepId, answers, opts.scope.capability, planOptions(opts));
}

function unavailableLines(capabilities: readonly string[]): string[] {
  return capabilities.map((capability) => `${capability}: ${NOT_AVAILABLE}`);
}

/** How the reason of a setup stopped at a question starts: it names the question, never a value. */
export const SETUP_STOPPED = 'Setup stopped at ';

function failure(step: string, problems: readonly string[]): WizardRunResult {
  return { ok: false, reason: `${SETUP_STOPPED}${step}: ${problems.join(' ')} Nothing was created.` };
}

async function finish(
  opts: WizardRunOptions,
  answers: Answers,
  secrets: ReadonlyMap<string, Secret>,
  steps: readonly PlanStep[],
  say: (lines: readonly string[]) => void,
): Promise<WizardRunResult> {
  // Only the protected values of fields in the final plan reach apply.
  const fields = new Set(steps.flatMap((step) => step.fields.map((field) => field.name)));
  const held = new Map([...secrets].filter(([key]) => fields.has(key) && answers[key] === SECRET_PROVIDED));
  const lines: string[] = [];
  const applied = await opts.apply({
    answers,
    secrets: held,
    ...(opts.mnemosyneSpaces === undefined ? {} : { mnemosyneSpaces: opts.mnemosyneSpaces }),
    ...(opts.scripted === true ? { scripted: true } : {}),
  });
  if (!applied.ok) return { ok: false, reason: `Setup failed at ${APPLY_STEP_ID}: ${applied.reason}` };
  lines.push(...(applied.lines ?? []));
  let verified = true;
  if (opts.verify !== undefined) {
    const result = await opts.verify(answers);
    verified = result.ok;
    lines.push(...result.lines);
  }
  if (lines.length > 0) say(lines);
  return { ok: true, answers, verified, lines };
}

/** True when the step is complete without this key: an optional one another answer of the step replaces. */
function keyMayBeEmpty(opts: WizardRunOptions, step: PlanStep, field: PlanField, answers: Answers): boolean {
  return !field.required && problemsFor(opts, step.id, { ...answers, [field.name]: '' }).length === 0;
}

async function runScripted(opts: WizardRunOptions): Promise<WizardRunResult> {
  const given = opts.answers ?? {};
  const secrets = opts.secrets ?? new Map<string, Secret>();
  const say = (lines: readonly string[]) => {
    for (const line of lines) opts.say?.(line);
  };

  const answers: Record<string, AnswerValue> = { ...given };
  for (;;) {
    const plan = planFor(opts, answers);
    // A protected value comes from the `secrets` map only: whatever the document holds for one is refused.
    for (const step of plan.steps) {
      for (const field of step.fields) {
        if (field.kind !== 'secret') continue;
        const inline = given[field.name];
        // "Given later" is no value: a key may be left for later here as at the prompt.
        const later = inline === SECRET_LATER && field.later !== undefined;
        if (inline !== undefined && inline !== '' && !later)
          return failure(step.id, [fieldProblem(field, 'inline') ?? '']);
        if (secrets.has(field.name)) answers[field.name] = SECRET_PROVIDED;
        else if (opts.keysLater === true && field.later !== undefined && (inline === undefined || inline === ''))
          answers[field.name] = keyMayBeEmpty(opts, step, field, answers) ? '' : SECRET_LATER;
      }
    }
    const step = planFor(opts, answers).next;
    if (step === null) {
      say(unavailableLines(plan.unavailable));
      return finish(opts, answers, secrets, plan.steps, say);
    }
    // Fill what the run may fill on its own: a declared default, or "left empty" for an optional field.
    // A `suggested` value is never taken: such a field has to be answered.
    for (const field of step.fields) {
      if (answers[field.name] !== undefined) continue;
      if (field.default !== undefined) answers[field.name] = field.default;
      else if (!field.required && field.kind !== 'boolean') answers[field.name] = '';
    }
    // The step was `next` because something was missing; if it still is, the run stops here.
    const problems = problemsFor(opts, step.id, answers);
    if (problems.length > 0) return failure(step.id, problems);
  }
}

/**
 * Asks whether a key left empty is given later, with the command that gives it: a carrier key
 * (PANT-2743) or any other (PANT-3163). Only a setup run asks: a `settings wizard` run is where the
 * key is given.
 */
async function givenLater(
  opts: WizardRunOptions,
  prompter: WizardPrompter,
  field: PlanField,
  answers: Answers,
): Promise<boolean> {
  if (opts.scope !== undefined || field.later === undefined) return false;
  const named = answers[SLUG_KEY];
  const slug = typeof named === 'string' && named !== '' ? named : 'this receptionist';
  const without = isCarrierKey(field.name)
    ? 'answers no phone calls: no number is bought or bound for it'
    : (keyWithout(field.later) ?? `does not use ${field.later}`);
  prompter.say([
    `Until ${field.label} is given, ${slug} ${without}.`,
    `To give it later, run at this terminal: ${laterCommand(named, field.later)}`,
  ]);
  const question: PlanField = {
    name: `${field.name}.later`,
    label: `Give ${field.label} later?`,
    kind: 'boolean',
    required: true,
    default: true,
    labels: { yes: 'give it later', no: 'type it now' },
  };
  return (
    (await prompter.ask(question, (value) => (typeof value === 'boolean' ? undefined : 'Answer yes or no.'))) === true
  );
}

/** The adapter whose guide this step shows, or `undefined`. */
function guidedAdapter(registry: Registry, stepId: string): AdapterDescriptor<string> | undefined {
  for (const capability of registry.capabilities)
    for (const adapter of registry.byCapability(capability)) {
      const keyStep = guideStepId(adapter);
      if (keyStep !== undefined && stepId === adapterFieldKey(adapter.id, keyStep)) return adapter;
    }
  return undefined;
}

/**
 * Checks the keys a step just took against their provider (PANT-3360). True when they may stand: the
 * provider took them, there is nothing to check, or the person keeps them after reading why not.
 */
async function keysAccepted(
  opts: WizardRunOptions,
  prompter: WizardPrompter,
  step: PlanStep,
  secrets: ReadonlyMap<string, Secret>,
): Promise<boolean> {
  if (opts.checkKeys === undefined) return true;
  const adapter = guidedAdapter(opts.registry, step.id);
  if (adapter?.guide === undefined) return true;
  const values: Record<string, string> = {};
  for (const field of step.fields) {
    const typed = secrets.get(field.name)?.reveal();
    if (typed) values[field.name.slice(adapter.id.length + 1)] = typed;
  }
  const result = await checkGuide(adapter.guide, values, opts.checkKeys);
  if (result === undefined) return true;
  if (result.ok) {
    prompter.say([result.detail ?? `${adapter.guide.provider} accepted the key.`]);
    return true;
  }
  // Nothing says the key is wrong (no step to do again): it is kept, never typed again for nothing.
  if (result.redo === 0) {
    prompter.say([result.reason, 'It is kept as you typed it.']);
    return true;
  }
  prompter.problem(checkFailureLines(adapter.guide, result));
  return !(await prompter.confirm('Type the keys again?'));
}

async function askStep(
  opts: WizardRunOptions,
  prompter: WizardPrompter,
  step: PlanStep,
  answers: Record<string, AnswerValue>,
  secrets: Map<string, Secret>,
): Promise<void> {
  // A step answered in full beforehand (flags) is not shown; one with nothing to ask is only shown.
  if (step.fields.length > 0 && problemsFor(opts, step.id, answers).length === 0) return;
  // A step whose every question is answered silently (an adapter the earlier answers already chose)
  // is not shown either: there is nothing for the person to read or decide.
  const silentOnly = step.fields.length > 0 && step.fields.every((f) => f.silent === true && f.default !== undefined);
  if (!silentOnly) prompter.step(progressTitle(step), step.help);
  for (;;) {
    // One account's keys go together: once one is left for later, the others of the step wait with it.
    let later = false;
    for (const planned of step.fields) {
      const field = currentField(opts, step.id, planned, answers);
      // An answer given beforehand (a flag) stands when it is usable; a silent field is never asked.
      if (answers[field.name] !== undefined && fieldProblem(field, answers[field.name]) === undefined) continue;
      if (field.silent === true) {
        if (field.default !== undefined) answers[field.name] = field.default;
        else if (!field.required) answers[field.name] = '';
      } else if (field.kind === 'secret' && later && field.later !== undefined) {
        secrets.delete(field.name);
        answers[field.name] = SECRET_LATER;
        prompter.say([`${field.label} is given later too, with the same command.`]);
      } else if (field.kind === 'secret') {
        const secret = await prompter.askSecret(field);
        if (secret === undefined) {
          secrets.delete(field.name);
          later = field.required && (await givenLater(opts, prompter, field, answers));
          answers[field.name] = later ? SECRET_LATER : '';
        } else {
          secrets.set(field.name, secret);
          answers[field.name] = SECRET_PROVIDED;
        }
      } else if (field.name === `${FLAYR}.${FLAYR_PICK}`) {
        const key = secrets.get(`${FLAYR}.${FLAYR_KEY}`);
        if (!key) continue;
        const list = await listFlayr(key);
        if (!list.length) throw new Error('No readable Flayr characters for this brand.');
        const choices = list.map((item, i) => `${i + 1}. ${item.name}`);
        const pick = await prompter.ask({ ...field, kind: 'choice', choices }, (value) =>
          choices.includes(String(value)) ? undefined : 'Choose a listed character.',
        );
        answers[field.name] = list[choices.indexOf(String(pick))]?.id ?? '';
      } else {
        answers[field.name] = await prompter.ask(field, (value) => fieldProblem(field, value));
      }
    }
    const problems = problemsFor(opts, step.id, answers);
    if (problems.length === 0) {
      if (await keysAccepted(opts, prompter, step, secrets)) return;
      // Only the keys are asked again; the step's other answers stand.
      for (const field of step.fields) {
        if (field.kind !== 'secret') continue;
        delete answers[field.name];
        secrets.delete(field.name);
      }
      continue;
    }
    prompter.problem(problems);
    // Ask the step again from nothing, so no unusable answer is carried forward.
    for (const field of step.fields) {
      delete answers[field.name];
      secrets.delete(field.name);
    }
  }
}

/** The answers worth keeping between runs: everything but the marker of a key typed in this run. */
function keptAnswers(answers: Answers): Answers {
  return Object.fromEntries(Object.entries(answers).filter(([, value]) => value !== SECRET_PROVIDED));
}

/** Offers the answers of a setup left part way; the flags of this run win over them. */
async function pickUp(opts: WizardRunOptions, prompter: WizardPrompter): Promise<Answers> {
  const saved = opts.progress?.read();
  if (saved === undefined) return {};
  if (await prompter.confirm(`Setup stopped at "${saved.step}" last time. Pick up at that step?`)) {
    prompter.say(['Keys are not kept between runs: a key step is asked again.']);
    return saved.answers;
  }
  opts.progress?.clear();
  return {};
}

async function runInteractive(opts: WizardRunOptions, prompter: WizardPrompter): Promise<WizardRunResult> {
  const answers: Record<string, AnswerValue> = { ...(await pickUp(opts, prompter)), ...opts.answers };
  const secrets = new Map<string, Secret>();
  const visited = new Set<string>();
  for (;;) {
    // The plan is rebuilt after every step: an answer can add steps (an adapter's) or hide them.
    const plan = planFor(opts, answers);
    const step = plan.steps.find((candidate) => !visited.has(candidate.id));
    if (step === undefined || step.id === APPLY_STEP_ID) {
      return finish(opts, answers, secrets, plan.steps, (lines) => prompter.say(lines));
    }
    visited.add(step.id);
    opts.progress?.write(keptAnswers(answers), progressTitle(step));
    if (step.id === REVIEW_STEP_ID) {
      prompter.step(step.title, step.help);
      prompter.say([
        ...reviewLines(plan.steps, answers, adapterTitles(opts.registry)),
        // A capability no adapter serves is not a decision, so the review leaves it out (PANT-3165).
        ...(plan.notes ?? []),
      ]);
      const question =
        opts.scope === undefined ? 'Create this receptionist?' : `Change ${opts.scope.capability} like this?`;
      if (!(await prompter.confirm(question))) throw new WizardCancelled();
      continue;
    }
    // A protected value is typed at the prompt: nothing handed in beforehand stands for one.
    for (const field of step.fields) {
      if (field.kind === 'secret' && !secrets.has(field.name)) delete answers[field.name];
    }
    await askStep(opts, prompter, step, answers, secrets);
  }
}

/**
 * Runs the wizard to the end: every step answered, then apply, then verify. A scripted run asks
 * nothing; it takes declared defaults, refuses a missing or unusable answer naming the field, and can
 * neither skip the recording question nor set `may_respond`. Apply runs once, and only when every
 * step is answered; on any refusal or cancellation nothing was created.
 */
export async function runWizard(given: WizardRunOptions): Promise<WizardRunResult> {
  const refused = mayRespondProblem(given.answers ?? {});
  if (refused !== undefined) return { ok: false, reason: `${refused} Nothing was created.` };
  const planned = plannedProblem(given.answers ?? {});
  if (planned !== undefined) return { ok: false, reason: `${planned} Nothing was created.` };
  // `stack: recommended` and per-piece `stack.<piece>` answers, from any caller, become the plan's own keys.
  const stack = normalizeStackAnswers(given.answers ?? {});
  if (!stack.ok) return { ok: false, reason: `${stack.reason} Nothing was created.` };
  // So do the role answers of older files (PANT-3395).
  const roles = normalizeRoleAnswers(stack.answers);
  if (!roles.ok) return { ok: false, reason: `${roles.reason} Nothing was created.` };
  const opts: WizardRunOptions = { ...given, answers: roles.answers };
  if (opts.scripted) return runScripted(opts);
  if (opts.prompter === undefined) throw new Error('runWizard: an interactive run needs a prompter');
  try {
    return await runInteractive(opts, opts.prompter);
  } catch (error) {
    if (error instanceof WizardCancelled) return { ok: false, reason: error.message, cancelled: true };
    throw error;
  }
}
