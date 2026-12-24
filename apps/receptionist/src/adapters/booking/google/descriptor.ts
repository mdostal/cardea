// The `booking.google` adapter descriptor (PANT-2726, S10.13, D16-D19, D45, D69): books on this
// receptionist's own secondary calendar inside the shared concierge Google account. Every write sends
// the attendees Google's invitation, change or cancellation, and a new meeting gets a Meet link unless
// the request or `booking.meet_link` says no (calendar/google/secondary-calendar.ts).
//
// The permission to manage calendars is given in the browser at a terminal, after the questions, and
// a calendar left blank is created there for this receptionist (wizard/booking-google.ts).
import type { AdapterDescriptor, Answers, Secret, WizardStep } from '@cardea/conversation';
import { type BookingAdapter, BookingError } from '../../../contracts/booking.js';
import { CalendarReadError } from '../../../contracts/calendar.js';
import { type GrantSeams, requestGrant } from '../../calendar/google/grant.js';
import { plusTagAddress } from '../../calendar/google/plus-tags.js';
import {
  createGoogleSecondaryBookingAdapter,
  type GoogleSecondaryCalendar,
  provisionSecondaryCalendar,
} from '../../calendar/google/secondary-calendar.js';
import { GOOGLE_CONCIERGE_SCOPE, isClientId } from '../../calendar/google/settings.js';
import type { GoogleLimits } from '../../calendar/google/tokens.js';
import { googleClientGuide } from '../../provider-guides.js';
import {
  BOOKING_GOOGLE_ACCOUNT_FIELD,
  BOOKING_GOOGLE_CALENDAR_FIELD,
  BOOKING_GOOGLE_CLIENT_FIELD,
  BOOKING_GOOGLE_CLIENT_SECRET,
  BOOKING_GOOGLE_GRANT_FIELD,
  BOOKING_GOOGLE_ID,
  BOOKING_GOOGLE_SLOT_FIELD,
  BookingGoogleSettingsSchema,
  isConciergeAccount,
  isSecondaryCalendarId,
  slotMinutesProblem,
} from './settings.js';

const SECRETS = [
  { name: BOOKING_GOOGLE_CLIENT_SECRET, purpose: 'Client secret of your own Google client.', required: true },
  {
    name: BOOKING_GOOGLE_GRANT_FIELD,
    purpose: 'Permission to manage the concierge account calendars, given in the browser during setup.',
    required: true,
  },
] as const;

const ACCOUNT_STEP: WizardStep = {
  id: 'account',
  title: 'Google Calendar booking',
  help: [
    'Cardea books meetings on a calendar of its own inside the Google account your receptionists share',
    '(the concierge account). Each receptionist has its own secondary calendar there, so their meetings',
    'never block each other. Guests get Google invitations, with a Meet link unless booking.meet_link is off.',
    '',
    '1. Open https://console.developers.google.com/apis/library, create a project, find "Google Calendar API" and enable it.',
    '2. Open https://console.developers.google.com/auth/audience and choose who may use the app. Prefer Internal if offered.',
    '   With External, publish the app ("In production"): while it is "Testing", the permission ends after seven days.',
    '3. Open https://console.developers.google.com/auth/clients, choose "Create client" and the type "Desktop app".',
    '   The client of calendar.google can be used again here.',
    '4. Copy the client id and the client secret here.',
    '5. Leave the calendar blank to have Cardea create one for this receptionist, or give the id of one',
    '   (Calendar settings -> Integrate calendar -> Calendar ID).',
    '',
    "6. Give the concierge account's own address, so each booking also invites this receptionist's plus",
    '   address there (account+<short name>@domain) and the receptionist joins the meeting it booked.',
    '',
    'After the review, Cardea shows an address to open in a browser on this machine. Sign in as the concierge',
    'account and allow Cardea to manage its calendars.',
  ].join('\n'),
  fields: [
    {
      name: BOOKING_GOOGLE_CLIENT_FIELD,
      label: 'Client id (ends with .apps.googleusercontent.com)',
      kind: 'text',
      required: true,
    },
    { name: BOOKING_GOOGLE_CLIENT_SECRET, label: 'Client secret', kind: 'secret', required: true },
    {
      name: BOOKING_GOOGLE_CALENDAR_FIELD,
      label: 'Secondary calendar id (leave blank to create one)',
      kind: 'text',
      required: false,
    },
    {
      name: BOOKING_GOOGLE_SLOT_FIELD,
      label: 'Meeting length in minutes (leave blank for 30)',
      kind: 'text',
      required: false,
    },
    {
      name: BOOKING_GOOGLE_ACCOUNT_FIELD,
      label: 'Concierge account address, without a + tag (for example concierge@example.com)',
      kind: 'text',
      required: false,
    },
    { name: BOOKING_GOOGLE_GRANT_FIELD, label: 'Permission to manage calendars', kind: 'secret', required: false },
  ],
  check(answers: Answers) {
    if (!isClientId(String(answers[BOOKING_GOOGLE_CLIENT_FIELD] ?? ''))) {
      return `${BOOKING_GOOGLE_CLIENT_FIELD} must be a client id that ends with .apps.googleusercontent.com.`;
    }
    const calendar = String(answers[BOOKING_GOOGLE_CALENDAR_FIELD] ?? '').trim();
    if (calendar !== '' && !isSecondaryCalendarId(calendar)) {
      return `${BOOKING_GOOGLE_CALENDAR_FIELD} must be blank, or the id of a secondary calendar (not primary), which looks like an email address.`;
    }
    const account = String(answers[BOOKING_GOOGLE_ACCOUNT_FIELD] ?? '').trim();
    if (account !== '' && !isConciergeAccount(account.toLowerCase())) {
      return `${BOOKING_GOOGLE_ACCOUNT_FIELD} must be blank, or the concierge account's address without a + tag.`;
    }
    const slot = slotMinutesProblem(answers[BOOKING_GOOGLE_SLOT_FIELD]);
    return slot === undefined ? undefined : `${BOOKING_GOOGLE_SLOT_FIELD} ${slot}`;
  },
};

/** What setup asks of the adapter before anything is stored: the permission, then a calendar of its own. */
export interface GoogleBookingSetup {
  grant(show: (address: string, port: number) => void, signal: AbortSignal): Promise<Secret>;
  provision(refreshToken: Secret, opts: { summary?: string; signal: AbortSignal }): Promise<GoogleSecondaryCalendar>;
}

export interface GoogleBookingOptions extends GoogleLimits, GrantSeams {
  /** Test seam: the clock the access token runs out by. */
  now?: () => number;
}

/** The settings the wizard has before the calendar is created: the client, and perhaps a calendar. */
const SetupSettingsSchema = BookingGoogleSettingsSchema.partial({ calendar: true });

/** Builds the `booking.google` adapter descriptor; production passes nothing. */
export function bookingGoogleDescriptor(options: GoogleBookingOptions = {}): AdapterDescriptor<'booking'> {
  const { waitMs, now, ...limits } = options;
  return {
    descriptorVersion: 1,
    id: BOOKING_GOOGLE_ID,
    capability: 'booking',
    title: 'Google Calendar',
    summary:
      'Books on its own secondary calendar in the shared Google concierge account, with invitations and a Meet link.',
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: BookingGoogleSettingsSchema,
    secrets: SECRETS,
    guide: googleClientGuide({
      api: 'Google Calendar API',
      secretField: BOOKING_GOOGLE_CLIENT_SECRET,
      clientField: BOOKING_GOOGLE_CLIENT_FIELD,
    }),
    wizardSteps: [ACCOUNT_STEP],
    async doctor(ctx) {
      const held = await Promise.all(SECRETS.map(({ name }) => ctx.hasSecret(name)));
      const missing = SECRETS.filter((_, index) => !held[index]).map(({ name }) => name);
      if (missing.length > 0) {
        return [
          {
            level: 'fail',
            message: `${BOOKING_GOOGLE_ID}: ${missing.join(', ')} missing from the secret store.`,
            fix: `Run cardea settings wizard ${ctx.scopeId} booking at a terminal to enter the client and give the permission.`,
          },
        ];
      }
      return [
        { level: 'ok', message: `${BOOKING_GOOGLE_ID}: the client and the permission to manage calendars are set.` },
      ];
    },
    async create(scope, rawSettings): Promise<BookingAdapter & GoogleBookingSetup> {
      const settings = SetupSettingsSchema.parse(rawSettings);
      const clientSecret = () => scope.secrets.get(BOOKING_GOOGLE_CLIENT_SECRET);
      const auth = {
        ...limits,
        ...(now === undefined ? {} : { now }),
        clientId: settings.clientId,
        clientSecret,
      };
      const setup: GoogleBookingSetup = {
        async grant(show, signal) {
          const secret = await clientSecret();
          if (secret === undefined) throw new CalendarReadError('missing_secret');
          return requestGrant({
            scopes: [GOOGLE_CONCIERGE_SCOPE],
            clientId: settings.clientId,
            clientSecret: secret,
            limits,
            show,
            signal,
            ...(waitMs === undefined ? {} : { waitMs }),
          });
        },
        provision(refreshToken, opts) {
          return provisionSecondaryCalendar(
            { ...auth, refreshToken: async () => refreshToken },
            { receptionistSlug: scope.id, signal: opts.signal, ...(opts.summary ? { summary: opts.summary } : {}) },
          );
        },
      };
      if (settings.calendar === undefined) {
        // Only setup opens the adapter without a calendar; booking before one exists is refused.
        return Object.freeze({ ...unbooked(), ...setup });
      }
      const adapter = createGoogleSecondaryBookingAdapter({
        ...auth,
        refreshToken: () => scope.secrets.get(BOOKING_GOOGLE_GRANT_FIELD),
        calendarId: settings.calendar,
        receptionistSlug: scope.id,
        ...(settings.slotMinutes === undefined ? {} : { slotMinutes: settings.slotMinutes }),
        // The receptionist's own plus address (D69), never the bare account shared by every receptionist.
        ...(settings.account === undefined ? {} : { ownAddress: plusTagAddress(settings.account, scope.id) }),
      });
      return Object.freeze({ ...adapter, ...setup });
    },
  };
}

/** The booking half of an adapter that has no calendar yet: every call is refused. */
function unbooked(): BookingAdapter {
  const no = async (): Promise<never> => {
    throw new BookingError('missing_secret');
  };
  return { eventTypes: no, slots: no, book: no, link: no, cancel: no, reschedule: no };
}
