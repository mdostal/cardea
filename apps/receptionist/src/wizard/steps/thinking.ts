// The wizard's thinking step (PANT-3537, D134): the quick model alone, or with a deep thinker behind it. Asked
// once the talking model is chosen, and only when its company has a stronger model. The default is the deep
// thinker, which settings store as nothing at all; "Quick only" is the one answer that is written down.
import type { Answers } from '@cardea/conversation';
import { costOfCall, defaultDeepModel, type NamedModel } from '../../adapters/llm/deep.js';
import { suggestionsFor } from '../../adapters/llm/models.js';
import { PRICES_AS_OF, usd } from '../../adapters/prices.js';
import type { CoreWizardStep, PlanField } from '../plan.js';

export const THINKING_KEY = 'brain.mode';
export const THINKING_CHOICES = ['layered', 'quick'] as const;

/** The answer as an answers file may give it, whichever model talks. */
export const THINKING_FIELD: PlanField = {
  name: THINKING_KEY,
  label: 'How it thinks',
  kind: 'choice',
  required: false,
  default: THINKING_CHOICES[0],
  choices: [...THINKING_CHOICES],
};

const CALLS = 100;

/** The talking model as answered so far: the one named, or the one the model step preselects. */
function frontOf(answers: Answers): NamedModel | undefined {
  const adapter = answers['adapters.llm'];
  const provider = typeof adapter === 'string' ? /^llm\.(google|openai|anthropic)$/.exec(adapter)?.[1] : undefined;
  if (provider === undefined || typeof adapter !== 'string') return undefined;
  const chosen = answers[`${adapter}.model`];
  const other = answers[`${adapter}.model_other`];
  const model =
    chosen === 'other' && typeof other === 'string' && other !== ''
      ? other
      : typeof chosen === 'string' && chosen !== ''
        ? chosen
        : suggestionsFor(provider as 'google' | 'openai' | 'anthropic').default;
  return { adapter, model };
}

function costNote(models: readonly (number | null)[]): string | undefined {
  if (models.some((cost) => cost === null)) return undefined;
  const total = models.reduce<number>((sum, cost) => sum + (cost ?? 0), 0);
  return `About ${usd(CALLS * total)} for ${CALLS} calls, at typical prices as of ${PRICES_AS_OF}.`;
}

/** The step, or undefined when there is nothing to choose: no hosted model, or none stronger in its company. */
export function thinkingStep(answers: Answers): CoreWizardStep | undefined {
  const front = frontOf(answers);
  const deep = front === undefined ? undefined : defaultDeepModel(front);
  if (front === undefined || deep === undefined) return undefined;
  const quickCost = costOfCall(front, 'front');
  const quick = costNote([quickCost]);
  const both = costNote([quickCost, costOfCall({ adapter: front.adapter, model: deep }, 'deep')]);
  return {
    id: 'thinking',
    title: 'How should it think?',
    help: 'The quick model does the talking. A deep thinker reads along, uses what you told Cardea, and hands it better questions and answers. Callers hear one voice and never wait for it. You can change this later.',
    fields: [
      {
        ...THINKING_FIELD,
        options: [
          {
            value: 'layered',
            label: 'Quick with a deep thinker (recommended)',
            about: `${front.model} talks, ${deep} thinks behind it.`,
            ...(both === undefined ? {} : { note: both }),
          },
          {
            value: 'quick',
            label: 'Quick only',
            about: `${front.model} does everything.`,
            ...(quick === undefined ? {} : { note: quick }),
          },
        ],
      },
    ],
  };
}
