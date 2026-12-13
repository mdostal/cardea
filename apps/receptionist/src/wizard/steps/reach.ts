// The wizard's "how people reach it" step (s1-wizard-e2e, D32, D45). The terminal always works
// (`cardea talk <slug>`). Answering a phone number is one yes: it selects the phone channel, the
// carrier's speech and the carrier's numbers together, so the operator is not asked to pick three
// adapters by id. The adapter choices stay ordinary answers: a script may still set each one.
import type { Answers } from '@cardea/conversation';
import type { CoreWizardStep } from '../plan.js';

export const REACH_STEP_ID = 'reach';
export const REACH_PHONE_KEY = 'reach.phone';

/** The capabilities the phone path uses, with the adapter each one takes when the answer is yes. */
export const PHONE_PATH_ADAPTERS: Readonly<Record<string, string>> = Object.freeze({
  channel: 'channel.phone-twilio',
  numbers: 'numbers.twilio',
  voice_runtime: 'voice_runtime.carrier_speech',
});

/** The capabilities whose choice follows this step in the plan. */
export const REACH_CAPABILITIES: readonly string[] = Object.freeze(Object.keys(PHONE_PATH_ADAPTERS));

/** True when the answers say the receptionist answers a phone number. */
export function reachesByPhone(answers: Answers): boolean {
  return answers[REACH_PHONE_KEY] === true;
}

export const REACH_STEP: CoreWizardStep = {
  id: REACH_STEP_ID,
  title: 'How people reach it',
  help: [
    'In the terminal, always: `cardea talk <slug>` is a typed conversation with this receptionist.',
    'By voice in a browser on this machine: `cardea talk <slug> --voice`, set up on its own.',
    'By phone: Cardea connects your carrier account, finds or buys a number and answers it. The next',
    'steps ask for the account, the number and the public address the carrier reaches this machine at.',
  ].join('\n'),
  fields: [
    {
      name: REACH_PHONE_KEY,
      label: 'Answer a phone number?',
      kind: 'boolean',
      required: true,
      default: false,
      labels: { yes: 'yes, set up a phone number', no: 'no, terminal only for now' },
    },
  ],
};
