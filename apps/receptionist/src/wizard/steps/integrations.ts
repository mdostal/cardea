// The Integrations section as one checklist (PANT-3161, walkthrough finding #1): which integrations to
// connect, one box each, and only the ticked ones open their pickers. The less common ones sit under
// "More integrations", closed by default. An integration left unticked is not asked about, so setup
// leaves it without an adapter, as "none" did before.
import type { Answers } from '@cardea/conversation';
import { choiceWords } from '../choice-words.js';
import type { CoreWizardStep } from '../plan.js';

export const INTEGRATIONS_STEP_ID = 'integrations_connect';
export const MORE_INTEGRATIONS_STEP_ID = 'integrations_more';
export const MORE_INTEGRATIONS_KEY = 'integrations.more';

/** The integrations listed first; every other one is under "More integrations". */
export const MAIN_INTEGRATIONS: readonly string[] = Object.freeze(['calendar', 'booking', 'email']);

/** Whether an integration is listed first rather than under "More integrations". */
export const isMainIntegration = (capability: string): boolean => MAIN_INTEGRATIONS.includes(capability);

/** The checkbox of one integration. */
export const integrationKey = (capability: string): string => `integrations.${capability}`;

/** Whether the integration's picker has an answer, "none" included: answers written before the checklist. */
const pickerAnswered = (answers: Answers, capability: string): boolean =>
  answers[`adapters.${capability}`] !== undefined;

/**
 * Whether the checklist has this integration ticked; its picker opens only then. A box not answered
 * reads as the earlier answers say: a picker answered without the checklist stays a question, so
 * answers written before it, or a calendar setup turned to "none", are not refused as strays.
 */
export function ticked(answers: Answers, capability: string): boolean {
  const chosen = pickerAnswered(answers, capability);
  if (!isMainIntegration(capability) && answers[MORE_INTEGRATIONS_KEY] !== undefined) {
    if (answers[MORE_INTEGRATIONS_KEY] !== true) return false;
  }
  const own = answers[integrationKey(capability)];
  return own === undefined ? chosen : own === true;
}

/** Whether the "More integrations" screen is shown: ticked, or not answered and one of them chosen before. */
export function showsMore(answers: Answers, capabilities: readonly string[]): boolean {
  const more = capabilities.filter((capability) => !isMainIntegration(capability));
  if (more.length === 0) return false;
  const own = answers[MORE_INTEGRATIONS_KEY];
  return own === undefined ? more.some((capability) => pickerAnswered(answers, capability)) : own === true;
}

function box(capability: string, answers: Answers) {
  const words = choiceWords(capability);
  return {
    name: integrationKey(capability),
    label: words.name,
    ...(words.purpose === '' ? {} : { help: words.purpose }),
    kind: 'boolean' as const,
    required: true,
    default: pickerAnswered(answers, capability),
    labels: { yes: 'connect', no: 'not now' },
    display: 'checkbox' as const,
  };
}

/** The first screen: the main integrations this build has, then whether to see the others. */
export function integrationsStep(capabilities: readonly string[], answers: Answers): CoreWizardStep {
  const main = capabilities.filter((capability) => isMainIntegration(capability));
  const more = capabilities.filter((capability) => !isMainIntegration(capability));
  return {
    id: INTEGRATIONS_STEP_ID,
    title: 'What to connect',
    help: 'Tick what you want to connect; only those are asked about next. Leave a box empty to skip it; you can connect it later in settings.',
    fields: [
      ...main.map((capability) => box(capability, answers)),
      ...(more.length === 0
        ? []
        : [
            {
              name: MORE_INTEGRATIONS_KEY,
              label: 'More integrations',
              help: `Also show: ${more.map((capability) => choiceWords(capability).name.toLowerCase()).join(', ')}.`,
              kind: 'boolean' as const,
              required: true,
              default: more.some((capability) => pickerAnswered(answers, capability)),
              labels: { yes: 'show them', no: 'not now' },
              display: 'checkbox' as const,
            },
          ]),
    ],
  };
}

/** The second screen, once "More integrations" is ticked: the less common ones, each a box. */
export function moreIntegrationsStep(capabilities: readonly string[], answers: Answers): CoreWizardStep {
  return {
    id: MORE_INTEGRATIONS_STEP_ID,
    title: 'More integrations',
    help: 'Tick what you want to connect; only those are asked about next.',
    fields: capabilities
      .filter((capability) => !isMainIntegration(capability))
      .map((capability) => box(capability, answers)),
  };
}
