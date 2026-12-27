// One question about the AI model (PANT-3459). The simulated people of 25 December read a separate "Where the model
// runs" as where Cardea runs: 16 of 18 chose "On your own computer", and 10 of them then picked OpenAI or Google.
// So the model choice alone asks it: it says first that Cardea runs on this computer either way, lists the
// recommended model online first, the other models online after it, each with what it typically costs, and a model
// on your own computer last, for people who already run one.
import type { Answers } from '@cardea/conversation';
import { modelCostNote } from '../costs.js';
import type { ChoiceOption } from '../options.js';
import type { PlanStep } from '../plan.js';
import { LOCAL_MODEL_ADAPTER } from './where.js';

const MODEL_CHOICE_KEY = 'adapters.llm';
const NO_MODEL = 'none';

/** The model question's first sentence. */
export const MODEL_CHOICE_LEAD =
  'Cardea itself runs on this computer either way; this is only about which AI it uses to think.';

/** The "Cost: …" sentence a model's note opens with, replaced by the amount when there is one. */
const COST_SENTENCE = /^Cost: [^.]*\.\s*/;

/**
 * The model choice of a setup as one question: its lead, its options in order (recommended, the other models online,
 * one on your own computer, none) and the amount on each model online whose cost the repository knows.
 */
export function oneModelQuestion(steps: readonly PlanStep[], answers: Answers): void {
  const step = steps.find((candidate) => candidate.id === MODEL_CHOICE_KEY);
  const field = step?.fields.find((candidate) => candidate.name === MODEL_CHOICE_KEY);
  if (step === undefined || field === undefined) return;
  step.help = step.help === undefined || step.help === '' ? MODEL_CHOICE_LEAD : `${MODEL_CHOICE_LEAD}\n${step.help}`;
  const options = field.options ?? [];
  const recommended = options.find((option) => option.planned === undefined && option.label.endsWith(' (recommended)'));
  const rank = (value: string, planned = false): number => {
    if (planned) return 4;
    if (value === recommended?.value) return 0;
    if (value === LOCAL_MODEL_ADAPTER) return 2;
    return value === NO_MODEL ? 3 : 1;
  };
  if (field.choices !== undefined) field.choices = inOrder(field.choices, (value) => rank(value));
  field.options = inOrder(options, (option) => rank(option.value, option.planned !== undefined)).map((option) =>
    withCost(option, answers),
  );
}

/** `values` sorted by `rank`, keeping their order within a rank. */
function inOrder<T>(values: readonly T[], rank: (value: T) => number): T[] {
  return values
    .map((value, index) => ({ value, index }))
    .sort((a, b) => rank(a.value) - rank(b.value) || a.index - b.index)
    .map((entry) => entry.value);
}

/** A model online with what it typically costs for the month's conversations, when that is known. */
function withCost(option: ChoiceOption, answers: Answers): ChoiceOption {
  if (option.planned !== undefined || option.value === LOCAL_MODEL_ADAPTER || option.value === NO_MODEL) return option;
  const cost = modelCostNote(option.value, answers);
  if (cost === undefined) return option;
  const rest = (option.note ?? '').replace(COST_SENTENCE, '');
  return { ...option, note: rest === '' ? cost : `${cost} ${rest}` };
}
