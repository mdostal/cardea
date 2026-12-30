// The phone channel over stored settings and stored secrets (s1-wizard-e2e, D16, D45): what
// `PhoneSettingsPort` was written for. The composition root builds this for one receptionist when
// the resolver creates its `channel.phone-twilio`; nothing is read from a config file or the
// environment. The public address is the install setting, the contact salt and the screening rules
// are the receptionist's own, the speech runtime is the one its settings name, and the recording
// default is its stored choice.
import {
  type ContactRef,
  type ConversationLimits,
  firstNumberLimits,
  type Registry,
  type TtsAdapter,
} from '@cardea/conversation';
import { PLIVO } from '../adapters/channel/phone-plivo/adapter.js';
import { PHONE_TWILIO_ID, type PhoneTwilioChannel } from '../adapters/channel/phone-twilio/adapter.js';
import type { PhoneTwilioWiring } from '../adapters/channel/phone-twilio/descriptor.js';
import type { PhoneCallReports } from '../adapters/channel/phone-twilio/handlers.js';
import type { CallOwners } from '../adapters/channel/phone-twilio/owners.js';
import { plivoNumbers } from '../adapters/numbers/plivo/adapter.js';
import { googleStt } from '../adapters/stt/google.js';
import { CarrierSpeechSettingsSchema } from '../adapters/voice-runtime/carrier-speech/descriptor.js';
import {
  CARRIER_SPEECH_RUNTIME_ID,
  type CarrierSpeechRuntime,
} from '../adapters/voice-runtime/carrier-speech/runtime.js';
import type { RelayTimers } from '../adapters/voice-runtime/carrier-speech/session.js';
import type { GeminiLiveRuntime } from '../adapters/voice-runtime/gemini-live/runtime.js';
import { ttsLineSpeaker } from '../adapters/voice-runtime/gemini-live/tts-lines.js';
import { liveRuntimeKind } from '../adapters/voice-runtime/live-runtimes.js';
import type { LiveKitPhone } from '../adapters/voice-runtime/livekit/phone.js';
import { LIVEKIT_RUNTIME_ID } from '../adapters/voice-runtime/livekit/runtime.js';
import { readLineAssistant } from '../assistants/store.js';
import { recordMissedCall } from '../calls/sqlite-store.js';
import { readInstalledCharacter } from '../character/store.js';
import type { HomeRuntime } from '../core/adapters.js';
import type { LiveSide } from '../core/live-side.js';
import {
  openReceptionistRuntime,
  type ReceptionistRuntime,
  type StoredSettingsAccess,
} from '../core/receptionist-runtime.js';
import { type ConversationEventBus, forwardReports, runtimeEventSink, type SpeechAdapters } from '../events/index.js';
import type { HomePath } from '../home/resolve.js';
import type { Logger } from '../log/logger.js';
import type { CallRecorder } from '../recording/host.js';
import { createTwilioRecorder } from '../recording/twilio-recorder.js';
import type { SettingsDocument } from '../settings/schema.js';
import { putThroughOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { openReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import { openSystemStore } from '../store/system-store.js';
import { callOutput } from '../takeover/service.js';
import { deskCallAnswer } from './desk-calls.js';
import { recordForwardArrival } from './existing-numbers.js';
import { byNumber, byRoute, lineIdOf, recordCall, withLineId } from './lines.js';
import { storedMeetingDial, storedTwilioAccount } from './meeting-dial.js';
import { fillNumberCheck } from './number-check-late.js';
import { storedPlivoAccount, storedPlivoRecorder } from './recorders.js';
import { forwardFailedLine, phoneWiring } from './wiring.js';

/** The install setting that holds the address the carrier reaches Cardea at. */
export const PUBLIC_BASE_URL_KEY = 'public_base_url';

const realTimers: RelayTimers = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

export interface StoredPhoneDeps {
  /** The number this channel answers, when it is not simply the receptionist's own first one (PANT-3521). */
  line?: { account: Slug; channel: string; route: string };
  home: HomePath;
  slug: Slug;
  runtime: HomeRuntime;
  registry: Registry;
  settings: Pick<StoredSettingsAccess, 'document'>;
  log?: Logger;
  /** The running service's live side: calls show up in its live list, and the operator can act on them. */
  live?: LiveSide;
  /** Shared by the channel instances of one receptionist, so a call stays with the one that has it. */
  owners?: CallOwners;
  /** Test seam. */
  limits?: ConversationLimits;
}

/** Reads one install setting; the registry is opened for the read and closed again. */
export async function readInstallSetting(home: HomePath, key: string): Promise<string | undefined> {
  const system = await openSystemStore(home);
  try {
    return (await system.installSettings())[key];
  } finally {
    await system.close();
  }
}

/** What the phone channel reports of its own steps, as events: the dial, and what the runtime signals. */
function phoneReports(bus: ConversationEventBus): PhoneCallReports {
  const forward = forwardReports(bus);
  return {
    forwardAttempted: forward.attempted,
    forwardResult: forward.result,
    runtime: (sessionId, event) => runtimeEventSink(bus, sessionId)(event),
  };
}

async function storedDocument(home: HomePath, slug: Slug): Promise<SettingsDocument> {
  const { store, close } = await openReceptionistFile(home, slug);
  try {
    return (await readSettings(store)).document;
  } finally {
    await close();
  }
}

/** A phone channel's wiring: carrier speech, or on a Plivo line a runtime that takes the raw stream. */
export type StoredPhoneWiring = Omit<PhoneTwilioWiring, 'runtime'> & {
  runtime: CarrierSpeechRuntime | GeminiLiveRuntime | LiveKitPhone;
  /** The assistant this caller's call is recorded with, so its voice speaks (PANT-3386); undefined, the role's. */
  callAssistant(contact: ContactRef): Promise<string | undefined>;
};

/** The call a contact is, for the receptionist runtime: a mixed role picks for it (PANT-3386). */
const callOf = (contact: ContactRef | undefined): { contactId: string } | undefined =>
  contact === undefined ? undefined : { contactId: contact.contactId };

/** The receptionist's TTS voice for Live's fixed lines, when it has one that gives WAV. */
async function storedLineSpeaker(deps: Pick<StoredPhoneDeps, 'slug' | 'runtime'>) {
  try {
    const tts = await deps.runtime.resolver.get(deps.slug, 'tts');
    if (!tts.ok) return undefined;
    const adapter = tts.instance as TtsAdapter;
    return adapter.formats.includes('wav') ? ttsLineSpeaker(adapter) : undefined;
  } catch {
    return undefined; // The channel's own speech speaks the lines then.
  }
}

/**
 * Who gives a call its listener or its voice: the receptionist that answers, or, when it has none of its own, the
 * one the number was set up with (PANT-3689). A number handed to another receptionist is still heard and spoken by
 * what the operator chose for that number; without this the new one hears nothing and every call ends at once.
 */
export async function speechRoleOf(
  runtime: Pick<HomeRuntime, 'choose'>,
  slug: string,
  account: string | undefined,
  capability: 'stt' | 'tts',
): Promise<string> {
  if (account === undefined || account === slug || (await runtime.choose(slug, capability))) return slug;
  return (await runtime.choose(account, capability)) ? account : slug;
}

/**
 * Who listens and who speaks on a phone call, for its usage record (PANT-2889). Twilio's carrier speech
 * does both on the carrier. On a Plivo line Google listens when `stt.google` is set (PANT-3672), otherwise
 * Deepgram through the channel; and the receptionist's
 * TTS voice speaks when it gives WAV, otherwise the channel's Deepgram voice; Gemini Live hears the
 * caller itself and leaves only its fixed lines to that voice. Asked per call, as the channel chooses
 * its voice per call. The LiveKit worker handles both speech directions itself.
 */
export async function phoneSpeechAdapters(
  deps: { slug: Slug; runtime: Pick<HomeRuntime, 'resolver' | 'choose'>; account?: Slug },
  channelId: string,
  runtimeId: string,
): Promise<SpeechAdapters> {
  const { runtime, slug, account } = deps;
  if (channelId === PHONE_TWILIO_ID) return { stt: channelId, tts: channelId };
  if (runtimeId === LIVEKIT_RUNTIME_ID) return { stt: runtimeId, tts: runtimeId };
  let tts = channelId;
  let stt = channelId;
  try {
    const voice = await runtime.resolver.get(await speechRoleOf(runtime, slug, account, 'tts'), 'tts');
    if (voice.ok && (voice.instance as TtsAdapter).formats.includes('wav')) tts = voice.adapterId;
  } catch {
    // The channel's own speech speaks then.
  }
  if (liveRuntimeKind(runtimeId) !== undefined) return { tts };
  const ears = await speechRoleOf(runtime, slug, account, 'stt')
    .then((role) => runtime.resolver.get(role, 'stt'))
    .catch(() => undefined);
  if (ears?.ok && ears.adapterId === googleStt.id) stt = googleStt.id;
  return { stt, tts };
}

export async function storedPhoneRuntime(runtime: Pick<HomeRuntime, 'resolver'>, slug: Slug, channelId: string) {
  const voice = await runtime.resolver.get(slug, 'voice_runtime');
  const isLive = voice.ok && liveRuntimeKind(voice.adapterId) !== undefined;
  const isKit = voice.ok && voice.adapterId === LIVEKIT_RUNTIME_ID;
  const raw = isKit || isLive;
  if (raw && channelId !== PLIVO) {
    throw new Error(
      `${voice.adapterId} answers Plivo lines only in this version; for ${channelId} run cardea settings adapter ${slug} voice_runtime ${CARRIER_SPEECH_RUNTIME_ID}.`,
    );
  }
  if (!voice.ok || (!raw && voice.adapterId !== CARRIER_SPEECH_RUNTIME_ID)) {
    throw new Error(
      `${PHONE_TWILIO_ID}: phone calls need the ${CARRIER_SPEECH_RUNTIME_ID} runtime; run cardea settings adapter ${slug} voice_runtime ${CARRIER_SPEECH_RUNTIME_ID}.`,
    );
  }
  const speechRuntime = voice.instance as StoredPhoneWiring['runtime'];
  return { speechRuntime, raw, isLive };
}

/**
 * Everything one receptionist's phone channel needs besides its own settings and its own secret,
 * with the conversation host it runs on. Fails, naming the fix, when the receptionist's settings
 * name no runtime that answers its line: carrier speech, or Gemini Live or LiveKit on a Plivo line.
 */
export async function storedPhoneWiring(deps: StoredPhoneDeps): Promise<StoredPhoneWiring> {
  const { home, slug, runtime, registry } = deps;
  /** The number a call to this channel came in on, as it stands now. */
  const lineNow = async () => {
    if (deps.line) return byRoute(home, deps.line.route);
    const own = (await runtime.choose(slug, 'channel'))?.settings as { numberE164?: string } | undefined;
    const line = own?.numberE164 === undefined ? undefined : await byNumber(home, own.numberE164);
    return line?.target === slug ? line : undefined;
  };
  const channelId = deps.line?.channel ?? (await runtime.choose(slug, 'channel'))?.adapterId ?? PHONE_TWILIO_ID;
  const voiceRole = deps.line && !(await runtime.choose(slug, 'voice_runtime')) ? deps.line.account : slug;
  const { speechRuntime, raw, isLive } = await storedPhoneRuntime(runtime, voiceRole, channelId);
  const runtimeSettings = (await runtime.choose(voiceRole, 'voice_runtime'))?.settings ?? {};
  // Live speaks the greeting itself, in the TTS voice (PANT-2921): the carrier says nothing first.
  const speech = raw
    ? { greetingMode: 'silent' as const, interruptible: true }
    : CarrierSpeechSettingsSchema.parse(runtimeSettings);
  if (isLive) {
    const live = speechRuntime as GeminiLiveRuntime;
    const speak = await storedLineSpeaker({ slug, runtime });
    live.useVoice({
      live: liveRuntimeKind(live.runtimeId)?.voiceFor(
        runtimeSettings,
        readInstalledCharacter(home, slug)?.manifest.voice,
      ),
      ...(speak === undefined ? {} : { speak }),
    });
  }

  const warn = (error: unknown, message: string): void => {
    deps.log?.warn({ err: error, receptionist: slug }, message);
  };

  /** What waits past the end of a call stops with the phone. */
  const closing = new AbortController();

  // The carrier records the call under the operator's own account, with the account the number is on.
  const account = await storedTwilioAccount(deps.line?.account ?? slug, runtime, registry);
  const dialRecorder = account === undefined ? undefined : createTwilioRecorder(account);
  const numberAccount = deps.line?.account ?? slug;
  const recorder: CallRecorder | undefined =
    channelId !== PLIVO
      ? dialRecorder
      : (await storedPlivoAccount(deps, numberAccount)) === undefined
        ? undefined
        : storedPlivoRecorder({ ...deps, warn }, numberAccount);
  // The same account places the call of a dial-in join.
  const meetings = await storedMeetingDial({
    home,
    slug,
    runtime,
    account,
    ...(dialRecorder === undefined ? {} : { recorder: dialRecorder }),
    document: await storedDocument(home, slug),
  });

  const clock = { now: () => Date.now() };
  const pairing = deps.live?.pairing?.(slug);
  // The channel is opened over this wiring, so the operator's output gets to know it afterwards.
  let channel: Pick<PhoneTwilioChannel, 'forwardNow' | 'activeCalls' | 'refuse' | 'stop'> | undefined;
  // A removal asks the live side for this receptionist's channels: to refuse new calls, then to end them.
  let unhold: (() => void) | undefined;
  const receptionist: ReceptionistRuntime = await openReceptionistRuntime({
    home,
    slug,
    runtime,
    registry,
    settings: deps.settings,
    path: {
      channelId,
      runtimeId: speechRuntime.runtimeId,
      // A runtime that takes the raw stream does not hear a request to stop, so those calls keep a transcript only.
      runtimeAudioRecording:
        (channelId === PHONE_TWILIO_ID || channelId === PLIVO) && speechRuntime.capabilities.audioRecording,
      // The carrier's first question picks the greeting (`answering` below), before the conversation begins.
      answeredBefore: true,
      // A call that came back from a forward nobody answered opens with its own line.
      opening: async (line, mode, contact) => {
        if (mode === 'message_only')
          return forwardFailedLine(
            await receptionist.screening(callOf(contact)),
            await receptionist.books().catch(() => false),
          );
        return raw || speech.greetingMode === 'welcome' ? line : undefined;
      },
      ...(isLive ? { realtime: { costMapping: (speechRuntime as GeminiLiveRuntime).costMapping } } : {}),
      speech: () =>
        phoneSpeechAdapters({ slug, runtime, account: deps.line?.account }, channelId, speechRuntime.runtimeId),
      // The assistant the line names, read per call (PANT-3337, D108); never anything the caller says.
      assistant: async () => {
        const line = await lineNow();
        if (deps.line && line?.target !== slug) throw new Error('the number moved to another receptionist');
        if (line?.assistant) {
          return { defaultAssistant: line.assistant, allowed: JSON.parse(line.allowed) as string[] };
        }
        return readLineAssistant(home, slug);
      },
    },
    ...(recorder === undefined ? {} : { recorder }),
    limits: deps.limits ?? firstNumberLimits,
    clock,
    warn,
    ...(pairing === undefined ? {} : { pairing: pairing.phone }),
    ...(deps.live === undefined ? {} : { live: deps.live, operator: callOutput(speechRuntime, () => channel) }),
  });

  const answers = withLineId(home, receptionist.host);
  return {
    ...phoneWiring({
      settings: {
        publicBaseUrl: () => readInstallSetting(home, PUBLIC_BASE_URL_KEY),
        contactSalt: async () => receptionist.salt,
        screening: (contact) => receptionist.screening(callOf(contact)),
        answering: (contact) => receptionist.answering({ contactId: contact.contactId }),
        books: () => receptionist.books(),
        putThrough: async () => {
          const { ring_seconds, unanswered } = putThroughOf(await storedDocument(home, slug));
          return { ringSeconds: ring_seconds, next: unanswered === 'next' };
        },
      },
      runtime: speechRuntime,
      recording: receptionist.recording,
      greet: speech.greetingMode === 'welcome',
      interruptible: speech.interruptible,
      clock,
      timers: realTimers,
      log: {
        info: (fields, message) => deps.log?.info({ ...fields, receptionist: slug }, message),
        warn: (fields, message) => deps.log?.warn({ ...fields, receptionist: slug }, message),
      },
    }),
    ...(deps.live === undefined ? {} : { reports: phoneReports(deps.live.bus) }),
    ...(pairing === undefined ? {} : { resolveContact: pairing.resolveContact }),
    ...(meetings === undefined ? {} : { meetings }),
    ...(deps.owners === undefined ? {} : { owners: deps.owners }),
    host: {
      ...receptionist.host,
      async begin(init) {
        const call = await answers.begin(init);
        const line = await lineNow().catch(() => undefined);
        if (line) await recordCall(home, line.route).catch((error) => warn(error, 'the last call was not noted'));
        return call;
      },
    },
    // The install desk may give a call on the install line to another receptionist (S13.20).
    deskAnswer: deskCallAnswer(home, slug),
    callAssistant: (contact) => receptionist.assistantFor({ contactId: contact.contactId }),
    // The operator's forwarding test of an old line came back to this number (s11-one-phone).
    forwardTestArrived: async (call) => {
      const file = await openReceptionistFile(home, slug);
      try {
        return await recordForwardArrival(file.store, call);
      } finally {
        await file.close();
      }
    },
    // A new call answered busy is a missed call in Calls, and the operator is told (PANT-3654).
    missed: async ({ ends, ...call }) => {
      const line = ends && (await lineIdOf(home, ends));
      const at = new Date(clock.now()).toISOString();
      const file = await openReceptionistFile(home, slug);
      try {
        const kept = await recordMissedCall(file.store, {
          ...call,
          ...(ends && { ends: { from: ends.from, ...(line === undefined ? {} : { line }) } }),
          kind: 'busy',
          startedAt: at,
          endedAt: at,
          channelId,
        });
        if (kept) deps.live?.missed?.(slug, call.callId);
      } finally {
        await file.close();
      }
    },
    lateCheck: ({ callId, carrierCallId }) => {
      void (async () => {
        const keys = await storedPlivoAccount(deps, numberAccount);
        if (keys === undefined) return;
        await fillNumberCheck(
          {
            home,
            slug,
            numbers: plivoNumbers(keys.authId.reveal(), keys.authToken.reveal()),
            signal: closing.signal,
          },
          callId,
          carrierCallId,
        );
      })().catch((error) => warn(error, 'the phone company’s record of a call was not read'));
    },
    opened: (opened) => {
      channel = opened;
      unhold = deps.live?.hold(slug, opened);
    },
    close: async () => {
      closing.abort();
      unhold?.();
      await receptionist.close();
    },
  };
}
