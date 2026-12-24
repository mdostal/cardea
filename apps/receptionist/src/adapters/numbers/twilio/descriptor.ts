// The `numbers.twilio` descriptor (s1-numbers-twilio, D16 to D19, D45): strict settings, the two
// receptionist-only secrets, the wizard's `account` and `number` steps and an offline doctor. The steps
// are static data: the live search, the choice of an offer and the typed purchase run in the wizard's
// pre-apply and apply stages (s1-wizard-e2e) through the adapter's own methods.

import type { AdapterDescriptor, DoctorFinding, WizardStep } from '@cardea/conversation';
import { z } from 'zod';
import type { NumbersAdapter } from '../../../contracts/numbers.js';
import { CARRIER_PRICES, PRICES_AS_OF, usd } from '../../prices.js';
import { twilioGuide } from '../../provider-guides.js';
import { createTwilioNumbers } from './adapter.js';
import { createTwilioClient, type TwilioHttpClient } from './client.js';

export const NUMBERS_TWILIO_ID = 'numbers.twilio';

export const TWILIO_SECRET_NAMES = Object.freeze({ accountSid: 'ACCOUNT_SID', authToken: 'AUTH_TOKEN' } as const);

/** Where an operator with no account signs up, and where an existing account shows its credentials. */
export const TWILIO_SIGN_UP_URL = 'https://www.twilio.com/try-twilio';
export const TWILIO_CREDENTIALS_URL = 'https://console.twilio.com/';

export const NUMBER_CHOICES = Object.freeze(['search_and_buy', 'use_existing', 'skip'] as const);

export const TwilioNumbersSettingsSchema = z.strictObject({
  /** Two-letter ISO country searched for numbers. */
  country: z
    .string()
    .regex(/^[A-Z]{2}$/, 'country must be a two-letter ISO code, like US')
    .optional(),
  /** The bound number's Twilio id (PN...), set once a number is bought or picked. */
  numberId: z.string().min(1).optional(),
  /** The bound number in E.164 form. */
  e164: z
    .string()
    .regex(/^\+[1-9]\d{1,14}$/, 'e164 must be a number in E.164 form')
    .optional(),
});
export type TwilioNumbersSettings = z.infer<typeof TwilioNumbersSettingsSchema>;

const ACCOUNT_STEP: WizardStep = {
  id: 'account',
  title: 'Twilio account',
  help: [
    'Cardea buys or uses a phone number on your own Twilio account.',
    `No account yet? Sign up at ${TWILIO_SIGN_UP_URL} (a trial account works to start).`,
    `Your Account SID and Auth Token are on the dashboard of ${TWILIO_CREDENTIALS_URL}.`,
    'Both are kept as secrets of this receptionist only and never printed.',
    'A trial account calls only verified numbers, plays a trial notice to callers and may own one number.',
  ].join('\n'),
  fields: [
    { name: TWILIO_SECRET_NAMES.accountSid, label: 'Account SID', kind: 'secret', required: true },
    { name: TWILIO_SECRET_NAMES.authToken, label: 'Auth Token', kind: 'secret', required: true },
  ],
};

export const NUMBER_STEP: WizardStep = {
  id: 'number',
  title: 'Phone number',
  help: [
    'To buy one, Cardea searches in the country (and area code) you give and buys the number only after you type it back.',
    'Prices are shown when the phone company reports them; otherwise it shows the price at purchase.',
  ].join('\n'),
  fields: [
    { name: 'number_choice', label: 'Number', kind: 'choice', required: true, choices: NUMBER_CHOICES },
    { name: 'country', label: 'Country (two letters, like US)', kind: 'text', required: false },
    { name: 'area_code', label: 'Area code', kind: 'text', required: false },
  ],
  check(answers) {
    const choice = answers.number_choice;
    if (typeof choice !== 'string' || !(NUMBER_CHOICES as readonly string[]).includes(choice)) {
      return `Choose one of: ${NUMBER_CHOICES.join(', ')}.`;
    }
    if (choice === 'search_and_buy') {
      const country = answers.country;
      if (typeof country !== 'string' || !/^[A-Za-z]{2}$/.test(country)) {
        return 'Give a two-letter country code to search in, like US.';
      }
      const area = answers.area_code;
      if (typeof area === 'string' && area !== '' && !/^\d{2,5}$/.test(area)) {
        return 'The area code must be 2 to 5 digits, or left empty.';
      }
    }
    return undefined;
  },
};

/**
 * The number step of one carrier, with that carrier's typical price before anything is bought (PANT-3164):
 * buying a number is the one spend in setup that cannot be taken back.
 */
export function numberStep(carrier: string): WizardStep {
  const price = CARRIER_PRICES[carrier];
  if (price === undefined) return NUMBER_STEP;
  return {
    ...NUMBER_STEP,
    help: [
      NUMBER_STEP.help,
      `Typical prices as of ${PRICES_AS_OF}: a US number on ${price.name} is about ${usd(price.numberMonthly)} a month and calls about ${usd(price.callMinute)} a minute, billed by ${price.name}, not Cardea.`,
    ].join('\n'),
  };
}

export interface NumbersTwilioOptions {
  /** Test seam: the SDK's HTTP client. Production leaves it unset. */
  httpClient?: TwilioHttpClient;
  log?: (line: string) => void;
}

/** The HTTP client each descriptor was built with, so the same account's other calls use the same wire. */
const httpClients = new WeakMap<object, TwilioHttpClient>();

/**
 * The test seam `descriptor` was built with, or `undefined` in production. The phone path's call
 * recording goes to the same carrier account, so it must go over the same client.
 */
export function twilioHttpClientOf(descriptor: object): TwilioHttpClient | undefined {
  return httpClients.get(descriptor);
}

/** Builds the descriptor; `opts` only exists so tests can inject the fake HTTP client. */
export function numbersTwilioDescriptor(opts: NumbersTwilioOptions = {}): AdapterDescriptor<'numbers'> {
  const descriptor: AdapterDescriptor<'numbers'> = {
    descriptorVersion: 1,
    id: NUMBERS_TWILIO_ID,
    capability: 'numbers',
    title: 'Twilio numbers',
    summary:
      'Connects a Twilio account, searches and buys a number or picks an owned one, and binds its voice webhook.',
    firstParty: false,
    settingsVersion: 1,
    settingsSchema: TwilioNumbersSettingsSchema,
    secrets: [
      {
        name: TWILIO_SECRET_NAMES.accountSid,
        purpose: 'Identifies the Twilio account (sent as the API user name).',
        required: true,
        receptionistOnly: true,
      },
      {
        name: TWILIO_SECRET_NAMES.authToken,
        purpose: 'Authenticates Twilio API calls (sent as the API password).',
        required: true,
        receptionistOnly: true,
      },
    ],
    guide: twilioGuide,
    wizardSteps: [ACCOUNT_STEP, numberStep('twilio')],
    async doctor(ctx) {
      const findings: DoctorFinding[] = [];
      const missing: string[] = [];
      for (const name of [TWILIO_SECRET_NAMES.accountSid, TWILIO_SECRET_NAMES.authToken]) {
        if (!(await ctx.hasSecret(name))) missing.push(name);
      }
      if (missing.length > 0) {
        findings.push({
          level: 'fail',
          message: `Twilio credentials are not set: ${missing.join(', ')}.`,
          fix: `Run the setup wizard's Twilio account step for ${ctx.scopeId}, or cardea secrets set ${ctx.scopeId} ${missing.join(' ')}.`,
        });
      } else {
        findings.push({ level: 'ok', message: 'Twilio credentials are set (not checked online by the doctor).' });
      }
      return findings;
    },
    async create(scope, settings): Promise<NumbersAdapter> {
      TwilioNumbersSettingsSchema.parse(settings ?? {});
      const accountSid = await scope.secrets.get(TWILIO_SECRET_NAMES.accountSid);
      const authToken = await scope.secrets.get(TWILIO_SECRET_NAMES.authToken);
      if (accountSid === undefined || authToken === undefined) {
        throw new Error(
          `numbers.twilio: the Twilio credentials are not set for ${scope.id}; run the setup wizard's Twilio account step.`,
        );
      }
      return createTwilioNumbers(
        createTwilioClient({
          accountSid,
          authToken,
          ...(opts.httpClient ? { httpClient: opts.httpClient } : {}),
          ...(opts.log ? { log: opts.log } : {}),
        }),
      );
    },
  };
  if (opts.httpClient !== undefined) httpClients.set(descriptor, opts.httpClient);
  return descriptor;
}
