// The `calendar.calcom` adapter descriptor (d4-calendar-calcom, D16-D19, D45, D49): reads Cal.com
// bookings with a personal API key, and optionally a self-hosted base address.
import type { AdapterDescriptor, Answers, WizardStep } from '@cardea/conversation';
import { calcomGuide } from '../../provider-guides.js';
import { type CalcomLimits, createCalcomReader } from './reader.js';
import {
  CALCOM_API_KEY_SECRET,
  CALCOM_BASE_URL_FIELD,
  CALCOM_DEFAULT_BASE_URL,
  CALCOM_PRIVATE_FIELD,
  CALENDAR_CALCOM_ID,
  CalcomSettingsSchema,
  calcomAddressProblem,
} from './settings.js';

const SECRETS = [
  { name: CALCOM_API_KEY_SECRET, purpose: 'Cal.com API key for reading bookings.', required: true },
] as const;

const ACCOUNT_STEP: WizardStep = {
  id: 'account',
  title: 'Cal.com',
  help: [
    'Cardea reads your Cal.com bookings with an API key. It only reads bookings and never creates or changes them.',
    '',
    '1. Open https://app.cal.com/settings/developer/api-keys (or Settings -> Developer -> API keys on a self-hosted Cal.com).',
    '2. Create a new API key and paste it here. What you type is not shown.',
    '3. Leave the base address blank for Cal.com Cloud, or enter the https:// address of your own Cal.com.',
    '   An address on this machine or a private network is used only when you confirm it.',
  ].join('\n'),
  fields: [
    { name: CALCOM_API_KEY_SECRET, label: 'Cal.com API key', kind: 'secret', required: true },
    {
      name: CALCOM_BASE_URL_FIELD,
      label: `Base address (leave blank for ${CALCOM_DEFAULT_BASE_URL})`,
      kind: 'text',
      required: false,
    },
    {
      name: CALCOM_PRIVATE_FIELD,
      label: 'The address is on this machine or a private network',
      kind: 'boolean',
      required: false,
    },
  ],
  check(answers: Answers) {
    const raw = String(answers[CALCOM_BASE_URL_FIELD] ?? '').trim();
    if (raw === '') return undefined;
    return calcomAddressProblem({ baseUrl: raw, allowPrivate: true }) === undefined
      ? undefined
      : `${CALCOM_BASE_URL_FIELD} must be an address that starts with https:// and holds no name or password.`;
  },
};

export type CalcomCalendarOptions = CalcomLimits;

/** Builds the `calendar.calcom` adapter descriptor; production passes nothing. */
export function calendarCalcomDescriptor(options: CalcomCalendarOptions = {}): AdapterDescriptor<'calendar'> {
  return {
    descriptorVersion: 1,
    id: CALENDAR_CALCOM_ID,
    capability: 'calendar',
    title: 'Cal.com',
    summary: 'Reads bookings from Cal.com (cloud or self-hosted) with an API key; read-only.',
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: CalcomSettingsSchema,
    secrets: SECRETS,
    guide: calcomGuide,
    wizardSteps: [ACCOUNT_STEP],
    // Offline only. The base address is checked beside CalDAV's (core/adapters.ts).
    async doctor(ctx) {
      const hasKey = await ctx.hasSecret(CALCOM_API_KEY_SECRET);
      if (!hasKey) {
        return [
          {
            level: 'fail',
            message: `${CALENDAR_CALCOM_ID}: ${CALCOM_API_KEY_SECRET} missing from the secret store.`,
            fix: `Run cardea settings wizard ${ctx.scopeId} calendar to enter the Cal.com API key.`,
          },
        ];
      }
      return [{ level: 'ok', message: `${CALENDAR_CALCOM_ID}: the API key is set.` }];
    },
    async create(ctx, rawSettings) {
      return createCalcomReader({
        ...options,
        settings: CalcomSettingsSchema.parse(rawSettings),
        apiKey: () => ctx.secrets.get(CALCOM_API_KEY_SECRET),
      });
    },
  };
}
