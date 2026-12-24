// The `calendar.calendly` adapter descriptor (d4-calendar-calendly, D16-D19, D45, D49):
// reads the operator's Calendly scheduled events with a personal access token; read-only.
import type { AdapterDescriptor, WizardStep } from '@cardea/conversation';
import { calendlyGuide } from '../../provider-guides.js';
import { type CalendlyLimits, createCalendlyReader } from './reader.js';
import {
  CALENDAR_CALENDLY_ID,
  CALENDLY_REQUIRED_SCOPES,
  CALENDLY_TOKEN_SECRET,
  CalendlySettingsSchema,
} from './settings.js';

const SECRETS = [
  {
    name: CALENDLY_TOKEN_SECRET,
    purpose: 'Personal access token for reading your Calendly scheduled events.',
    required: true,
  },
] as const;

const TOKEN_STEP: WizardStep = {
  id: 'token',
  title: 'Calendly',
  help: [
    'Cardea reads your Calendly scheduled events with a personal access token. It is read-only.',
    '',
    '1. Open https://calendly.com/integrations/api_webhooks and choose "Get a token now" under Personal Access Tokens.',
    `2. Tick these two scopes: ${CALENDLY_REQUIRED_SCOPES.join(' and ')}.`,
    '3. Copy the token here; what you type is not shown.',
  ].join('\n'),
  fields: [
    {
      name: CALENDLY_TOKEN_SECRET,
      label: 'Personal access token',
      kind: 'secret',
      required: true,
    },
  ],
};

export interface CalendlyCalendarOptions extends CalendlyLimits {
  baseUrl?: string;
}

/** Builds the `calendar.calendly` adapter descriptor; production passes nothing. */
export function calendarCalendlyDescriptor(options: CalendlyCalendarOptions = {}): AdapterDescriptor<'calendar'> {
  return {
    descriptorVersion: 1,
    id: CALENDAR_CALENDLY_ID,
    capability: 'calendar',
    title: 'Calendly',
    summary: 'Reads your Calendly scheduled events live with a personal access token; read-only.',
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: CalendlySettingsSchema,
    secrets: SECRETS,
    guide: calendlyGuide('PERSONAL_ACCESS_TOKEN'),
    wizardSteps: [TOKEN_STEP],
    // Offline only.
    async doctor(ctx) {
      const hasToken = await ctx.hasSecret(CALENDLY_TOKEN_SECRET);
      if (!hasToken) {
        return [
          {
            level: 'fail',
            message: `${CALENDAR_CALENDLY_ID}: ${CALENDLY_TOKEN_SECRET} missing from the secret store.`,
            fix: `Run cardea settings wizard ${ctx.scopeId} calendar to enter a Calendly personal access token (${CALENDLY_REQUIRED_SCOPES.join(', ')}).`,
          },
        ];
      }
      return [{ level: 'ok', message: `${CALENDAR_CALENDLY_ID}: personal access token is set.` }];
    },
    async create(ctx, rawSettings) {
      CalendlySettingsSchema.parse(rawSettings);
      return createCalendlyReader({
        ...options,
        token: () => ctx.secrets.get(CALENDLY_TOKEN_SECRET),
      });
    },
  };
}
