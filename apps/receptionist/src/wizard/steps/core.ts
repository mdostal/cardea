// The wizard's own steps (R0.16): identity, type, review, apply and verify, and the table of
// receptionist types. Identity and type ask; review, apply and verify have nothing to answer and are
// carried out by the runner in that order once every other step is answered.
import type { Answers } from '@cardea/conversation';
import { CAPABILITY_IDS } from '../../capabilities.js';
import { blurbField, brandField, slugField } from '../../operations/ops/fields.js';
import type { CapabilityAsk, CoreWizardStep, PlanStep, TypePreset } from '../plan.js';

export const IDENTITY_STEP_ID = 'identity';
export const TYPE_STEP_ID = 'type';
export const REVIEW_STEP_ID = 'review';
export const APPLY_STEP_ID = 'apply';
export const VERIFY_STEP_ID = 'verify';

export const SLUG_KEY = 'slug';
export const BRAND_KEY = 'brand';
export const BLURB_KEY = 'blurb';
export const TYPE_KEY = 'type';

/** The adapter a new receptionist remembers with unless the operator chooses another. */
const BUILT_IN_MEMORY = 'memory.builtin';

/**
 * What a type asks about: every capability but `secrets` (protected values always go to the local
 * secrets file). Memory is required; the others may stay without an adapter, which is what Enter
 * gives. A capability with no adapter in this build is reported as not available and skipped.
 */
function asks(memoryDefault: string | undefined): readonly CapabilityAsk[] {
  return Object.freeze(
    CAPABILITY_IDS.filter((capability) => capability !== 'secrets').map((capability): CapabilityAsk => {
      if (capability !== 'memory') return { capability, required: false };
      return memoryDefault === undefined
        ? { capability, required: true }
        : { capability, required: true, default: memoryDefault };
    }),
  );
}

/**
 * The receptionist types (D17). Until the settings model lands (f5-settings-model) this table is the
 * wizard's own; it then reads the settings presets instead.
 */
export const TYPE_PRESETS: readonly TypePreset[] = Object.freeze([
  {
    id: 'incoming-calls',
    title: 'Takes incoming calls: screens, takes a message or forwards.',
    level: 'basic',
    asks: asks(BUILT_IN_MEMORY),
    records: true,
  },
  {
    id: 'full',
    title: 'Takes calls and may answer on its own once you turn responding on.',
    level: 'responding',
    asks: asks(BUILT_IN_MEMORY),
    records: true,
  },
  {
    id: 'internal-call-centre',
    title: 'An internal call centre: responding, with a memory you choose.',
    level: 'responding',
    // Memory is asked and not defaulted (B6.7): the operator decides where a call centre's memory lives.
    asks: asks(undefined),
    records: true,
  },
] as const);

/** The type Enter gives. */
export const DEFAULT_TYPE = 'incoming-calls';

/** The preset the answers name, or the default type's while the type is not answered yet. */
export function presetOf(answers: Answers): TypePreset {
  const preset =
    TYPE_PRESETS.find((candidate) => candidate.id === answers[TYPE_KEY]) ??
    TYPE_PRESETS.find((candidate) => candidate.id === DEFAULT_TYPE);
  if (preset === undefined) throw new Error(`the type table has no ${DEFAULT_TYPE} preset`);
  return preset;
}

function firstIssue(result: { success: boolean; error?: { issues: { message: string }[] } }): string | undefined {
  return result.success ? undefined : (result.error?.issues[0]?.message ?? 'not valid');
}

export const IDENTITY_STEP: CoreWizardStep = {
  id: IDENTITY_STEP_ID,
  title: 'Your receptionist',
  help: [
    'Three answers set it up; press Enter through the rest.',
    'The slug is its short name in commands and paths: a-z, 0-9 and "-".',
    'The brand is the name callers hear. The blurb is one line on what it is for.',
  ].join('\n'),
  fields: [
    { name: SLUG_KEY, label: 'Slug', kind: 'text', required: true },
    { name: BRAND_KEY, label: 'Brand', kind: 'text', required: true },
    { name: BLURB_KEY, label: 'Blurb', kind: 'text', required: false },
  ],
  // The same rules as `init` and `receptionist add`: the operations' own field schemas.
  check(answers) {
    const problems = [
      [SLUG_KEY, firstIssue(slugField.safeParse(answers[SLUG_KEY]))],
      [BRAND_KEY, firstIssue(brandField.safeParse(answers[BRAND_KEY]))],
      [BLURB_KEY, firstIssue(blurbField.safeParse(answers[BLURB_KEY]))],
    ].flatMap(([key, problem]) => (problem === undefined ? [] : [`${key}: ${problem}`]));
    return problems.length === 0 ? undefined : problems.join('; ');
  },
};

export const TYPE_STEP: CoreWizardStep = {
  id: TYPE_STEP_ID,
  title: 'What kind of receptionist',
  help: [
    ...TYPE_PRESETS.map((preset) => `${preset.id} (${preset.level}): ${preset.title}`),
    'No type answers on its own until you turn responding on yourself, after setup.',
  ].join('\n'),
  fields: [
    {
      name: TYPE_KEY,
      label: 'Type',
      kind: 'choice',
      required: true,
      choices: TYPE_PRESETS.map((preset) => preset.id),
      default: DEFAULT_TYPE,
    },
  ],
};

export const REVIEW_STEP: CoreWizardStep = {
  id: REVIEW_STEP_ID,
  title: 'Review',
  help: 'What will be created. Nothing is written before you confirm.',
  fields: [],
};

export const APPLY_STEP: CoreWizardStep = {
  id: APPLY_STEP_ID,
  title: 'Create the receptionist',
  fields: [],
};

export const VERIFY_STEP: CoreWizardStep = {
  id: VERIFY_STEP_ID,
  title: 'Check the result',
  fields: [],
};

/**
 * The review page: one line per answered field of the plan, in plan order. A protected value is
 * shown as set or not set; its value is not in the answers and cannot be printed from here.
 */
export function reviewLines(steps: readonly PlanStep[], answers: Answers): string[] {
  return steps.flatMap((step) =>
    step.fields.map((field) => {
      const value = answers[field.name];
      if (field.kind === 'secret') return `${field.name}: ${value === '' || value === undefined ? 'not set' : 'set'}`;
      return `${field.name}: ${value === undefined || value === '' ? '-' : String(value)}`;
    }),
  );
}
