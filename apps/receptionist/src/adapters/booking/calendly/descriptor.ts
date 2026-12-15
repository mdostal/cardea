// The `booking.calendly` adapter descriptor (d4-booking-calendly, D16-D19, D45, D49).
import type { AdapterDescriptor, WizardStep } from '@cardea/conversation';
import { type CalendlyBookingLimits, createCalendlyBookingAdapter } from './adapter.js';
import {
  BOOKING_CALENDLY_FREE_DAILY_LIMIT,
  BOOKING_CALENDLY_ID,
  BOOKING_CALENDLY_PLAN_FIELD,
  BOOKING_CALENDLY_REQUIRED_SCOPES,
  BOOKING_CALENDLY_TOKEN_SECRET,
  BookingCalendlySettingsSchema,
} from './settings.js';

const SECRETS = [
  {
    name: BOOKING_CALENDLY_TOKEN_SECRET,
    purpose: 'Calendly personal access token for reading event types, slots, and creating bookings.',
    required: true,
  },
] as const;

const ACCOUNT_STEP: WizardStep = {
  id: 'account',
  title: 'Calendly booking',
  help: [
    'Cardea uses a Calendly personal access token to list free slots, book appointments, and mint single-use links.',
    '',
    '1. Open https://calendly.com/integrations/api_webhooks and choose "Get a token now" under Personal Access Tokens.',
    `2. Tick these scopes: ${BOOKING_CALENDLY_REQUIRED_SCOPES.join(', ')}.`,
    '3. Copy the token here; what you type is not shown.',
    '',
    `Note: the Calendly free plan allows ${BOOKING_CALENDLY_FREE_DAILY_LIMIT} bookings a day; a sixth becomes a held request for you to approve.`,
    'Event types with a payment or a required custom question cannot be booked on a call and are refused in setup.',
  ].join('\n'),
  fields: [
    {
      name: BOOKING_CALENDLY_TOKEN_SECRET,
      label: 'Personal access token',
      kind: 'secret',
      required: true,
    },
    {
      name: BOOKING_CALENDLY_PLAN_FIELD,
      label: `Calendly plan (free: ${BOOKING_CALENDLY_FREE_DAILY_LIMIT} bookings/day; paid: higher limit)`,
      kind: 'choice',
      choices: [
        { value: 'free', label: `Free (${BOOKING_CALENDLY_FREE_DAILY_LIMIT} bookings a day)` },
        { value: 'paid', label: 'Paid' },
      ],
      required: false,
    },
  ],
};

export function bookingCalendlyDescriptor(options: CalendlyBookingLimits = {}): AdapterDescriptor<'booking'> {
  return {
    descriptorVersion: 1,
    id: BOOKING_CALENDLY_ID,
    capability: 'booking',
    title: 'Calendly',
    summary: 'Lists free slots and books appointments on Calendly.',
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: BookingCalendlySettingsSchema,
    secrets: SECRETS,
    wizardSteps: [ACCOUNT_STEP],
    async doctor(ctx) {
      const hasToken = await ctx.hasSecret(BOOKING_CALENDLY_TOKEN_SECRET);
      if (!hasToken) {
        return [
          {
            level: 'fail',
            message: `${BOOKING_CALENDLY_ID}: ${BOOKING_CALENDLY_TOKEN_SECRET} missing from the secret store.`,
            fix: `Run cardea settings wizard ${ctx.scopeId} booking to enter a Calendly personal access token (${BOOKING_CALENDLY_REQUIRED_SCOPES.join(', ')}).`,
          },
        ];
      }
      return [
        {
          level: 'ok',
          message: `${BOOKING_CALENDLY_ID}: personal access token is set (free plan allows ${BOOKING_CALENDLY_FREE_DAILY_LIMIT} bookings a day; a sixth becomes a request).`,
        },
      ];
    },
    async create(ctx, rawSettings) {
      return createCalendlyBookingAdapter({
        ...options,
        settings: BookingCalendlySettingsSchema.parse(rawSettings),
        token: () => ctx.secrets.get(BOOKING_CALENDLY_TOKEN_SECRET),
      });
    },
  };
}
