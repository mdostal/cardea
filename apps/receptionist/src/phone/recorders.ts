// The recorder of each phone channel over what a receptionist has stored (s7-recording-playback, PANT-3736). The channel
// a call came in on decides, never the receptionist's present carrier: one that moved from Twilio to Plivo can still
// play and erase its older calls.
import type { Registry } from '@cardea/conversation';
import { PHONE_TWILIO_ID } from '../adapters/channel/phone-twilio/adapter.js';
import type { HomeRuntime } from '../core/adapters.js';
import type { HomePath } from '../home/resolve.js';
import type { CallRecorder } from '../recording/host.js';
import { LocalRecordings } from '../recording/local-recordings.js';
import { createPlivoRecorder, type PlivoAccount, type PlivoRecorder } from '../recording/plivo-recorder.js';
import { createTwilioRecorder } from '../recording/twilio-recorder.js';
import { openReceptionistFile } from '../store/receptionist-store.js';
import { containedReceptionistDir, parseSlug, type Slug } from '../store/slug.js';
import { storedTwilioAccount } from './meeting-dial.js';

/** The channel id of a Plivo line; the channel module itself is not needed to play a file. */
const PLIVO_CHANNEL = 'channel.phone-plivo';
const NUMBERS_PLIVO = 'numbers.plivo';

export interface RecorderDeps {
  home: HomePath;
  slug: Slug;
  runtime: Pick<HomeRuntime, 'choose' | 'access'>;
  registry: Registry;
  warn?(error: unknown, message: string): void;
}

/** The Plivo keys a receptionist's numbers are held with. */
export async function storedPlivoAccount(
  { runtime, registry }: Pick<RecorderDeps, 'runtime' | 'registry'>,
  account: string,
): Promise<PlivoAccount | undefined> {
  const numbers = registry.get(NUMBERS_PLIVO);
  const slug = parseSlug(account);
  if (numbers === undefined || !slug.ok) return undefined;
  const scoped = runtime.access.secretsFor(slug.slug, numbers);
  const authId = await scoped.get('AUTH_ID');
  const authToken = await scoped.get('AUTH_TOKEN');
  return authId === undefined || authToken === undefined ? undefined : { authId, authToken };
}

/** The recorder of a receptionist's Plivo calls; `account` holds the number when another receptionist does. */
export function storedPlivoRecorder(deps: RecorderDeps, account: string = deps.slug): PlivoRecorder {
  const dir = containedReceptionistDir(deps.home, deps.slug, { mustExist: true });
  if (!dir.ok) throw new Error(dir.reason);
  return createPlivoRecorder({
    credentials: (of) => storedPlivoAccount(deps, of),
    account,
    local: new LocalRecordings(dir.dir),
    // The player and the transcript run together by this time; the answer to the start can come seconds late.
    async beganEarlier(recordingId, byMs) {
      const file = await openReceptionistFile(deps.home, deps.slug);
      try {
        await file.store.run(
          'update calls set audio_lead_ms = max(0, audio_lead_ms - ?) where audio_recording_id = ? and audio_lead_ms is not null',
          [byMs, recordingId],
        );
      } finally {
        await file.close();
      }
    },
    ...(deps.warn === undefined ? {} : { warn: deps.warn }),
  });
}

/** Which recorder plays and erases the calls of a channel; undefined for a channel that records nothing. */
export async function storedRecorders(deps: RecorderDeps): Promise<(channelId: string) => CallRecorder | undefined> {
  const account = await storedTwilioAccount(deps.slug, deps.runtime as HomeRuntime, deps.registry);
  const twilio = account === undefined ? undefined : createTwilioRecorder(account);
  const plivo = storedPlivoRecorder(deps);
  return (channelId) => (channelId === PHONE_TWILIO_ID ? twilio : channelId === PLIVO_CHANNEL ? plivo : undefined);
}
