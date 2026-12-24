import type { AdapterDescriptor } from '@cardea/conversation';
import { telnyxGuide } from '../../provider-guides.js';
import { NUMBER_STEP, TwilioNumbersSettingsSchema } from '../twilio/descriptor.js';
import { telnyxNumbers } from './adapter.js';

export const numbersTelnyx: AdapterDescriptor<'numbers'> = {
  descriptorVersion: 1,
  id: 'numbers.telnyx',
  capability: 'numbers',
  title: 'Telnyx numbers',
  summary: 'Search, rent and bind a Telnyx voice number.',
  firstParty: false,
  settingsVersion: 1,
  settingsSchema: TwilioNumbersSettingsSchema,
  secrets: [{ name: 'API_KEY', purpose: 'Telnyx API key', required: true, receptionistOnly: true }],
  guide: telnyxGuide,
  wizardSteps: [
    {
      id: 'account',
      title: 'Telnyx account',
      help: 'Open the Telnyx portal at https://portal.telnyx.com/ and create an API key under Keys & Credentials. Cardea stores it for this receptionist.',
      fields: [{ name: 'API_KEY', label: 'Telnyx API key', kind: 'secret', required: true }],
    },
    NUMBER_STEP,
  ],
  async doctor(ctx) {
    if (!(await ctx.hasSecret('API_KEY')))
      return [{ level: 'fail', message: 'Missing Telnyx API_KEY', fix: 'Run the Telnyx account step in setup.' }];
    return [{ level: 'ok', message: 'The Telnyx API key is set (offline check).' }];
  },
  async create(scope, settings) {
    TwilioNumbersSettingsSchema.parse(settings ?? {});
    return telnyxNumbers((await scope.secrets.get('API_KEY'))?.reveal() ?? '');
  },
};
