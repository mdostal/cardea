// What the phone channel reads from stored settings (s1-phone-twilio). The settings model
// (f5-settings-model) is not on `dev` yet, so the channel reaches settings only through
// `PhoneSettingsPort` below: three reads, no write. The development launcher implements it over a
// config file and the environment; the wizard story implements it over the settings documents.
import type { Clock, ContactRef } from '@cardea/conversation';
import type { PhoneTwilioWiring } from '../adapters/channel/phone-twilio/descriptor.js';
import type { PutThrough } from '../adapters/channel/phone-twilio/handlers.js';
import type { CarrierSpeechRuntime } from '../adapters/voice-runtime/carrier-speech/runtime.js';
import type { RelayLog, RelayTimers } from '../adapters/voice-runtime/carrier-speech/session.js';
import type { HostRecording } from '../recording/host.js';
import { renderGreeting } from '../screening/config.js';
import type { ScreeningSetup } from '../screening/index.js';
import { forwardTargetsFrom } from './forward-targets.js';

/** The slice of the settings model the phone channel uses. */
export interface PhoneSettingsPort {
  /** The install setting `public_base_url`: the https address the carrier reaches Cardea at. */
  publicBaseUrl(): Promise<string | undefined>;
  /** The receptionist's contact-id salt. */
  contactSalt(): Promise<string>;
  /**
   * The receptionist's screening setup: the greeting, and the forward targets with their numbers. With the
   * caller, it is the setup of the assistant that answers this call (PANT-3386).
   */
  screening(contact?: ContactRef): Promise<ScreeningSetup>;
  /**
   * The same setup as a new call is answered, with the greeting picked for it (PANT-3657). Asked once for a call, by
   * the desk that answers it; absent, `screening` gives the greeting.
   */
  answering?(contact: ContactRef): Promise<ScreeningSetup>;
  /** How long one phone rings and whether the next is tried when nobody answers (PANT-3738). */
  putThrough?(): Promise<PutThrough>;
  /** Whether a caller nobody could be reached for can be offered a time as well as a message (PANT-3738). */
  books?(): Promise<boolean>;
}

export interface PhoneWiringDeps<R = CarrierSpeechRuntime> {
  settings: PhoneSettingsPort;
  /** Carrier speech; on the Plivo path also a runtime that takes the raw stream (PANT-2921). */
  runtime: R;
  /** Whether the carrier speaks the greeting as it answers; off, the caller speaks first. */
  greet?: boolean;
  language?: string;
  interruptible?: boolean;
  clock: Clock;
  timers: RelayTimers;
  log?: RelayLog;
  /** The receptionist's recording (s1-recording-minimum): puts the announcement into the greeting. */
  recording?: Pick<HostRecording, 'announcement' | 'announced' | 'leaving'>;
}

/** What the caller hears when the operator could not be reached and the call returns to take a message. */
export function forwardFailedLine(setup: ScreeningSetup, books = false): string {
  const sorry = `Sorry, ${setup.receptionistName} could not take your call just now.`;
  return books
    ? `${sorry} I can find a time for you to talk, or take a message. Which would you like?`
    : `${sorry} I can take a message instead. What would you like me to pass on?`;
}

/** The same when no phone was rung at all: the account had no call left to ring one with (PANT-4256). */
export function noLineLine(books = false): string {
  const sorry = 'Sorry, I cannot put you through right now, because our phone line is full.';
  return books
    ? `${sorry} I can find a time for you to talk, or take a message. Which would you like?`
    : `${sorry} I can take a message instead. What would you like me to pass on?`;
}

/** Builds the channel's wiring from the settings port: forward targets and spoken lines are read per call. */
export function phoneWiring<R = CarrierSpeechRuntime>(
  deps: PhoneWiringDeps<R>,
): Omit<PhoneTwilioWiring, 'runtime'> & { runtime: R } {
  const { settings, recording: recordingHooks } = deps;
  const { putThrough } = settings;
  return {
    publicBaseUrl: () => settings.publicBaseUrl(),
    contactSalt: () => settings.contactSalt(),
    forwardTargets: forwardTargetsFrom(() => settings.screening()),
    ...(putThrough === undefined ? {} : { putThrough }),
    async openingLine(mode, contact, why) {
      if (mode === 'message_only') {
        const books = await settings.books?.().catch(() => false);
        return why === 'no_line' ? noLineLine(books) : forwardFailedLine(await settings.screening(contact), books);
      }
      // Picked also when the runtime says it later: the conversation then finds this call's pick.
      const setup =
        contact === undefined || settings.answering === undefined
          ? await settings.screening(contact)
          : await settings.answering(contact);
      return deps.greet === false ? undefined : renderGreeting(setup.greeting, setup.receptionistName);
    },
    ...(recordingHooks === undefined
      ? {}
      : {
          recordingAnnouncement: (channelSessionRef: string, greeting: string | undefined, contact?: ContactRef) =>
            recordingHooks.announcement({
              channelSessionRef,
              greeting,
              names: async () => {
                const { receptionistName, assistantName } = await settings.screening(contact);
                return [receptionistName, assistantName];
              },
            }),
          recordingAnnounced: (channelSessionRef: string, heard?: boolean) =>
            recordingHooks.announced(channelSessionRef, heard),
          recordingLeaves: (channelSessionRef: string) => recordingHooks.leaving(channelSessionRef),
        }),
    runtime: deps.runtime,
    clock: deps.clock,
    timers: deps.timers,
    ...(deps.language === undefined ? {} : { language: deps.language }),
    ...(deps.interruptible === undefined ? {} : { interruptible: deps.interruptible }),
    ...(deps.log === undefined ? {} : { log: deps.log }),
  };
}
