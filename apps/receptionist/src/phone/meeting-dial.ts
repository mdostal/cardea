// What a receptionist's phone channel needs to dial into a meeting (j3-dial-in-join, meetings plan 4.3),
// from what is stored already: the carrier account its number is on (`numbers.twilio`), the public route
// of its phone channel and its meeting settings. Nothing is asked of the operator for it.
//
// The account id and token stay with the numbers adapter; the channel gets a function that reads them at
// the moment of a request, as the recorder does. Any settings change builds a new channel, so the limits
// are read once here.
import type { DoctorFinding, Registry } from '@cardea/conversation';
import type { PhoneMeetingConfig } from '../adapters/channel/phone-meeting/legs.js';
import { PLIVO } from '../adapters/channel/phone-plivo/adapter.js';
import type { PlivoMeetingConfig } from '../adapters/channel/phone-plivo/meeting.js';
import { PHONE_TWILIO_ID } from '../adapters/channel/phone-twilio/adapter.js';
import type { MeetingDialConfig } from '../adapters/channel/phone-twilio/meeting.js';
import { NUMBERS_TWILIO_ID, TWILIO_SECRET_NAMES, twilioHttpClientOf } from '../adapters/numbers/twilio/descriptor.js';
import type { HomeRuntime } from '../core/adapters.js';
import type { HomePath } from '../home/resolve.js';
import { dialInAllowed, dialInCountries } from '../meetings/joiners.js';
import { createRouteBindings } from '../public/binding.js';
import { meetingsOf, type SettingsDocument } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { ReceptionistStores } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import { openSystemStore } from '../store/system-store.js';
import { phoneSetupCommand } from './start-hook.js';

/** The carrier account a receptionist's number is on, read anew for each request. */
export type StoredAccount = MeetingDialConfig['account'];

/** The account of a receptionist whose numbers are on the carrier; undefined when they are on another adapter. */
export async function storedTwilioAccount(
  slug: Slug,
  runtime: HomeRuntime,
  registry: Registry,
): Promise<StoredAccount | undefined> {
  const numbers = registry.get(NUMBERS_TWILIO_ID);
  const usesTwilioNumbers = (await runtime.choose(slug, 'numbers'))?.adapterId === NUMBERS_TWILIO_ID;
  if (numbers === undefined || !usesTwilioNumbers) return undefined;
  const httpClient = twilioHttpClientOf(numbers);
  return {
    ...(httpClient === undefined ? {} : { httpClient }),
    async credentials() {
      const scoped = runtime.access.secretsFor(slug, numbers);
      const accountSid = await scoped.get(TWILIO_SECRET_NAMES.accountSid);
      const authToken = await scoped.get(TWILIO_SECRET_NAMES.authToken);
      return accountSid === undefined || authToken === undefined ? undefined : { accountSid, authToken };
    },
  };
}

/** The operator's limits on calling a meeting, and the route its phone company posts to, on either carrier. */
function phoneMeeting(deps: {
  home: HomePath;
  slug: Slug;
  runtime: Pick<HomeRuntime, 'access'>;
  document: SettingsDocument;
  channelId: string;
}): PhoneMeetingConfig {
  const { home, slug, runtime, document, channelId } = deps;
  const meetings = meetingsOf(document);
  return {
    async routeId() {
      const receptionist = await runtime.access.receptionist(slug);
      if (receptionist === undefined) return undefined;
      const system = await openSystemStore(home);
      try {
        const bound = await createRouteBindings(system).bindRoute({ receptionistId: receptionist.id }, channelId);
        return bound.routeId;
      } finally {
        await system.close();
      }
    },
    allowedCountries: dialInCountries(document),
    maxMinutes: meetings.max_minutes,
    admitWaitSeconds: meetings.admit_wait_seconds,
    settleSeconds: meetings.dial_in.settle_seconds,
  };
}

/** The dial-in part of the phone wiring; undefined, and the channel joins no meeting, without a stored account. */
export async function storedMeetingDial(deps: {
  home: HomePath;
  slug: Slug;
  runtime: HomeRuntime;
  account: StoredAccount | undefined;
  recorder?: MeetingDialConfig['recorder'];
  document: SettingsDocument;
}): Promise<MeetingDialConfig | undefined> {
  const { account, document } = deps;
  if (account === undefined || !dialInAllowed(document) || (await account.credentials()) === undefined)
    return undefined;
  return {
    account,
    ...(deps.recorder === undefined ? {} : { recorder: deps.recorder }),
    ...phoneMeeting({ ...deps, channelId: PHONE_TWILIO_ID }),
  };
}

/** The same for a Plivo line (PANT-4256): undefined until the operator allowed it to call meetings. */
export function plivoMeetingDial(
  deps: Omit<Parameters<typeof phoneMeeting>[0], 'channelId'> & Pick<PlivoMeetingConfig, 'numbers' | 'lineFree'>,
): PlivoMeetingConfig | undefined {
  if (!dialInAllowed(deps.document)) return undefined;
  return { ...phoneMeeting({ ...deps, channelId: PLIVO }), numbers: deps.numbers, lineFree: deps.lineFree };
}

/** What a home holds of one receptionist's carrier account: presence only, never a value. */
export type AccountHeld = (slug: Slug, secret: 'accountSid' | 'authToken') => Promise<boolean>;

/**
 * Why a receptionist with a phone channel, and dial-in among its ways into a meeting, cannot dial into
 * one; undefined when it can.
 */
export function meetingDialFinding(
  slug: string,
  document: SettingsDocument,
  held: { accountSid: boolean; authToken: boolean },
): DoctorFinding | undefined {
  const channel = document.adapters.channel;
  if (channel?.id === PLIVO) return plivoDialFinding(slug, document);
  if (channel?.id !== PHONE_TWILIO_ID || !meetingsOf(document).order.includes('dial_in')) return undefined;
  const missing = [
    ...(typeof channel.settings.numberE164 === 'string' ? [] : ['it has no phone number yet']),
    ...(document.adapters.numbers?.id !== NUMBERS_TWILIO_ID
      ? ['its number is not on a carrier account Cardea holds']
      : held.accountSid && held.authToken
        ? []
        : ['the carrier account of its number is not stored']),
  ];
  if (missing.length === 0) return undefined;
  return {
    level: 'note',
    message: `${slug}: meetings: it cannot dial into a meeting, because ${missing.join(' and ')}.`,
    fix: `Run ${phoneSetupCommand(slug)}.`,
  };
}

/** The same for a Plivo line: silent until the operator allowed it to call meetings, for it calls none before. */
function plivoDialFinding(slug: string, document: SettingsDocument): DoctorFinding | undefined {
  const { channel, numbers } = document.adapters;
  if (!dialInAllowed(document) || !meetingsOf(document).order.includes('dial_in')) return undefined;
  const missing = [
    ...(typeof channel?.settings.numberE164 === 'string' ? [] : ['it has no phone number yet']),
    ...(numbers?.id === 'numbers.plivo' ? [] : ['its number is not on a carrier account Cardea holds']),
  ];
  if (missing.length > 0)
    return {
      level: 'note',
      message: `${slug}: meetings: it cannot dial into a meeting, because ${missing.join(' and ')}.`,
      fix: `Run ${phoneSetupCommand(slug)}.`,
    };
  return undefined;
}

/** The dial-in findings of every receptionist in a home, for `cardea doctor`. */
export async function meetingDialDoctorFindings(home: HomePath, held: AccountHeld): Promise<DoctorFinding[]> {
  const registry = await openSystemStore(home);
  const stores = new ReceptionistStores(home, registry);
  const findings: DoctorFinding[] = [];
  try {
    for (const row of await registry.listReceptionists()) {
      try {
        const { document } = await readSettings(await stores.get(row.slug));
        const finding = meetingDialFinding(row.slug, document, {
          accountSid: await held(row.slug, 'accountSid'),
          authToken: await held(row.slug, 'authToken'),
        });
        if (finding !== undefined) findings.push(finding);
      } catch {
        // A receptionist that cannot open, or whose settings are not valid, is reported by its own check.
      }
    }
  } finally {
    await stores.closeAll();
    await registry.close();
  }
  return findings;
}
