import type { AdapterDescriptor } from '@cardea/conversation';
import { signalwireGuide } from '../../provider-guides.js';
import { numberStep, TwilioNumbersSettingsSchema } from '../twilio/descriptor.js';
import { signalWireNumbers } from './adapter.js';

const fields = [
  { name: 'SPACE', label: 'SignalWire Space name (the part before .signalwire.com)' },
  { name: 'PROJECT_ID', label: 'SignalWire Project ID' },
  { name: 'API_TOKEN', label: 'SignalWire API Token' },
];
export const numbersSignalWire: AdapterDescriptor<'numbers'> = {
  descriptorVersion: 1,
  id: 'numbers.signalwire',
  capability: 'numbers',
  title: 'SignalWire numbers',
  summary: 'Search, rent and bind a SignalWire voice number.',
  firstParty: false,
  settingsVersion: 1,
  settingsSchema: TwilioNumbersSettingsSchema,
  secrets: fields.map(({ name, label }) => ({ name, purpose: label, required: true, receptionistOnly: true })),
  guide: signalwireGuide,
  wizardSteps: [
    {
      id: 'account',
      title: 'SignalWire account',
      help: 'Open your SignalWire Space and find the project ID and token under API Credentials. Use a token with Management and Numbers access.',
      fields: fields.map((f) => ({ ...f, kind: 'secret', required: true })),
    },
    numberStep('signalwire'),
  ],
  async doctor(ctx) {
    for (const { name } of fields)
      if (!(await ctx.hasSecret(name)))
        return [
          { level: 'fail', message: `Missing SignalWire ${name}`, fix: 'Run the SignalWire account step in setup.' },
        ];
    return [{ level: 'ok', message: 'SignalWire credentials are set (offline check).' }];
  },
  async create(scope, settings) {
    TwilioNumbersSettingsSchema.parse(settings ?? {});
    return signalWireNumbers(
      (await scope.secrets.get('SPACE'))?.reveal() ?? '',
      (await scope.secrets.get('PROJECT_ID'))?.reveal() ?? '',
      (await scope.secrets.get('API_TOKEN'))?.reveal() ?? '',
    );
  },
};
