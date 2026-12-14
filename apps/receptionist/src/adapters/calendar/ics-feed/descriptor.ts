// The `calendar.ics-feed` adapter descriptor (plan section 4.5, D16–D19, D24, D45).
//
// Read-only calendar adapter for a private iCalendar (.ics) feed address.
// The feed address is treated as a secret (`FEED_URL`): it is entered in the terminal wizard,
// stored in the receptionist's own secret namespace, never logged, and checked offline by doctor.
import type { AdapterDescriptor, DoctorFinding, WizardStep } from '@cardea/conversation';
import { z } from 'zod';
import { createIcsFeedReader } from './adapter.js';
import type { FetchLike } from './fetch.js';

export const CALENDAR_ICS_FEED_ID = 'calendar.ics-feed';
export const ICS_FEED_SECRET_NAME = 'FEED_URL';

export const IcsFeedSettingsSchema = z.strictObject({
  /** True only when the operator explicitly confirmed a private or loopback address in the wizard. */
  allowPrivate: z.boolean().optional(),
  /** Default IANA time zone for floating-time events (defaults to UTC). */
  defaultTimeZone: z.string().min(1).optional(),
});
export type IcsFeedSettings = z.infer<typeof IcsFeedSettingsSchema>;

const FEED_STEP: WizardStep = {
  id: 'feed',
  title: 'Calendar feed',
  help: [
    'Paste the private iCalendar (.ics) feed address for the calendar.',
    'The address is treated as a secret of this receptionist only and is never printed or logged.',
    'It must use https. Private or loopback addresses are refused unless you confirm them here.',
  ].join('\n'),
  fields: [
    {
      name: ICS_FEED_SECRET_NAME,
      label: 'Private calendar feed address (https://...)',
      kind: 'secret',
      required: true,
    },
  ],
};

export interface CalendarIcsFeedOptions {
  /** Test seam: custom fetch implementation. Production leaves it unset. */
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  maxBytes?: number;
}

/** Builds the `calendar.ics-feed` adapter descriptor. */
export function calendarIcsFeedDescriptor(opts: CalendarIcsFeedOptions = {}): AdapterDescriptor<'calendar'> {
  return {
    descriptorVersion: 1,
    id: CALENDAR_ICS_FEED_ID,
    capability: 'calendar',
    title: 'iCalendar feed (.ics)',
    summary: 'Reads a private iCalendar (.ics) feed address over https; read-only, no app registration.',
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: IcsFeedSettingsSchema,
    secrets: [
      {
        name: ICS_FEED_SECRET_NAME,
        purpose: 'Private iCalendar (.ics) feed address (the address itself is the credential).',
        required: true,
      },
    ],
    wizardSteps: [FEED_STEP],
    async doctor(ctx): Promise<DoctorFinding[]> {
      // Offline check only: never makes a network call (J3.26).
      const hasUrl = await ctx.hasSecret(ICS_FEED_SECRET_NAME);
      if (!hasUrl) {
        return [
          {
            level: 'fail',
            message: `${CALENDAR_ICS_FEED_ID}: feed address secret (${ICS_FEED_SECRET_NAME}) is missing.`,
            fix: `Run the calendar setup wizard for ${ctx.scopeId} to store ${ICS_FEED_SECRET_NAME}.`,
          },
        ];
      }
      return [
        {
          level: 'ok',
          message: `${CALENDAR_ICS_FEED_ID}: adapter configured and feed address secret is present.`,
        },
      ];
    },
    async create(ctx, rawSettings) {
      const settings = IcsFeedSettingsSchema.parse(rawSettings);
      return createIcsFeedReader({
        getFeedUrl: () => ctx.secrets.get(ICS_FEED_SECRET_NAME),
        allowPrivate: settings.allowPrivate,
        defaultTimeZone: settings.defaultTimeZone,
        timeoutMs: opts.timeoutMs,
        maxBytes: opts.maxBytes,
        fetchImpl: opts.fetchImpl,
      });
    },
  };
}
