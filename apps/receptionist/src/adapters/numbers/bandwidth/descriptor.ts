import type { AdapterDescriptor } from '@cardea/conversation';
import { BANDWIDTH_PRICES } from '../../channel/phone-bandwidth/protocol.js';
import { bandwidthGuide } from '../../provider-guides.js';
import { NUMBER_STEP, TwilioNumbersSettingsSchema } from '../twilio/descriptor.js';
import { bandwidthNumbers } from './adapter.js';

const fields = [
  { name: 'ACCOUNT_ID', label: 'Bandwidth account ID' },
  { name: 'CLIENT_ID', label: 'Bandwidth API client ID' },
  { name: 'CLIENT_SECRET', label: 'Bandwidth API client secret' },
  { name: 'SUB_ACCOUNT_ID', label: 'Bandwidth sub-account (site) ID' },
  { name: 'LOCATION_ID', label: 'Bandwidth location (SIP peer) ID' },
];
export const numbersBandwidth: AdapterDescriptor<'numbers'> = {
  descriptorVersion: 1,
  id: 'numbers.bandwidth',
  capability: 'numbers',
  title: 'Bandwidth numbers',
  summary: 'Search, order and bind a Bandwidth voice number; Bandwidth quotes number prices on request.',
  firstParty: false,
  settingsVersion: 1,
  settingsSchema: TwilioNumbersSettingsSchema,
  secrets: fields.map(({ name, label }) => ({ name, purpose: label, required: true, receptionistOnly: true })),
  guide: bandwidthGuide,
  wizardSteps: [
    {
      id: 'account',
      title: 'Bandwidth account',
      help: 'Open the Bandwidth App at https://app.bandwidth.com/ and create API credentials with the Numbers and Voice roles. Copy the account ID, and the sub-account and location numbers are ordered into. Cardea points the location at a voice application named Cardea.',
      fields: fields.map((f) => ({ ...f, kind: 'secret', required: true })),
    },
    { ...NUMBER_STEP, help: `${NUMBER_STEP.help}\n${BANDWIDTH_PRICES}` },
  ],
  async doctor(ctx) {
    for (const { name } of fields)
      if (!(await ctx.hasSecret(name)))
        return [
          { level: 'fail', message: `Missing Bandwidth ${name}`, fix: 'Run the Bandwidth account step in setup.' },
        ];
    return [{ level: 'ok', message: 'Bandwidth credentials are set (offline check).' }];
  },
  async create(scope, settings) {
    TwilioNumbersSettingsSchema.parse(settings ?? {});
    const get = async (name: string) => (await scope.secrets.get(name))?.reveal() ?? '';
    return bandwidthNumbers({
      accountId: await get('ACCOUNT_ID'),
      clientId: await get('CLIENT_ID'),
      clientSecret: await get('CLIENT_SECRET'),
      subAccountId: await get('SUB_ACCOUNT_ID'),
      locationId: await get('LOCATION_ID'),
    });
  },
};
