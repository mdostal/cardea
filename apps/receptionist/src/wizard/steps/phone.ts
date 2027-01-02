// The wizard's number and public-address steps for the phone path (s1-wizard-e2e, D45). They hold
// the answers the static plan can hold; the live work (checking the account, searching, buying,
// binding) is staged around apply in wizard/actions.ts.
//
// Number. The carrier's own step says whether to buy, use an owned number or skip. This step names
// the number: at the terminal it may be left empty and is then chosen from a list after the review;
// a script must name it, or opt in to buying the first match of its search with `phone.buy`.
// Nothing is ever bought without one of those two.
//
// Public address. The carrier must reach this machine over https.
// `tailscale` is a free address that stays the same (Tailscale Funnel, PANT-4118);
// `own_url` is an https address of the operator's that already forwards here.
import type { Answers } from '@cardea/conversation';
import type { CountryCode } from 'libphonenumber-js';
import { validateOwnUrl } from '../../tunnel/own-url.js';
import { REMOVED_PROVIDER, TUNNEL_PROVIDER_IDS, type TunnelProviderId } from '../../tunnel/port.js';
import { homeCountry, internationalNumber, numberFormatHint } from '../number-format.js';
import type { CoreWizardStep } from '../plan.js';

export const PHONE_NUMBER_STEP_ID = 'phone_number';
export const PUBLIC_ADDRESS_STEP_ID = 'public_address';
export const EXISTING_NUMBERS_STEP_ID = 'existing_numbers';

export const PHONE_NUMBER_KEY = 'phone.number';
export const PHONE_BUY_KEY = 'phone.buy';
export const PUBLIC_PROVIDER_KEY = 'public_address.provider';
export const PUBLIC_URL_KEY = 'public_address.url';
export const EXISTING_NUMBERS_KEY = 'phone.existing';

/** `named`: buy or use exactly the number named. `first_match`: a script buys the first number its search finds. */
export const PHONE_BUY_CHOICES = Object.freeze(['named', 'first_match'] as const);
export type PhoneBuy = (typeof PHONE_BUY_CHOICES)[number];

/** The field of a numbers adapter's own step that says what to do about a number. */
export const NUMBER_CHOICE_FIELD = 'number_choice';
export const NUMBER_CHOICES = Object.freeze(['search_and_buy', 'use_existing', 'skip'] as const);
export type NumberChoice = (typeof NUMBER_CHOICES)[number];

const text = (value: Answers[string]): string => (typeof value === 'string' ? value.trim() : '');

/**
 * A number in international form, or `undefined` when `value` is not one. With `country`, a number
 * written as at home (without "+" and the country code) is read in that country (PANT-2746).
 */
export function normalisedNumber(value: string, country?: CountryCode): string | undefined {
  return internationalNumber(value, country);
}

// Short (PANT-2746, f19: nine of thirty simulated personas read the buying paragraph twice to learn
// that empty means "pick from a list"), and saying that nothing is bought or charged here (f14).
export const PHONE_NUMBER_STEP: CoreWizardStep = {
  id: PHONE_NUMBER_STEP_ID,
  title: 'Which number?',
  help: [
    'Already have a number with this phone company? Type it here.',
    'Leave it empty to pick a new one from a list later. The list shows the monthly price of each.',
    'Nothing is bought until you pick one and type it back.',
  ].join('\n'),
  fields: [
    { name: PHONE_NUMBER_KEY, label: 'Phone number (optional)', kind: 'text', required: false },
    {
      name: PHONE_BUY_KEY,
      label: 'How a script buys',
      kind: 'choice',
      required: true,
      choices: PHONE_BUY_CHOICES,
      default: 'named',
      silent: true,
    },
  ],
  check(answers) {
    const number = text(answers[PHONE_NUMBER_KEY]);
    const home = homeCountry(answers);
    return number !== '' && normalisedNumber(number, home) === undefined
      ? `${PHONE_NUMBER_KEY} is not a phone number. ${numberFormatHint(home)}`
      : undefined;
  },
};

/**
 * The number step for the carrier's number choice. After "Buy a new number" it asks nothing: the number is
 * picked from a list after the review (PANT-3162, walkthrough #9). A script may still name one.
 */
export function phoneNumberStep(choice: Answers[string] | undefined): CoreWizardStep {
  if (choice !== 'search_and_buy') return PHONE_NUMBER_STEP;
  return {
    ...PHONE_NUMBER_STEP,
    fields: PHONE_NUMBER_STEP.fields.map((field) =>
      field.name === PHONE_NUMBER_KEY ? { ...field, silent: true, default: '' } : field,
    ),
  };
}

/**
 * The numbers in `value` (separated by commas, semicolons or spaces between numbers), in international
 * form and without repeats, or the first entry that is not a number.
 */
export function existingNumbersFrom(
  value: Answers[string],
  country?: CountryCode,
): { ok: true; numbers: string[] } | { ok: false; bad: string } {
  const numbers: string[] = [];
  for (const entry of text(value).split(/[,;\n]+/)) {
    const trimmed = entry.trim();
    if (trimmed === '') continue;
    const e164 = normalisedNumber(trimmed, country);
    if (e164 === undefined) return { ok: false, bad: trimmed };
    if (!numbers.includes(e164)) numbers.push(e164);
  }
  return { ok: true, numbers };
}

// Keep your current number? (s11-one-phone; titled "Your existing numbers" before PANT-3162). Old
// lines the operator keeps giving out: after setup each is listed with its forwarding steps, and
// `cardea numbers existing verify` proves it rings through. The numbers are the operator's own and stay
// in the receptionist's file on this machine.
//
// In plain words (PANT-2746, f24 and f43: eleven of thirty simulated personas stopped at the commands,
// "port" and "VoIP"; seven were refused for a number typed as at home). The commands are listed after
// setup, where they are run; the example is in the operator's own country.
export function existingNumbersStep(country?: CountryCode): CoreWizardStep {
  return {
    id: EXISTING_NUMBERS_STEP_ID,
    // Not "Your existing numbers": right after "Use a number the account already has" it read as the same
    // question (PANT-3162, walkthrough #9).
    title: 'Keep a number people already call?',
    help: [
      'You can send the calls of an old mobile or your office line on to the assistant.',
      `Type those numbers here, with commas between them. ${numberFormatHint(country)}`,
      'After setup, Cardea shows you how to do it and makes a test call. The numbers stay with your phone company.',
      'Leave it empty if you have none.',
    ].join('\n'),
    fields: [{ name: EXISTING_NUMBERS_KEY, label: 'Your current numbers (optional)', kind: 'text', required: false }],
    check(answers) {
      const home = homeCountry(answers);
      const parsed = existingNumbersFrom(answers[EXISTING_NUMBERS_KEY], home);
      if (!parsed.ok)
        return `${EXISTING_NUMBERS_KEY}: "${parsed.bad}" is not a phone number. ${numberFormatHint(home)}`;
      const own = normalisedNumber(text(answers[PHONE_NUMBER_KEY]), home);
      return own !== undefined && parsed.numbers.includes(own)
        ? `${EXISTING_NUMBERS_KEY} lists the receptionist's own number; list only the old lines that forward to it.`
        : undefined;
    },
  };
}

/** The step with an example that names no country, for an answers document. */
export const EXISTING_NUMBERS_STEP: CoreWizardStep = existingNumbersStep();

export const PUBLIC_ADDRESS_STEP: CoreWizardStep = {
  id: PUBLIC_ADDRESS_STEP_ID,
  title: 'How calls reach this computer',
  // In plain words (PANT-2702, f06: fourteen of thirty simulated personas stopped at "https", "wss" and
  // "reverse proxy"); each option reads by its label (PANT-2740), the ids only on request.
  help: [
    'Your phone company has to reach Cardea over the internet, so this computer needs a link.',
    'The fixed address is free and stays the same. It needs a free Tailscale account, once.',
    'Or give a web address of your own that already leads to this computer.',
    'Not sure? Keep the fixed free address.',
    'If calls must never be missed, move later to your own web address.',
  ].join('\n'),
  fields: [
    {
      name: PUBLIC_PROVIDER_KEY,
      label: 'How the phone company reaches this machine',
      kind: 'choice',
      required: true,
      choices: TUNNEL_PROVIDER_IDS,
      default: 'tailscale',
    },
    { name: PUBLIC_URL_KEY, label: 'Your web address (only with your own address)', kind: 'text', required: false },
  ],
  check(answers) {
    if (answers[PUBLIC_PROVIDER_KEY] !== 'own_url') return undefined;
    try {
      validateOwnUrl(text(answers[PUBLIC_URL_KEY]));
      return undefined;
    } catch (error) {
      return `${PUBLIC_URL_KEY}: ${(error as Error).message}`;
    }
  },
};

/** What setup does about the phone path after the receptionist exists. Plain data: it is stored to be retried. */
export interface PhoneIntent {
  number: {
    choice: NumberChoice;
    /** The number to use or buy, in international form. */
    e164?: string;
    buy: PhoneBuy;
    country?: string;
    areaCode?: string;
  };
  publicAddress: { provider: TunnelProviderId; url?: string };
  /** Old lines to forward to the receptionist's number (s11-one-phone); absent when none. */
  existing?: string[];
}

/**
 * The phone intent the answers hold for a numbers adapter's own answers (`numberAnswers`, under the
 * names the adapter gave them), or the reason they cannot be carried out.
 */
export function phoneIntentFrom(
  answers: Answers,
  numberAnswers: Answers,
): { ok: true; intent: PhoneIntent } | { ok: false; reason: string } {
  const choice = NUMBER_CHOICES.find((candidate) => candidate === numberAnswers[NUMBER_CHOICE_FIELD]) ?? 'skip';
  const home = homeCountry(answers);
  const typed = text(answers[PHONE_NUMBER_KEY]);
  const e164 = typed === '' ? undefined : normalisedNumber(typed, home);
  const buy: PhoneBuy = answers[PHONE_BUY_KEY] === 'first_match' ? 'first_match' : 'named';
  if (choice === 'use_existing' && e164 === undefined) {
    return { ok: false, reason: `${PHONE_NUMBER_KEY} must name the number to use, in international form.` };
  }
  if (choice === 'search_and_buy' && e164 === undefined && buy !== 'first_match') {
    return {
      ok: false,
      reason: `${PHONE_NUMBER_KEY} must name the number to buy, or ${PHONE_BUY_KEY} must be first_match; nothing is bought without one of them.`,
    };
  }
  const existing = existingNumbersFrom(answers[EXISTING_NUMBERS_KEY], home);
  if (!existing.ok) {
    return { ok: false, reason: `${EXISTING_NUMBERS_KEY}: one entry is not a phone number in international form.` };
  }
  // An answers file written for a version before 0.1.3 may still ask for the changing link (D264).
  if (answers[PUBLIC_PROVIDER_KEY] === REMOVED_PROVIDER) {
    return {
      ok: false,
      reason: `${PUBLIC_PROVIDER_KEY}: the free changing link is not part of Cardea any more. Choose ${TUNNEL_PROVIDER_IDS.join(' or ')}.`,
    };
  }
  const provider = TUNNEL_PROVIDER_IDS.find((id) => id === answers[PUBLIC_PROVIDER_KEY]) ?? 'tailscale';
  let url: string | undefined;
  if (provider === 'own_url') {
    try {
      url = validateOwnUrl(text(answers[PUBLIC_URL_KEY]));
    } catch (error) {
      return { ok: false, reason: `${PUBLIC_URL_KEY}: ${(error as Error).message}` };
    }
  }
  const country = text(numberAnswers.country).toUpperCase();
  const areaCode = text(numberAnswers.area_code);
  return {
    ok: true,
    intent: {
      number: {
        choice,
        buy,
        ...(e164 === undefined ? {} : { e164 }),
        ...(country === '' ? {} : { country }),
        ...(areaCode === '' ? {} : { areaCode }),
      },
      publicAddress: { provider, ...(url === undefined ? {} : { url }) },
      ...(existing.numbers.length === 0 ? {} : { existing: existing.numbers }),
    },
  };
}
