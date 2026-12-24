import type { AdapterDescriptor } from '@cardea/conversation';
import { numberStep, TwilioNumbersSettingsSchema } from '../twilio/descriptor.js';
import { plivoNumbers } from './adapter.js';

const fields = [
  { name: 'AUTH_ID', label: 'Plivo Auth ID' },
  { name: 'AUTH_TOKEN', label: 'Plivo Auth Token' },
];
/** What to do at Plivo, in order (PANT-3360). A number needs credit on the account; the account page says what is left. */
export const PLIVO_WALKTHROUGH = [
  '1. Make a Plivo account, or sign in: https://cx.plivo.com/signup (Plivo refuses to sign up through a VPN or proxy; turn it off for this step)',
  '2. Free credit is enough to try it. Add a payment card under Billing before the credit runs out, so calls do not stop: https://console.plivo.com/',
  '3. The Auth ID and the Auth Token are at the top of the console’s home page. Copy each one into its box: https://console.plivo.com/dashboard/',
  '4. Do not buy a number at Plivo. Cardea lists numbers with their monthly price after the review, buys the one you pick and points it here.',
].join('\n');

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
      help: PLIVO_WALKTHROUGH,
      fields: fields.map((f) => ({ ...f, kind: 'secret', required: true })),
    },
    numberStep('plivo'),
  ],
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
