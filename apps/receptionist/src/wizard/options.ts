// Every choice of the setup wizard as the operator reads it (PANT-2740): a plain label, one line on
// what it is for and, for an adapter, what it costs and how fast it is. The words come from one table,
// adapters/labels.ts, with the cost and speed from adapters/stack.ts. The value stays the raw id: the
// answer an answers file holds and settings store. A front end shows the label and keeps the id for
// "Technical names" (browser) or "?" (terminal).
import {
  ADAPTER_LABELS,
  FIELD_OPTION_LABELS,
  NO_ADAPTER_WORDS,
  type OptionWords,
  OTHER_MODEL_WORDS,
  PROVIDER_NAMED_FIELD,
} from '../adapters/labels.js';
import {
  DEFAULT_PROFILE,
  describeModel,
  modelsOf,
  rankModels,
  STUDY_SNAPSHOT,
  type StudyProvider,
} from '../adapters/llm/model-study/index.js';
import { plannedAdapter, plannedFor } from '../adapters/planned.js';
import { ADAPTER_NOTES } from '../adapters/stack.js';

/** One option of a `choice` field: the value answered, and how it is shown. */
export interface ChoiceOption {
  /** The answer itself, the raw id: what an answers file holds. */
  value: string;
  /** What the option is called, in plain words. */
  label: string;
  /** One line on what it is for. */
  about?: string;
  /** What it costs and how fast it is, in words. */
  note?: string;
  /**
   * Set on an option that is planned and not built yet (PANT-3021): shown after the built ones,
   * greyed, with the ticket that builds it. It is never a choice: the field's `choices` do not hold it.
   */
  planned?: { ticket: string };
}

/** The words of one value of the choice field `fieldName`, or undefined when the table has none. */
export function optionWords(fieldName: string, value: string): OptionWords | undefined {
  const own = FIELD_OPTION_LABELS[fieldName]?.[value];
  if (own !== undefined) return own;
  if (PROVIDER_NAMED_FIELD.test(fieldName)) return value === 'other' ? OTHER_MODEL_WORDS : undefined;
  if (value === 'none') return NO_ADAPTER_WORDS;
  const planned = plannedAdapter(value);
  if (planned !== undefined) return { label: planned.label, about: planned.about };
  return ADAPTER_LABELS[value];
}

/** `llm.google.model`: the choice of a model the model study has ranked (PANT-2911). */
const STUDIED_MODEL_FIELD = /^llm\.(openai|anthropic|google)\.model$/;

/** What the model study says of one model of a provider's model step, for the profile the wizard asks for. */
function studied(fieldName: string, value: string): { note?: string; pick: boolean; pickId?: string } {
  const provider = STUDIED_MODEL_FIELD.exec(fieldName)?.[1] as StudyProvider | undefined;
  if (provider === undefined) return { pick: false };
  const ranked = rankModels(modelsOf(STUDY_SNAPSHOT, provider), DEFAULT_PROFILE);
  const model = ranked.find((m) => m.id === value);
  const pickId = ranked.find((m) => m.pick)?.id;
  return {
    ...(model === undefined ? {} : { note: describeModel(model, DEFAULT_PROFILE) }),
    pick: pickId !== undefined && pickId === value,
    ...(pickId === undefined ? {} : { pickId }),
  };
}

/**
 * One option of `fieldName`; `recommended` marks the one Cardea recommends. A model the study has ranked carries its
 * score, the cost of a call and the wait as its note, and the study's pick is marked unless a caller says otherwise.
 */
export function choiceOption(fieldName: string, value: string, recommended?: string | null): ChoiceOption {
  const words = optionWords(fieldName, value);
  const study = studied(fieldName, value);
  const marked =
    (value === recommended || (recommended === undefined && study.pick)) &&
    !(words?.label ?? '').includes('recommended');
  const option: ChoiceOption = { value, label: `${words?.label ?? value}${marked ? ' (recommended)' : ''}` };
  if (words?.about !== undefined) option.about = words.about;
  const note = ADAPTER_NOTES[value] ?? study.note;
  if (note !== undefined) option.note = note;
  return option;
}

/** The ids of a `multi` answer (PANT-3395): comma-separated text, each id once, in the order given. */
export function pickedOf(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  const ids = value.split(',').map((id) => id.trim());
  return [...new Set(ids.filter((id) => id !== ''))];
}

/** The options of a choice field, in the order of its choices. */
export function choiceOptions(
  field: { name: string; choices?: readonly string[] },
  recommended?: string | null,
): ChoiceOption[] {
  return (field.choices ?? []).map((value) => choiceOption(field.name, value, recommended));
}

/** The options for the planned adapters of `capability`: after the built ones, greyed, never a choice. */
export function plannedOptions(capability: string): ChoiceOption[] {
  return plannedFor(capability).map((entry) => ({
    value: entry.id,
    label: entry.label,
    about: entry.about,
    planned: { ticket: entry.ticket },
  }));
}

/** The options a person can pick: the planned ones are left out. */
export function pickableOptions<T extends { planned?: unknown }>(options: readonly T[]): T[] {
  return options.filter((option) => option.planned === undefined);
}

/** How one answer of `fieldName` reads: its label, or the answer itself when it has none. */
export function optionLabel(fieldName: string, value: string): string {
  return optionWords(fieldName, value)?.label ?? value;
}

/**
 * Gives every `choice` and `multi` field that has none its options. A field whose options were set where it was
 * made (an adapter choice, which marks the recommended one) keeps them.
 */
export function labelChoices(
  fields: { name: string; kind: string; choices?: readonly string[]; options?: ChoiceOption[] }[],
): void {
  for (const field of fields) {
    if (
      (field.kind !== 'choice' && field.kind !== 'multi') ||
      field.options !== undefined ||
      field.choices === undefined
    )
      continue;
    field.options = choiceOptions(field);
  }
}

/**
 * The answer `typed` names among `options`: its id, its label (without the "(recommended)" mark) or
 * its number in the list, each without regard to case. Undefined when it names none.
 */
export function answerFor(all: readonly ChoiceOption[], typed: string): string | undefined {
  // A planned option has no number and is never an answer (PANT-3021).
  const options = pickableOptions(all);
  const text = typed.trim().toLowerCase();
  if (text === '') return undefined;
  if (/^\d+$/.test(text)) return options[Number(text) - 1]?.value;
  const bare = (label: string) => label.replace(/\s*\(recommended\)$/i, '').toLowerCase();
  return options.find(
    (option) =>
      option.value.toLowerCase() === text || option.label.toLowerCase() === text || bare(option.label) === text,
  )?.value;
}
