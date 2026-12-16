// The wizard's own steps (R0.16): identity, type, review, apply and verify, and the receptionist
// types as setup sees them. Identity and type ask; review, apply and verify have nothing to answer and are
// carried out by the runner in that order once every other step is answered.
import type { Answers } from '@cardea/conversation';
import { CAPABILITY_IDS } from '../../capabilities.js';
import { CHARACTER_CAPABILITY } from '../../contracts/character.js';
import { blurbField, brandField, slugField } from '../../operations/ops/fields.js';
import { DEFAULT_TYPE as SETTINGS_DEFAULT_TYPE, TYPE_PRESETS as SETTINGS_PRESETS } from '../../settings/presets.js';
import { TYPE_IDS } from '../../settings/schema.js';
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

export const CALENDAR_CAPABILITY = 'calendar';
export const CHANNEL_CAPABILITY = 'channel';
export const MEMORY_CAPABILITY = 'memory';
export const NUMBERS_CAPABILITY = 'numbers';
export const VOICE_RUNTIME_CAPABILITY = 'voice_runtime';

/**
 * Not asked while a receptionist is set up: only an adapter added later needs a voice of its own, and
 * the question would look as if phone calls did. A script may answer it, and `settings wizard` asks it.
 */
export const ASKED_LATER: readonly string[] = Object.freeze(['tts', CHARACTER_CAPABILITY]);

/**
 * Whether setup asks about `capability` per receptionist: `secrets` is always local, `storage` is
 * install-level, and `room_sound` has its own step (which sound, or none) and one adapter.
 */
export function isSetupCapability(capability: string): boolean {
  return capability !== 'secrets' && capability !== 'storage' && capability !== 'room_sound';
}

/**
 * What a type asks about: every capability but `secrets` (protected values always go to the local
 * secrets file). Memory is required; the others may stay without an adapter, which is what Enter
 * gives. A capability with no adapter in this build is reported as not available and skipped.
 */
function asks(memoryDefault: string | null): readonly CapabilityAsk[] {
  return Object.freeze(
    CAPABILITY_IDS.filter(isSetupCapability).map((capability): CapabilityAsk => {
      if (capability !== 'memory') return { capability, required: false };
      return memoryDefault === null
        ? { capability, required: true }
        : { capability, required: true, default: memoryDefault };
    }),
  );
}

/**
 * The receptionist types (D17), read from the settings model's presets: the id, the title, the
 * level and the memory adapter a new receptionist of the type starts on. A preset with no memory
 * adapter (B6.7) asks for one and has no default. Every type takes calls, so every type is asked
 * the recording question.
 */
export const TYPE_PRESETS: readonly TypePreset[] = Object.freeze(
  TYPE_IDS.map((id): TypePreset => {
    const preset = SETTINGS_PRESETS[id];
    return { id: preset.type, title: preset.title, level: preset.level, asks: asks(preset.memory), records: true };
  }),
);

/** The type Enter gives. */
export const DEFAULT_TYPE: string = SETTINGS_DEFAULT_TYPE;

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
 * shown as set or not set; its value is not in the answers and cannot be printed from here. One that is
 * never asked is left out: it is settled after the review.
 */
export function reviewLines(steps: readonly PlanStep[], answers: Answers): string[] {
  return steps.flatMap((step) =>
    step.fields.flatMap((field) => {
      const value = answers[field.name];
      const empty = value === undefined || value === '';
      if (field.kind !== 'secret') return [`${field.name}: ${empty ? '-' : String(value)}`];
      return field.silent === true && empty ? [] : [`${field.name}: ${empty ? 'not set' : 'set'}`];
    }),
  );
}
