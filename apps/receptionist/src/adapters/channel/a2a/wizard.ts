// The wizard step of `channel.a2a` (D45). It asks for the two lines of the public card; there is no
// account and no key to get: a peer's token is made here, with `cardea a2a peers token`.
import type { WizardStep } from '@cardea/conversation';
import { A2aSettingsSchema } from './settings.js';

export const A2A_WIZARD_STEP: WizardStep = {
  id: 'a2a',
  title: 'Other agents (A2A)',
  help: [
    'Lets another AI agent leave a message with this receptionist over the A2A protocol.',
    'Anyone who has the address can read the name and the line below, so write them for the public.',
    'Then add each agent with "cardea a2a peers add" and give it a token with "cardea a2a peers token".',
  ].join('\n'),
  fields: [
    {
      name: 'name',
      label: 'Name on the public card (your receptionist’s name, for example)',
      kind: 'text',
      required: false,
    },
    { name: 'description', label: 'One line that says what it does', kind: 'text', required: false },
  ],
  check(answers) {
    const given = Object.fromEntries(
      Object.entries(answers).filter(([, value]) => typeof value === 'string' && value.trim() !== ''),
    );
    return A2aSettingsSchema.safeParse(given).success
      ? undefined
      : 'The name is one line of at most 80 characters and the description one of at most 240.';
  },
};
