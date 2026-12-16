// The phone channel over stored settings and stored secrets (s1-wizard-e2e, D16, D45): what
// `PhoneSettingsPort` was written for. The composition root builds this for one receptionist when
// the resolver creates its `channel.phone-twilio`; nothing is read from a config file or the
// environment. The public address is the install setting, the contact salt and the screening rules
// are the receptionist's own, the speech runtime is the one its settings name, and the recording
// default is its stored choice.
import { type ConversationLimits, firstNumberLimits, type Registry } from '@cardea/conversation';
import { PHONE_TWILIO_ID, type PhoneTwilioChannel } from '../adapters/channel/phone-twilio/adapter.js';
import type { PhoneTwilioWiring } from '../adapters/channel/phone-twilio/descriptor.js';
import type { PhoneCallReports } from '../adapters/channel/phone-twilio/handlers.js';
import type { CallOwners } from '../adapters/channel/phone-twilio/owners.js';
import { CarrierSpeechSettingsSchema } from '../adapters/voice-runtime/carrier-speech/descriptor.js';
import {
  CARRIER_SPEECH_RUNTIME_ID,
  type CarrierSpeechRuntime,
} from '../adapters/voice-runtime/carrier-speech/runtime.js';
import type { RelayTimers } from '../adapters/voice-runtime/carrier-speech/session.js';
import type { HomeRuntime } from '../core/adapters.js';
import type { LiveSide } from '../core/live-side.js';
import {
  openReceptionistRuntime,
  type ReceptionistRuntime,
  type StoredSettingsAccess,
} from '../core/receptionist-runtime.js';
import { type ConversationEventBus, forwardReports, runtimeEventSink } from '../events/index.js';
import type { HomePath } from '../home/resolve.js';
import type { Logger } from '../log/logger.js';
import type { CallRecorder } from '../recording/host.js';
import { createTwilioRecorder } from '../recording/twilio-recorder.js';
import type { SettingsDocument } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { openReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import { openSystemStore } from '../store/system-store.js';
import { callOutput } from '../takeover/service.js';
import { recordForwardArrival } from './existing-numbers.js';
import { storedMeetingDial, storedTwilioAccount } from './meeting-dial.js';
import { forwardFailedLine, phoneWiring } from './wiring.js';

/** The install setting that holds the address the carrier reaches Cardea at. */
export const PUBLIC_BASE_URL_KEY = 'public_base_url';

const realTimers: RelayTimers = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

export interface StoredPhoneDeps {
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

/** The carrier's recorder over a receptionist's stored account; undefined when its numbers are on no carrier that records. */
export async function storedRecorder(
  deps: Pick<StoredPhoneDeps, 'slug' | 'runtime' | 'registry'>,
): Promise<CallRecorder | undefined> {
  const account = await storedTwilioAccount(deps.slug, deps.runtime, deps.registry);
  return account === undefined ? undefined : createTwilioRecorder(account);
}

/**
 * Everything one receptionist's phone channel needs besides its own settings and its own secret,
 * with the conversation host it runs on. Fails, naming the fix, when the receptionist's settings
 * do not name the carrier-speech runtime.
 */
export async function storedPhoneWiring(deps: StoredPhoneDeps): Promise<PhoneTwilioWiring> {
  const { home, slug, runtime, registry } = deps;
  const channelId = (await runtime.choose(slug, 'channel'))?.adapterId ?? PHONE_TWILIO_ID;
  const voice = await runtime.resolver.get(slug, 'voice_runtime');
  if (!voice.ok || voice.adapterId !== CARRIER_SPEECH_RUNTIME_ID) {
    throw new Error(
      `${PHONE_TWILIO_ID}: phone calls need the ${CARRIER_SPEECH_RUNTIME_ID} runtime; run cardea settings adapter ${slug} voice_runtime ${CARRIER_SPEECH_RUNTIME_ID}.`,
    );
  }
  const speechRuntime = voice.instance as CarrierSpeechRuntime;
  const speech = CarrierSpeechSettingsSchema.parse((await runtime.choose(slug, 'voice_runtime'))?.settings ?? {});

  const warn = (error: unknown, message: string): void => {
    deps.log?.warn({ err: error, receptionist: slug }, message);
  };

  // The carrier records the call under the operator's own account, with the account the number is on.
  const account = await storedTwilioAccount(slug, runtime, registry);
  const recorder = account === undefined ? undefined : createTwilioRecorder(account);
  // The same account places the call of a dial-in join.
  const meetings = await storedMeetingDial({
    home,
    slug,
    runtime,
    account,
    ...(recorder === undefined ? {} : { recorder }),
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
      runtimeId: CARRIER_SPEECH_RUNTIME_ID,
      runtimeAudioRecording: channelId === PHONE_TWILIO_ID && speechRuntime.capabilities.audioRecording,
      // A call that came back from a forward nobody answered opens with its own line.
      opening: async (line, mode) => {
        if (mode === 'message_only') return forwardFailedLine(await receptionist.screening());
        return speech.greetingMode === 'welcome' ? line : undefined;
      },
    },
    ...(recorder === undefined ? {} : { recorder }),
    limits: deps.limits ?? firstNumberLimits,
    clock,
    warn,
    ...(pairing === undefined ? {} : { pairing: pairing.phone }),
    ...(deps.live === undefined ? {} : { live: deps.live, operator: callOutput(speechRuntime, () => channel) }),
  });

  return {
    ...phoneWiring({
      settings: {
        publicBaseUrl: () => readInstallSetting(home, PUBLIC_BASE_URL_KEY),
        contactSalt: async () => receptionist.salt,
        screening: () => receptionist.screening(),
      },
      runtime: speechRuntime,
      recording: receptionist.recording,
      greet: speech.greetingMode === 'welcome',
      interruptible: speech.interruptible,
      clock,
      timers: realTimers,
      log: { warn: (fields, message) => deps.log?.warn({ ...fields, receptionist: slug }, message) },
    }),
    ...(deps.live === undefined ? {} : { reports: phoneReports(deps.live.bus) }),
    ...(pairing === undefined ? {} : { resolveContact: pairing.resolveContact }),
    ...(meetings === undefined ? {} : { meetings }),
    ...(deps.owners === undefined ? {} : { owners: deps.owners }),
    host: receptionist.host,
    // The operator's forwarding test of an old line came back to this number (s11-one-phone).
    forwardTestArrived: async (call) => {
      const file = await openReceptionistFile(home, slug);
      try {
        return await recordForwardArrival(file.store, call);
      } finally {
        await file.close();
      }
    },
    opened: (opened) => {
      channel = opened;
      unhold = deps.live?.hold(slug, opened);
    },
    close: async () => {
      unhold?.();
      await receptionist.close();
    },
  };
}
