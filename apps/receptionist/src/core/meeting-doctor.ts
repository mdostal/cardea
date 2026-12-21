import type { DoctorFinding, ResolverChoice } from '@cardea/conversation';
import { BOOKING_GOOGLE_ID, BookingGoogleSettingsSchema } from '../adapters/booking/google/settings.js';
import { googlePreflight } from '../adapters/calendar/google/preflight.js';
import { CALENDAR_GOOGLE_ID, GoogleCalendarSettingsSchema } from '../adapters/calendar/google/settings.js';
import { proveDisplay } from '../adapters/channel/meet-browser/attach.js';
import { stableChrome } from '../adapters/channel/meet-browser/chrome.js';
import { createDisplay, type DisplayChoice } from '../adapters/channel/meet-browser/display.js';
import { MEET_BROWSER_ID, MeetBrowserSettingsSchema } from '../adapters/channel/meet-browser/settings.js';
import { LLM_KEY_SECRET } from '../adapters/llm/descriptor-common.js';
import { GeminiLiveSettingsSchema, liveVoiceOf } from '../adapters/voice-runtime/gemini-live/descriptor.js';
import { probeTurn } from '../adapters/voice-runtime/gemini-live/probe.js';
import { GEMINI_LIVE_RUNTIME_ID } from '../adapters/voice-runtime/gemini-live/runtime.js';
import { createLiveWire } from '../adapters/voice-runtime/gemini-live/wire.js';
import type { HomePath } from '../home/resolve.js';
import { meetingsOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import type { Slug } from '../store/slug.js';
import type { AdapterCoreOptions } from './adapters.js';
import { withJoinerCheck } from './meetings.js';
import { withReceptionistFile } from './meetings-access.js';

const ok = (message: string): DoctorFinding => ({ level: 'ok', message, fix: 'No action needed.' });
const fail = (message: string, fix: string): DoctorFinding => ({ level: 'fail', message, fix });
const attempt = async <T>(run: () => Promise<T>) => {
  try {
    return await run();
  } catch {
    return undefined;
  }
};

export async function seatChecks(
  binary: string | undefined,
  choice: DisplayChoice,
  status: () => Promise<string | undefined>,
  start = createDisplay,
  prove = proveDisplay,
) {
  const chrome = binary
    ? ok('Google Chrome Stable is installed.')
    : fail('Google Chrome Stable is missing.', 'Run cardea setup chrome.');
  // Even an explicitly selected desktop is off limits for diagnostics.
  const hidden = choice !== 'desktop' && choice !== 'existing';
  const shown =
    binary &&
    hidden &&
    (await attempt(async () => {
      const seat = start({ choice, existingOk: false });
      try {
        return await prove(binary, (await seat.acquire()).env);
      } finally {
        await seat.stop();
      }
    }));
  const account = shown ? await attempt(status) : undefined;
  return [
    chrome,
    shown
      ? ok('Chrome started on the hidden display.')
      : fail('Chrome could not prove a hidden display.', 'Choose auto and install Xvfb or gamescope, then retry.'),
    account === 'signed_in'
      ? ok('The meeting joiner is signed in.')
      : fail(
          account === 'signed_out'
            ? 'The meeting joiner is signed out.'
            : 'The meeting joiner’s sign-in could not be verified.',
          'Configure and sign in the Google Meet joiner on its hidden display.',
        ),
  ];
}

export function linkage(same: boolean, readsBookings: boolean, emptyFilter: boolean) {
  if (readsBookings) return ok('Meetings sync reads the booking adapter’s events.');
  if (!same)
    return fail(
      'Meetings sync does not read the booking calendar.',
      'Select the booking calendar for meetings or enable a booking reader.',
    );
  if (emptyFilter)
    return fail(
      'The attendee filter will discard all bookings.',
      'Set meetings.invite_address or change meetings.select.',
    );
  return ok('Meetings sync and booking use the same calendar.');
}

export async function meetingDoctor(home: HomePath, slug: Slug, core: Pick<AdapterCoreOptions, 'open' | 'registry'>) {
  const { document } = await withReceptionistFile(home, slug, readSettings);
  const meetings = meetingsOf(document);
  const runtime = core.open(home);
  try {
    const joiner = meetings.joiners.find((j) => j.id === MEET_BROWSER_ID);
    const settings = MeetBrowserSettingsSchema.parse(joiner?.settings ?? {});
    const findings = await seatChecks(stableChrome(home), settings.display, async () => {
      const adapter = core.registry.get(MEET_BROWSER_ID);
      if (!adapter || !joiner || settings.google_meet_chrome !== 'attach') return;
      return withJoinerCheck(
        runtime,
        { slug, adapter, settings: { ...settings, display_existing_ok: false } },
        async (check) => {
          // PANT-3219's light status path never submits credentials.
          if ('accountStatus' in check && typeof check.accountStatus === 'function')
            return (await check.accountStatus(false)).status as string;
        },
      );
    });
    const choice = (cap: string) => attempt(async () => await runtime.choose(slug, cap));
    const calendar = await choice('calendar'),
      booking = await choice('booking');
    const read =
      calendar?.adapterId === CALENDAR_GOOGLE_ID
        ? GoogleCalendarSettingsSchema.safeParse(calendar.settings).data
        : undefined;
    const booked =
      booking?.adapterId === BOOKING_GOOGLE_ID
        ? BookingGoogleSettingsSchema.safeParse(booking.settings).data
        : undefined;
    function secrets(c: ResolverChoice) {
      const adapter = core.registry.get(c.adapterId);
      if (!adapter) throw new Error('Missing adapter');
      return runtime.access.secretsFor(slug, adapter);
    }
    async function google(c: ResolverChoice, config: { clientId: string; calendar: string }) {
      const store = secrets(c);
      return googlePreflight(config, await store.get('CLIENT_SECRET'), await store.get('REFRESH_TOKEN'));
    }
    const checks = await attempt(async () =>
      booked && booking ? google(booking, booked) : read && calendar ? google(calendar, read) : undefined,
    );
    findings.push(
      ...(checks ?? [
        fail('Calendar API access is unverified.', 'Configure Google Calendar in the wizard.'),
        fail('OAuth redirect is unverified.', 'Configure a Google Desktop app client in the wizard.'),
      ]),
    );
    const reader =
      booked &&
      (await attempt(async () => {
        const result = await runtime.resolver.get(slug, 'booking');
        return (
          result.ok &&
          typeof result.instance === 'object' &&
          result.instance !== null &&
          'listEvents' in result.instance &&
          typeof result.instance.listEvents === 'function'
        );
      }));
    findings.push(
      linkage(
        Boolean(booked && read && booked.calendar === read.calendar),
        !!reader,
        meetings.select === 'attendee' && !meetings.invite_address,
      ),
    );
    const answered = await attempt(async () => {
      const voice = await choice('voice_runtime');
      if (voice?.adapterId !== GEMINI_LIVE_RUNTIME_ID) return false;
      const config = GeminiLiveSettingsSchema.parse(voice.settings ?? {});
      const key = await secrets(voice).get(LLM_KEY_SECRET);
      return key && probeTurn(await createLiveWire({ apiKey: key.reveal(), model: config.model }), liveVoiceOf(config));
    });
    findings.push(
      answered
        ? ok('Gemini Live answered one voice turn.')
        : fail(
            'Gemini Live did not answer a voice turn.',
            `Check the key and model with cardea settings wizard ${slug} voice_runtime.`,
          ),
    );
    return findings;
  } finally {
    await runtime.close();
  }
}
