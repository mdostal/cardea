// "Try it first" (PANT-3395): right after the model the wizard asks whether to make the assistants now and
// talk to them, or to set up the phone and the rest before that. Talking first answers every later question
// that has a usable default with that default, so only the recording question is still asked; nothing it
// leaves out is lost, and the finished page says how to set up each part afterwards.
import type { Answers } from '@cardea/conversation';
import type { CoreWizardStep, PlanField } from '../plan.js';

export const TALK_FIRST_KEY = 'talk.first';
export const TALK_FIRST_STEP_ID = 'talk_first';

export const TALK_FIRST_STEP: CoreWizardStep = {
  id: TALK_FIRST_STEP_ID,
  title: 'Talk to it first?',
  help: [
    'You can make it now and have a test talk. Right after it, on the next page, you connect your phone and your calendar.',
    'Or set those up first. You can skip any part.',
  ].join('\n'),
  fields: [
    {
      name: TALK_FIRST_KEY,
      label: 'What would you like to do next?',
      kind: 'boolean',
      required: true,
      // A script gives the answers it wants set up, so left out it goes on with the rest, as before.
      default: false,
      suggested: true,
      labels: { yes: 'make it now and talk to it', no: 'set up the phone and the rest first' },
    },
  ],
};

export const talksFirst = (answers: Answers): boolean => answers[TALK_FIRST_KEY] === true;

/** The value a field is left at when it is not asked, or undefined when it has none and must be asked. */
function resting(field: PlanField): string | boolean | undefined {
  if (field.default !== undefined) return field.default;
  return field.required || field.kind === 'boolean' || field.kind === 'secret' ? undefined : '';
}

/**
 * The step answered without asking: every field silent on its default (`value` when given), an optional one
 * left empty. A step with a question that has no usable default is returned as it is, and asked.
 */
export function quieted(step: CoreWizardStep, value?: boolean): CoreWizardStep {
  const rests = step.fields.map((field) => value ?? resting(field));
  if (rests.some((rest) => rest === undefined)) return step;
  return {
    ...step,
    fields: step.fields.map((field, index) => {
      const { suggested: _, ...rest } = field;
      return { ...rest, default: rests[index] as string | boolean, silent: true };
    }),
  };
}
