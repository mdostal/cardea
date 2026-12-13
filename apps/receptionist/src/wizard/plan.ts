// The wizard's plan builder (R0.16, B6.1). It is pure: given the adapter registry, a type preset and
// the answers so far, it says which steps apply, in order, and which one still needs an answer. The
// result is plain data, so the runner, the operations and a later graphical front end work from the
// same plan; nothing here reads a terminal, a file or the store.
//
// Answers are one flat document. Core fields use their own names (`slug`, `recording.audio_default`),
// an adapter choice is `adapters.<capability>` and an adapter's own field is `<adapter id>.<field>`;
// the adapter's `when` and `check` still see their fields under the names the adapter gave them.
import type { AdapterDescriptor, Answers, Registry, WizardField, WizardStep } from '@cardea/conversation';
import { APPLY_STEP, IDENTITY_STEP, REVIEW_STEP, TYPE_STEP, VERIFY_STEP } from './steps/core.js';
import { RECORDING_STEP } from './steps/recording.js';

/** One value of an answers document. */
export type AnswerValue = Answers[string];

/**
 * A field as the application's wizard asks it: the engine's field plus what only the application's
 * own steps use. An adapter's field carries none of the extras.
 */
export interface PlanField extends WizardField {
  help?: string;
  /** Taken when nothing else is given: Enter at the prompt, or a scripted run that leaves the field out. */
  default?: string | boolean;
  /** Preselected at the prompt only. A scripted run never takes it: the field must be answered. */
  suggested?: string | boolean;
  /** Never asked at the prompt; it takes its default unless an answers document sets it. */
  silent?: boolean;
  /** How the two answers of a `boolean` field read at the prompt. */
  labels?: { yes: string; no: string };
}

/** A step the application defines itself (identity, type, recording, review, apply, verify). */
export interface CoreWizardStep extends Omit<WizardStep, 'fields'> {
  fields: readonly PlanField[];
}

/** One step of a built plan: data only, with every field under its key in the answers document. */
export interface PlanStep {
  id: string;
  title: string;
  help?: string;
  fields: PlanField[];
}

/** One capability a receptionist type asks about during setup. */
export interface CapabilityAsk {
  capability: string;
  /** The adapter taken when the operator presses Enter. Ignored when it is not registered. */
  default?: string;
  /** A required capability has no "none" choice. */
  required: boolean;
}

/**
 * What the plan needs to know of a receptionist type. The settings model (f5-settings-model) owns
 * the full preset; this is the part setup reads.
 */
export interface TypePreset {
  id: string;
  title: string;
  level: 'basic' | 'responding';
  /** The capabilities asked about, in the order they are asked. */
  asks: readonly CapabilityAsk[];
  /** A type that takes calls records them or not by an explicit choice (B6.19). */
  records: boolean;
}

export interface WizardPlan {
  /** Every step that applies to these answers, in order. */
  steps: PlanStep[];
  /** The first step that still needs an answer, or `null` when the answers are complete. */
  next: PlanStep | null;
  /** The capabilities the type asks about that no adapter serves; each is one line and skipped. */
  unavailable: string[];
}

/** The adapter choice that means "no adapter for this capability". */
export const NO_ADAPTER = 'none';

/**
 * What an answers document holds for a `secret` field once its value is held elsewhere: typed at the
 * prompt, or read by the answers loader from a file. The value itself is never an answer.
 */
export const SECRET_PROVIDED = '[provided]';

/** The key of the adapter choice of one capability. */
export function adapterChoiceKey(capability: string): string {
  return `adapters.${capability}`;
}

/** The key of one adapter field in the answers document. */
export function adapterFieldKey(adapterId: string, field: string): string {
  return `${adapterId}.${field}`;
}

interface ResolvedStep {
  view: PlanStep;
  check?: (answers: Answers) => string | undefined;
}

function coreStep(step: CoreWizardStep): ResolvedStep {
  const view: PlanStep = { id: step.id, title: step.title, fields: step.fields.map((field) => ({ ...field })) };
  if (step.help !== undefined) view.help = step.help;
  return step.check === undefined ? { view } : { view, check: (answers) => step.check?.(answers) };
}

/** The answers one adapter sees: its own fields, under the names it gave them. */
function adapterAnswers(adapterId: string, answers: Answers): Answers {
  const prefix = `${adapterId}.`;
  const own: Record<string, AnswerValue> = {};
  for (const [key, value] of Object.entries(answers)) {
    if (key.startsWith(prefix)) own[key.slice(prefix.length)] = value;
  }
  return own;
}

function adapterStep(adapter: AdapterDescriptor<string>, step: WizardStep): ResolvedStep {
  const view: PlanStep = {
    id: adapterFieldKey(adapter.id, step.id),
    title: step.title,
    fields: step.fields.map((field) => {
      const copy: PlanField = {
        name: adapterFieldKey(adapter.id, field.name),
        label: field.label,
        kind: field.kind,
        required: field.required,
      };
      if (field.choices !== undefined) copy.choices = [...field.choices];
      return copy;
    }),
  };
  if (step.help !== undefined) view.help = step.help;
  if (step.check === undefined) return { view };
  return { view, check: (answers) => step.check?.(adapterAnswers(adapter.id, answers)) };
}

function choiceStep(ask: CapabilityAsk, adapters: readonly AdapterDescriptor<string>[]): ResolvedStep {
  const ids: string[] = adapters.map((adapter) => adapter.id);
  const field: PlanField = {
    name: adapterChoiceKey(ask.capability),
    label: `Adapter for ${ask.capability}`,
    kind: 'choice',
    required: true,
    choices: ask.required ? ids : [...ids, NO_ADAPTER],
  };
  if (ask.default !== undefined && ids.includes(ask.default)) field.default = ask.default;
  else if (!ask.required) field.default = NO_ADAPTER;
  return {
    view: {
      id: adapterChoiceKey(ask.capability),
      title: `Choose the ${ask.capability} adapter`,
      help: adapters.map((adapter) => `${adapter.id}: ${adapter.title}. ${adapter.summary}`).join('\n'),
      fields: [field],
    },
  };
}

function resolve(
  registry: Registry,
  preset: TypePreset,
  answers: Answers,
  only?: string,
): { steps: ResolvedStep[]; unavailable: string[] } {
  const choices: ResolvedStep[] = [];
  const adapterSteps: ResolvedStep[] = [];
  const unavailable: string[] = [];
  for (const ask of preset.asks) {
    if (only !== undefined && ask.capability !== only) continue;
    const adapters = registry.byCapability(ask.capability);
    if (adapters.length === 0) {
      unavailable.push(ask.capability);
      continue;
    }
    choices.push(choiceStep(ask, adapters));
    const chosen = adapters.find((adapter) => adapter.id === answers[adapterChoiceKey(ask.capability)]);
    if (chosen === undefined) continue;
    const own = adapterAnswers(chosen.id, answers);
    for (const step of chosen.wizardSteps) {
      if (step.when === undefined || step.when(own)) adapterSteps.push(adapterStep(chosen, step));
    }
  }
  // One capability reconfigured on its own: its choice and its adapter's steps, then review and apply.
  if (only !== undefined) {
    return { steps: [...choices, ...adapterSteps, coreStep(REVIEW_STEP), coreStep(APPLY_STEP)], unavailable };
  }
  return {
    steps: [
      coreStep(IDENTITY_STEP),
      coreStep(TYPE_STEP),
      ...choices,
      ...adapterSteps,
      ...(preset.records ? [coreStep(RECORDING_STEP)] : []),
      coreStep(REVIEW_STEP),
      coreStep(APPLY_STEP),
      coreStep(VERIFY_STEP),
    ],
    unavailable,
  };
}

/**
 * Why `value` is not a usable answer to `field`, naming the field, or `undefined` when it is. The
 * prompt, a scripted run and an answers document are all held to this one rule.
 */
export function fieldProblem(field: PlanField, value: AnswerValue): string | undefined {
  if (value === undefined) return `${field.name} has no answer (${field.label}).`;
  const empty = typeof value === 'string' && value.trim() === '';
  if (empty && field.kind !== 'boolean') {
    return field.required ? `${field.name} is required (${field.label}).` : undefined;
  }
  switch (field.kind) {
    case 'secret':
      return value === SECRET_PROVIDED
        ? undefined
        : `${field.name} is a protected value: type it at the prompt or name a file holding it as ${field.name}_FILE in an answers file. It is never given inline.`;
    case 'boolean':
      return typeof value === 'boolean' ? undefined : `${field.name} must be true or false.`;
    case 'choice': {
      const choices = field.choices ?? [];
      return typeof value === 'string' && choices.includes(value)
        ? undefined
        : `${field.name} must be one of: ${choices.join(', ')}.`;
    }
    default:
      return typeof value === 'string' ? undefined : `${field.name} must be text.`;
  }
}

function problemsOf(step: ResolvedStep, answers: Answers): string[] {
  const problems = step.view.fields.flatMap((field) => fieldProblem(field, answers[field.name]) ?? []);
  if (problems.length > 0) return problems;
  const failed = step.check?.(answers);
  return failed === undefined ? [] : [`${step.view.id}: ${failed}`];
}

/**
 * Builds the plan for these answers. The order is identity, type, one adapter choice per capability
 * the type asks about that has an adapter, the chosen adapters' steps (those their `when` keeps),
 * recording for a type that records, review, apply, verify. A step with nothing to answer is never
 * `next`: review, apply and verify are carried out by the runner once `next` is `null`.
 *
 * With `only`, the plan reconfigures that one capability of an existing receptionist (B6.8): its
 * adapter choice, the chosen adapter's steps, review and apply. Nothing else is asked.
 */
export function buildWizardPlan(registry: Registry, preset: TypePreset, answers: Answers, only?: string): WizardPlan {
  const { steps, unavailable } = resolve(registry, preset, answers, only);
  const next = steps.find((step) => problemsOf(step, answers).length > 0);
  return { steps: steps.map((step) => step.view), next: next?.view ?? null, unavailable };
}

/**
 * Why one step of the plan cannot be taken as answered: one line per field without a usable answer,
 * or the step's own check when every field has one. Empty when the step is complete or not in the plan.
 */
export function stepProblems(
  registry: Registry,
  preset: TypePreset,
  stepId: string,
  answers: Answers,
  only?: string,
): string[] {
  const step = resolve(registry, preset, answers, only).steps.find((candidate) => candidate.view.id === stepId);
  return step === undefined ? [] : problemsOf(step, answers);
}
