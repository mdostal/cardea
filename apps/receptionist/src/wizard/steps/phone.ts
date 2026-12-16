// The wizard's number and public-address steps for the phone path (s1-wizard-e2e, D45). They hold
// the answers the static plan can hold; the live work (checking the account, searching, buying,
// binding) is staged around apply in wizard/actions.ts.
//
// Number. The carrier's own step says whether to buy, use an owned number or skip. This step names
// the number: at the terminal it may be left empty and is then chosen from a list after the review;
// a script must name it, or opt in to buying the first match of its search with `phone.buy`.
// Nothing is ever bought without one of those two.
//
// Public address. The carrier must reach this machine over https. `cloudflared` is a quick tunnel
// Cardea starts with the service (its address changes on every start, and the number is re-bound);
// `own_url` is an https address of the operator's that already forwards here.
import type { Answers } from '@cardea/conversation';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { validateOwnUrl } from '../../tunnel/own-url.js';
import { TUNNEL_PROVIDER_IDS, type TunnelProviderId } from '../../tunnel/port.js';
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

/** A number in international form, or `undefined` when `value` is not one. */
export function normalisedNumber(value: string): string | undefined {
  const parsed = parsePhoneNumberFromString(value.trim());
  return parsed?.isValid() ? (parsed.number as string) : undefined;
}

export const PHONE_NUMBER_STEP: CoreWizardStep = {
  id: PHONE_NUMBER_STEP_ID,
  title: 'Which number',
  help: [
    'The number this receptionist answers, in international form like +15555550100.',
    'To use a number the account already owns, type it. To buy one, leave this empty: after the',
    'review Cardea shows the numbers it found with the monthly price the carrier reports, and buys',
    'the one you pick only after you type it back.',
    'In a script, name the number, or set phone.buy to first_match to buy the first number found.',
  ].join('\n'),
  fields: [
    { name: PHONE_NUMBER_KEY, label: 'Number (empty: choose from a list)', kind: 'text', required: false },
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
    return number !== '' && normalisedNumber(number) === undefined
      ? `${PHONE_NUMBER_KEY} is not a phone number in international form, like +15555550100.`
      : undefined;
  },
};

/**
 * The numbers in `value` (separated by commas, semicolons or spaces between numbers), in international
 * form and without repeats, or the first entry that is not a number.
 */
export function existingNumbersFrom(
  value: Answers[string],
): { ok: true; numbers: string[] } | { ok: false; bad: string } {
  const numbers: string[] = [];
  for (const entry of text(value).split(/[,;\n]+/)) {
    const trimmed = entry.trim();
    if (trimmed === '') continue;
    const e164 = normalisedNumber(trimmed);
    if (e164 === undefined) return { ok: false, bad: trimmed };
    if (!numbers.includes(e164)) numbers.push(e164);
  }
  return { ok: true, numbers };
}

// Your existing numbers (s11-one-phone). Old lines the operator keeps giving out: after setup each is
// listed with its forwarding steps, and `cardea numbers existing verify` proves it rings through. The
// numbers are the operator's own and stay in the receptionist's file on this machine.
export const EXISTING_NUMBERS_STEP: CoreWizardStep = {
  id: EXISTING_NUMBERS_STEP_ID,
  title: 'Your existing numbers',
  help: [
    'Numbers people already call you on (an old mobile, office or VoIP line), in international form,',
    'separated by commas. Leave empty if there are none; add them later with cardea numbers existing add.',
    'After setup, each one is listed with the steps to forward it to the receptionist’s number. To prove',
    'it rings through, run cardea numbers existing verify with --from <your phone> and call the old number',
    'from that phone. A line can be retired only after its test passes. To move a number to the',
    'receptionist’s carrier instead, add it with --how port.',
  ].join('\n'),
  fields: [{ name: EXISTING_NUMBERS_KEY, label: 'Existing numbers (empty: none)', kind: 'text', required: false }],
  check(answers) {
    const parsed = existingNumbersFrom(answers[EXISTING_NUMBERS_KEY]);
    if (!parsed.ok)
      return `${EXISTING_NUMBERS_KEY}: one entry is not a phone number in international form, like +15555550100.`;
    const own = normalisedNumber(text(answers[PHONE_NUMBER_KEY]));
    return own !== undefined && parsed.numbers.includes(own)
      ? `${EXISTING_NUMBERS_KEY} lists the receptionist's own number; list only the old lines that forward to it.`
      : undefined;
  },
};

export const PUBLIC_ADDRESS_STEP: CoreWizardStep = {
  id: PUBLIC_ADDRESS_STEP_ID,
  title: 'Public address',
  // In plain words first; the technical names follow in brackets (PANT-2702, f06: fourteen of thirty
  // simulated personas stopped at "https", "wss" and "reverse proxy").
  help: [
    'Your phone carrier has to reach Cardea over the internet, and this machine has no public internet',
    'address of its own. Choose how the carrier reaches it:',
    '  cloudflared  The easy choice. Cardea opens a free temporary link each time it starts (a Cloudflare',
    '               quick tunnel): no account, nothing to set up. The link changes at every start and',
    '               Cardea points your number at the new one. There is no uptime promise, so it suits',
    '               trying Cardea out.',
    '  own_url      A web address of yours that already leads to this machine (for example through a',
    '               reverse proxy your IT runs). It stays the same across restarts.',
    'Not sure? Keep cloudflared.',
  ].join('\n'),
  fields: [
    {
      name: PUBLIC_PROVIDER_KEY,
      label: 'How the carrier reaches this machine',
      kind: 'choice',
      required: true,
      choices: TUNNEL_PROVIDER_IDS,
      default: 'cloudflared',
    },
    { name: PUBLIC_URL_KEY, label: 'Your https address (own_url only)', kind: 'text', required: false },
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
  const typed = text(answers[PHONE_NUMBER_KEY]);
  const e164 = typed === '' ? undefined : normalisedNumber(typed);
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
  const existing = existingNumbersFrom(answers[EXISTING_NUMBERS_KEY]);
  if (!existing.ok) {
    return { ok: false, reason: `${EXISTING_NUMBERS_KEY}: one entry is not a phone number in international form.` };
  }
  const provider = TUNNEL_PROVIDER_IDS.find((id) => id === answers[PUBLIC_PROVIDER_KEY]) ?? 'cloudflared';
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
