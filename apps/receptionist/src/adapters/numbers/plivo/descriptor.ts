import type { AdapterDescriptor } from '@cardea/conversation';
import { numberStep, TwilioNumbersSettingsSchema } from '../twilio/descriptor.js';
import { plivoNumbers } from './adapter.js';

const fields = [
  { name: 'AUTH_ID', label: 'Plivo Auth ID' },
  { name: 'AUTH_TOKEN', label: 'Plivo Auth Token' },
];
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
      help: 'Create or open your account at https://console.plivo.com/ and enter the Auth ID and Auth Token from the dashboard. Cardea stores both for this receptionist.',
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
