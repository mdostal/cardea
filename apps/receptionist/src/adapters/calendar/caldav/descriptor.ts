// The `calendar.caldav` adapter descriptor (j3-calendar-caldav, D16–D19, D24, D45): a server address,
// a user name and an app password. Which calendar is read is chosen from the server's own list, after
// the questions (wizard/calendar-read.ts).
import type { AdapterDescriptor, Answers, WizardStep } from '@cardea/conversation';
import { CALENDAR_CHOICE_FIELD } from '../../../contracts/calendar.js';
import { createCaldavReader } from './adapter.js';
import type { CaldavLimits } from './client.js';
import {
  CALDAV_PASSWORD_SECRET,
  CALDAV_PRIVATE_FIELD,
  CALDAV_SERVER_FIELD,
  CALDAV_USER_SECRET,
  CALENDAR_CALDAV_ID,
  CaldavSettingsSchema,
  caldavAddressProblem,
} from './settings.js';

const SECRETS = [
  { name: CALDAV_USER_SECRET, purpose: 'User name of the calendar account.', required: true },
  {
    name: CALDAV_PASSWORD_SECRET,
    purpose: 'App password of the calendar account, made for Cardea alone.',
    required: true,
  },
  {
    name: CALENDAR_CHOICE_FIELD,
    purpose: 'Address of the chosen calendar on the server; it usually holds the user name.',
    required: true,
  },
] as const;

const ACCOUNT_STEP: WizardStep = {
  id: 'account',
  title: 'CalDAV account',
  help: [
    "The address of the calendar server, and the account to read it with. Use an app password, not the account's own.",
    'The server address must use https. One on this machine or a private network is used only when you confirm it.',
    'The user name and the password are secrets of this receptionist only and are sent to that server only.',
    "The server's list of calendars is shown afterwards, to choose the one to read.",
  ].join('\n'),
  fields: [
    { name: CALDAV_SERVER_FIELD, label: 'Server address (https://...)', kind: 'text', required: true },
    { name: CALDAV_USER_SECRET, label: 'User name', kind: 'secret', required: true },
    { name: CALDAV_PASSWORD_SECRET, label: 'App password', kind: 'secret', required: true },
    {
      name: CALDAV_PRIVATE_FIELD,
      label: 'The address is on this machine or a private network',
      kind: 'boolean',
      required: false,
    },
    { name: CALENDAR_CHOICE_FIELD, label: 'Calendar to read', kind: 'secret', required: false },
  ],
  // Whether a private address may be used is asked on its own; here only its form is looked at.
  check: (answers: Answers) =>
    caldavAddressProblem({ server: String(answers[CALDAV_SERVER_FIELD] ?? ''), allowPrivate: true }) === undefined
      ? undefined
      : `${CALDAV_SERVER_FIELD} must be an address that starts with https:// and holds no name or password.`,
};

/** Builds the `calendar.caldav` adapter descriptor; production passes nothing. */
export function calendarCaldavDescriptor(limits: CaldavLimits = {}): AdapterDescriptor<'calendar'> {
  return {
    descriptorVersion: 1,
    id: CALENDAR_CALDAV_ID,
    capability: 'calendar',
    title: 'CalDAV account',
    summary: 'Reads one calendar of a CalDAV server live, with a user name and an app password; read-only.',
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: CaldavSettingsSchema,
    secrets: SECRETS,
    wizardSteps: [ACCOUNT_STEP],
    // Offline only. The server address is checked beside the feed's (core/adapters.ts), and a server
    // that refuses the account is reported from the last read (meetings/sync-state.ts).
    async doctor(ctx) {
      const held = await Promise.all(SECRETS.map(({ name }) => ctx.hasSecret(name)));
      const missing = SECRETS.filter((_, index) => !held[index]).map(({ name }) => name);
      if (missing.length > 0) {
        return [
          {
            level: 'fail',
            message: `${CALENDAR_CALDAV_ID}: ${missing.join(', ')} missing from the secret store.`,
            fix: `Run cardea settings wizard ${ctx.scopeId} calendar to enter the account and choose the calendar.`,
          },
        ];
      }
      return [{ level: 'ok', message: `${CALENDAR_CALDAV_ID}: the account and the chosen calendar are set.` }];
    },
    async create(ctx, rawSettings) {
      return createCaldavReader({
        ...limits,
        settings: CaldavSettingsSchema.parse(rawSettings),
        username: () => ctx.secrets.get(CALDAV_USER_SECRET),
        password: () => ctx.secrets.get(CALDAV_PASSWORD_SECRET),
        calendar: () => ctx.secrets.get(CALENDAR_CHOICE_FIELD),
      });
    },
  };
}
