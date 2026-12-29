import type { AdapterDescriptor, AdapterGuide } from '@cardea/conversation';
import { basic, probeKey } from '../../guide-probe.js';
import { carrierPriceLine } from '../../prices.js';
import { signUpStep } from '../../sign-up-links.js';
import { numberStep, TwilioNumbersSettingsSchema } from '../twilio/descriptor.js';
import { plivoNumbers } from './adapter.js';

const fields = [
  { name: 'AUTH_ID', label: 'Plivo Auth ID' },
  { name: 'AUTH_TOKEN', label: 'Plivo Auth Token' },
];
/** What to do at Plivo, in order, and the live check of the two values (PANT-3360). */
export const plivoGuide: AdapterGuide = {
  provider: 'Plivo',
  cost: `${carrierPriceLine('plivo')} Signing up is free and comes with trial credit. A number and its calls are paid from credit; Cardea shows the monthly price of each number before it buys one.`,
  steps: [
    signUpStep(
      'plivo',
      'Make a Plivo account, or sign in (Plivo refuses to sign up through a VPN or proxy; turn it off for this step)',
    ),
    {
      text: 'Free credit is enough to try it. Add a payment card under Billing before the credit runs out, so calls do not stop',
      url: 'https://console.plivo.com/',
    },
    {
      text: 'The Auth ID and the Auth Token are at the top of the console’s home page. Copy each one into its box',
      url: 'https://console.plivo.com/dashboard/',
    },
    {
      text: 'If you will record calls, switch on “Enable basic auth for recording URLs” in Plivo’s voice settings. Until Cardea has fetched a recording and deleted it there, its link then opens only with your keys, which Cardea sends',
      url: 'https://console.plivo.com/voice/',
    },
    {
      text: 'Do not buy a number at Plivo. Cardea lists numbers with their monthly price after the review, buys the one you pick and points it here.',
    },
  ],
  values: [
    {
      field: 'AUTH_ID',
      where: 'Auth ID on the console home page.',
      looksLike: 'About 20 capital letters and digits, starting MA or SA.',
    },
    {
      field: 'AUTH_TOKEN',
      where: 'Auth Token beside it (press the eye to show it).',
      looksLike: 'About 40 letters and digits.',
    },
  ],
  checkFields: ['AUTH_ID', 'AUTH_TOKEN'],
  check: (values, fetch) =>
    probeKey(
      {
        provider: 'Plivo',
        url: `https://api.plivo.com/v1/Account/${encodeURIComponent(values.AUTH_ID ?? '')}/`,
        headers: { authorization: basic(values.AUTH_ID ?? '', values.AUTH_TOKEN ?? '') },
        redo: 3,
      },
      fetch,
    ),
};

export const numbersPlivo: AdapterDescriptor<'numbers'> = {
  descriptorVersion: 1,
  id: 'numbers.plivo',
  capability: 'numbers',
  title: 'Plivo numbers',
  summary: 'Search, rent and bind a Plivo voice number.',
  firstParty: false,
  settingsVersion: 1,
  settingsSchema: TwilioNumbersSettingsSchema,
  secrets: fields.map(({ name, label }) => ({ name, purpose: label, required: true, receptionistOnly: true })),
  wizardSteps: [
    {
      id: 'account',
      title: 'Plivo account',
      help: 'The Auth ID and Auth Token of your Plivo account.',
      fields: fields.map((f) => ({ ...f, kind: 'secret', required: true })),
    },
    numberStep('plivo'),
  ],
  guide: plivoGuide,
  async doctor(ctx) {
    for (const { name } of fields)
      if (!(await ctx.hasSecret(name)))
        return [{ level: 'fail', message: `Missing Plivo ${name}`, fix: 'Run the Plivo account step in setup.' }];
    return [{ level: 'ok', message: 'Plivo credentials are set (offline check).' }];
  },
  async create(scope, settings) {
    TwilioNumbersSettingsSchema.parse(settings ?? {});
    return plivoNumbers(
      (await scope.secrets.get('AUTH_ID'))?.reveal() ?? '',
      (await scope.secrets.get('AUTH_TOKEN'))?.reveal() ?? '',
    );
  },
};
