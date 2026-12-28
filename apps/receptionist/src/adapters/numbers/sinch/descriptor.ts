import type { AdapterDescriptor } from '@cardea/conversation';
import { sinchGuide } from '../../provider-guides.js';
import { NUMBER_STEP, TwilioNumbersSettingsSchema } from '../twilio/descriptor.js';
import { sinchNumbers } from './adapter.js';

/** Said in the wizard: Sinch does not publish US prices. */
export const SINCH_PRICES =
  'Sinch does not publish its US prices: they are on request from Sinch sales, and Cardea shows a price only when Sinch returns one.';
const fields = [
  { name: 'PROJECT_ID', label: 'Sinch project ID' },
  { name: 'KEY_ID', label: 'Sinch access key ID' },
  { name: 'KEY_SECRET', label: 'Sinch access key secret' },
  { name: 'SERVICE_ID', label: 'Sinch Voice service ID' },
];
export const numbersSinch: AdapterDescriptor<'numbers'> = {
  descriptorVersion: 1,
  id: 'numbers.sinch',
  capability: 'numbers',
  title: 'Sinch numbers',
  summary: 'Search, rent and bind a Sinch voice number.',
  firstParty: false,
  settingsVersion: 1,
  settingsSchema: TwilioNumbersSettingsSchema,
  secrets: fields.map(({ name, label }) => ({ name, purpose: label, required: true, receptionistOnly: true })),
  guide: sinchGuide,
  wizardSteps: [
    {
      id: 'account',
      title: 'Sinch account',
      help: [
        'Open your project at https://dashboard.sinch.com/. Create an access key under Settings > Access keys, and copy the ID of a Voice service (Voice > Services). Cardea points that service at this receptionist.',
        SINCH_PRICES,
      ].join('\n'),
      fields: fields.map((f) => ({ ...f, kind: 'secret', required: true })),
    },
    NUMBER_STEP,
  ],
  async doctor(ctx) {
    for (const { name } of fields)
      if (!(await ctx.hasSecret(name)))
        return [{ level: 'fail', message: `Missing Sinch ${name}`, fix: 'Run the Sinch account step in setup.' }];
    return [{ level: 'ok', message: 'Sinch credentials are set (offline check).' }];
  },
  async create(scope, settings) {
    TwilioNumbersSettingsSchema.parse(settings ?? {});
    const get = async (name: string) => (await scope.secrets.get(name))?.reveal() ?? '';
    return sinchNumbers({
      projectId: await get('PROJECT_ID'),
      keyId: await get('KEY_ID'),
      keySecret: await get('KEY_SECRET'),
      serviceId: await get('SERVICE_ID'),
    });
  },
};
