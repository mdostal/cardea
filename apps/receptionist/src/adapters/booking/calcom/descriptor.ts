// The `booking.calcom` adapter descriptor (d4-booking-contract, D16-D19, D45, D49).
import type { AdapterDescriptor, Answers, WizardStep } from '@cardea/conversation';
import { calcomGuide } from '../../provider-guides.js';
import { type CalcomBookingLimits, createCalcomBookingAdapter } from './adapter.js';
import {
  BOOKING_CALCOM_API_KEY_SECRET,
  BOOKING_CALCOM_BASE_URL_FIELD,
  BOOKING_CALCOM_DEFAULT_BASE_URL,
  BOOKING_CALCOM_ID,
  BOOKING_CALCOM_PRIVATE_FIELD,
  BookingCalcomSettingsSchema,
  bookingCalcomAddressProblem,
} from './settings.js';

const SECRETS = [
  {
    name: BOOKING_CALCOM_API_KEY_SECRET,
    purpose: 'Cal.com API key for reading slots and creating bookings.',
    required: true,
  },
] as const;

const ACCOUNT_STEP: WizardStep = {
  id: 'account',
  title: 'Cal.com booking',
  help: [
    'Cardea uses a Cal.com API key to list free slots, book appointments, and mint single-use links.',
    '',
    '1. Open https://app.cal.com/settings/developer/api-keys (or Settings -> Developer -> API keys on a self-hosted Cal.com).',
    '2. Create a new API key and paste it here. What you type is not shown.',
    '3. Leave the base address blank for Cal.com Cloud, or enter the https:// address of your own Cal.com.',
  ].join('\n'),
  fields: [
    { name: BOOKING_CALCOM_API_KEY_SECRET, label: 'Cal.com API key', kind: 'secret', required: true },
    {
      name: BOOKING_CALCOM_BASE_URL_FIELD,
      label: `Base address (leave blank for ${BOOKING_CALCOM_DEFAULT_BASE_URL})`,
      kind: 'text',
      required: false,
    },
    {
      name: BOOKING_CALCOM_PRIVATE_FIELD,
      label: 'The address is on this machine or a private network',
      kind: 'boolean',
      required: false,
    },
  ],
  check(answers: Answers) {
    const raw = String(answers[BOOKING_CALCOM_BASE_URL_FIELD] ?? '').trim();
    if (raw === '') return undefined;
    return bookingCalcomAddressProblem({ baseUrl: raw, allowPrivate: true }) === undefined
      ? undefined
      : `${BOOKING_CALCOM_BASE_URL_FIELD} must be an address that starts with https:// and holds no name or password.`;
  },
};

export function bookingCalcomDescriptor(options: CalcomBookingLimits = {}): AdapterDescriptor<'booking'> {
  return {
    descriptorVersion: 1,
    id: BOOKING_CALCOM_ID,
    capability: 'booking',
    title: 'Cal.com',
    summary: 'Lists free slots and books appointments on Cal.com (cloud or self-hosted).',
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: BookingCalcomSettingsSchema,
    secrets: SECRETS,
    guide: calcomGuide,
    wizardSteps: [ACCOUNT_STEP],
    async doctor(ctx) {
      const hasKey = await ctx.hasSecret(BOOKING_CALCOM_API_KEY_SECRET);
      if (!hasKey) {
        return [
          {
            level: 'fail',
            message: `${BOOKING_CALCOM_ID}: ${BOOKING_CALCOM_API_KEY_SECRET} missing from the secret store.`,
            fix: `Run cardea settings wizard ${ctx.scopeId} booking to enter the Cal.com API key.`,
          },
        ];
      }
      return [{ level: 'ok', message: `${BOOKING_CALCOM_ID}: the API key is set.` }];
    },
    async create(ctx, rawSettings) {
      return createCalcomBookingAdapter({
        ...options,
        settings: BookingCalcomSettingsSchema.parse(rawSettings),
        apiKey: () => ctx.secrets.get(BOOKING_CALCOM_API_KEY_SECRET),
      });
    },
  };
}
