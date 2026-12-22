// The wizard's "how people reach it" step (s1-wizard-e2e, D32, D45). The terminal always works
// (`cardea talk <slug>`). Answering a phone number is one yes: it selects the phone channel, the
// carrier's speech and the carrier's numbers together, so the operator is not asked to pick three
// adapters by id. The adapter choices stay ordinary answers: a script may still set each one.
//
// Browser voice is a second yes, and may be chosen together with the phone. The phone keeps
// `voice_runtime.carrier_speech` as the active runtime; the local voice runtime's settings are held
// beside it, in the `response_rules.local_voice` block (the story's documented fallback), and its key
// under that adapter's own name in the secrets file.
import type { Answers } from '@cardea/conversation';
import type { CoreWizardStep } from '../plan.js';

export const REACH_STEP_ID = 'reach';
export const REACH_PHONE_KEY = 'reach.phone';
export const REACH_BROWSER_VOICE_KEY = 'reach.browser_voice';

/** The voice runtime the browser voice page runs on. */
export const LOCAL_VOICE_ADAPTER = 'voice_runtime.livekit';
/** The rule block that holds the browser voice settings while another runtime is active. */
export const LOCAL_VOICE_RULE = 'local_voice';
export const LOCAL_VOICE_RULE_VERSION = 1;

/** The capabilities the phone path uses, with the adapter each one takes when the answer is yes. */
export const PHONE_PATH_ADAPTERS: Readonly<Record<string, string>> = Object.freeze({
  channel: 'channel.phone-twilio',
  numbers: 'numbers.twilio',
  voice_runtime: 'voice_runtime.carrier_speech',
});

/** The capabilities whose choice follows this step in the plan. */
export const REACH_CAPABILITIES: readonly string[] = Object.freeze(Object.keys(PHONE_PATH_ADAPTERS));

/** True when the answers say the receptionist is also reached by voice in a browser on this machine. */
export function reachesByBrowserVoice(answers: Answers): boolean {
  return answers[REACH_BROWSER_VOICE_KEY] === true;
}

/**
 * True when the answers name Twilio's phone path without saying so: they predate `reach.carrier` (D71)
 * and name only Twilio's adapters or fields.
 */
export function legacyTwilio(answers: Answers): boolean {
  return (
    answers['adapters.channel'] === 'channel.phone-twilio' ||
    answers['adapters.numbers'] === 'numbers.twilio' ||
    Object.keys(answers).some((key) => key.startsWith('numbers.twilio.') || key.startsWith('channel.phone-twilio.'))
  );
}

/** True when the phone these answers set up is a Plivo line: chosen, or the default carrier (D71). */
export function onPlivo(answers: Answers): boolean {
  const carrier = answers['reach.carrier'];
  if (carrier !== undefined) return carrier === 'plivo';
  return answers['adapters.channel'] === 'channel.phone-plivo' || !legacyTwilio(answers);
}

/** True when the answers say the receptionist answers a phone number. */
export function reachesByPhone(answers: Answers): boolean {
  return answers[REACH_PHONE_KEY] === true;
}

// The phone comes first: fifteen of thirty simulated personas who chose to set up the phone left
// "Answer a phone number?" on its preselected no when it was the second question (PANT-2702, f05).
export const REACH_STEP: CoreWizardStep = {
  id: REACH_STEP_ID,
  title: 'How people reach it',
  help: [
    'By phone: Cardea connects your phone carrier account, finds or buys a number and answers it. The next',
    'steps ask for the account, the number and the public address the carrier reaches this machine at.',
    'By voice in a browser on this machine, to try it out: `cardea talk <slug> --voice`. The next steps ask',
    'for the speech provider, its key and the local voice server. Transcript only, no audio; a forward there is simulated.',
    'Typing to it in the terminal always works: `cardea talk <slug>`.',
  ].join('\n'),
  fields: [
    {
      name: REACH_PHONE_KEY,
      label: 'Answer a phone number?',
      kind: 'boolean',
      required: true,
      default: false,
      labels: { yes: 'yes, set up a phone number', no: 'not now' },
    },
    {
      name: REACH_BROWSER_VOICE_KEY,
      label: 'Also talk to it by voice in a browser on this machine?',
      kind: 'boolean',
      required: true,
      default: false,
      labels: { yes: 'yes, set up browser voice', no: 'no' },
    },
  ],
};

/**
 * The reach step for these answers. Once the operator chose "set up now" for the phone provider, the phone is
 * suggested, so Next sets up the phone they came for (PANT-3162, walkthrough #3; persona finding f05). Enter
 * at the section skips it, so Enter through setup still gives no phone (B6.6); a script still takes "not now".
 */
export function reachStep(answers: Answers): CoreWizardStep {
  if (answers['phone.skip'] !== false) return REACH_STEP;
  return {
    ...REACH_STEP,
    fields: REACH_STEP.fields.map((field) => (field.name === REACH_PHONE_KEY ? { ...field, suggested: true } : field)),
  };
}
