// The `calendar.google` adapter descriptor (j3-calendar-google, D16-D19, D24, D45): the operator's own
// client, created with the help of these steps, and a permission to read events given in the browser.
// The permission is asked for after the questions (wizard/calendar-read.ts) and only at a terminal.
// Offered last and marked advanced (PANT-2744): the persona simulation found operators who had no
// Google Cloud client and nothing on this step that offered another way, so it says how to go back to
// the private calendar link, which reads the same Google calendar with no client.
import type { AdapterDescriptor, Answers, WizardStep } from '@cardea/conversation';
import { CALENDAR_GRANT_FIELD } from '../../../contracts/calendar.js';
import { googleClientGuide } from '../../provider-guides.js';
import type { GrantSeams } from './grant.js';
import { createGoogleReader } from './reader.js';
import {
  CALENDAR_GOOGLE_ID,
  GOOGLE_CALENDAR_FIELD,
  GOOGLE_CLIENT_FIELD,
  GOOGLE_CLIENT_SECRET,
  GoogleCalendarSettingsSchema,
  isCalendarId,
  isClientId,
} from './settings.js';
import type { GoogleLimits } from './tokens.js';

const SECRETS = [
  { name: GOOGLE_CLIENT_SECRET, purpose: 'Client secret of your own Google client.', required: true },
  {
    name: CALENDAR_GRANT_FIELD,
    purpose: 'Permission to read events, given in the browser during setup.',
    required: true,
  },
] as const;

const CLIENT_STEP: WizardStep = {
  id: 'client',
  title: 'Google Calendar',
  help: [
    'This way needs a client of your own in Google Cloud, which you create once. It takes about five minutes.',
    'No Google Cloud? Choose Private calendar link as the calendar instead (in the browser, Back returns to that question; at a terminal, leave with Ctrl-C and run the setup again): it reads the same Google calendar through its secret address in iCal format (in Google Calendar: Settings, the calendar, "Secret address in iCal format"), and needs none of this.',
    '',
    '1. Open https://console.developers.google.com/apis/library, create a project, find "Google Calendar API" and enable it.',
    '2. Open https://console.developers.google.com/auth/audience and choose who may use the app. Prefer Personal or Internal if offered.',
    '   With External, publish the app ("In production"): while it is "Testing", the permission ends after seven days.',
    '3. Open https://console.developers.google.com/auth/clients, choose "Create client" and the type "Desktop app".',
    '4. Copy the client id and the client secret here.',
    '',
    'After the review, Cardea shows an address to open in a browser on this machine, where you allow it to read events. It asks for nothing else and cannot change the calendar.',
  ].join('\n'),
  fields: [
    {
      name: GOOGLE_CLIENT_FIELD,
      label: 'Client id (ends with .apps.googleusercontent.com)',
      kind: 'text',
      required: true,
    },
    { name: GOOGLE_CLIENT_SECRET, label: 'Client secret', kind: 'secret', required: true },
    {
      name: GOOGLE_CALENDAR_FIELD,
      label: 'Calendar: primary, or the calendar id from its settings page',
      kind: 'text',
      required: true,
    },
    { name: CALENDAR_GRANT_FIELD, label: 'Permission to read events', kind: 'secret', required: false },
  ],
  check(answers: Answers) {
    if (!isClientId(String(answers[GOOGLE_CLIENT_FIELD] ?? ''))) {
      return `${GOOGLE_CLIENT_FIELD} must be a client id that ends with .apps.googleusercontent.com, from the clients page of Google Cloud (step 3). No client? Choose Private calendar link as the calendar instead (Back in the browser; at a terminal, Ctrl-C and run the setup again).`;
    }
    if (!isCalendarId(String(answers[GOOGLE_CALENDAR_FIELD] ?? ''))) {
      return `${GOOGLE_CALENDAR_FIELD} must be primary, or a calendar id, which looks like an email address.`;
    }
    return undefined;
  },
};

export interface GoogleCalendarOptions extends GoogleLimits, GrantSeams {
  /** Test seam: the clock the access token runs out by. */
  now?: () => number;
}

/** Builds the `calendar.google` adapter descriptor; production passes nothing. */
export function calendarGoogleDescriptor(options: GoogleCalendarOptions = {}): AdapterDescriptor<'calendar'> {
  const { waitMs, ...rest } = options;
  return {
    descriptorVersion: 1,
    id: CALENDAR_GOOGLE_ID,
    capability: 'calendar',
    title: 'Google Calendar',
    summary:
      'Reads one Google calendar live, with a permission to read events that you give in the browser; read-only.',
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: GoogleCalendarSettingsSchema,
    secrets: SECRETS,
    guide: googleClientGuide({
      api: 'Google Calendar API',
      secretField: GOOGLE_CLIENT_SECRET,
      clientField: GOOGLE_CLIENT_FIELD,
    }),
    wizardSteps: [CLIENT_STEP],
    // Offline only. A permission that ended is reported from the last read (meetings/sync-state.ts).
    async doctor(ctx) {
      const held = await Promise.all(SECRETS.map(({ name }) => ctx.hasSecret(name)));
      const missing = SECRETS.filter((_, index) => !held[index]).map(({ name }) => name);
      if (missing.length > 0) {
        return [
          {
            level: 'fail',
            message: `${CALENDAR_GOOGLE_ID}: ${missing.join(', ')} missing from the secret store.`,
            fix: `Run cardea settings wizard ${ctx.scopeId} calendar to enter the client and give the permission.`,
          },
        ];
      }
      return [{ level: 'ok', message: `${CALENDAR_GOOGLE_ID}: the client and the permission to read events are set.` }];
    },
    async create(ctx, rawSettings) {
      return createGoogleReader({
        ...rest,
        settings: GoogleCalendarSettingsSchema.parse(rawSettings),
        clientSecret: () => ctx.secrets.get(GOOGLE_CLIENT_SECRET),
        refreshToken: () => ctx.secrets.get(CALENDAR_GRANT_FIELD),
        ...(waitMs === undefined ? {} : { grantSeams: { waitMs } }),
      });
    },
  };
}
