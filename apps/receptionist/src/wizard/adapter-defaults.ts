// What Enter, or a script that says nothing, answers to an adapter's own question (s1-wizard-e2e).
// The engine's wizard field has no default, so the ones this build's adapters need are listed here,
// by adapter id and by the name the adapter gave the field. A field that decides about money (which
// number, whether to buy) has none: it must be answered.
//
// Plain data: the only imports are the adapters' own names and lists (and whether this machine has a
// pinned voice server release).

import { DEFAULT_MAX_CONCURRENT_CALLS } from '../adapters/channel/phone-twilio/settings.js';
import { EMBEDDINGS_MODEL_SUGGESTIONS, EMBEDDINGS_REUSE_FIELD } from '../adapters/embeddings/index.js';
import { MODEL_SUGGESTIONS } from '../adapters/llm/models.js';
import { REUSE_FIELD, SPEECH_MODELS, SPEECH_VOICES, TTS_OPENAI_ID } from '../adapters/tts/openai.js';
import { TTS_XAI_ID, XAI_VOICES } from '../adapters/tts/xai.js';
import { hasPinnedServer } from '../adapters/voice-runtime/livekit/pins.js';
import { LOCAL_SPEECH, LOCAL_SPEECH_DEFAULTS } from '../adapters/voice-runtime/livekit/speech-server.js';

export const ADAPTER_FIELD_DEFAULTS: Readonly<Record<string, Readonly<Record<string, string | boolean>>>> =
  Object.freeze({
    // A person at the terminal is asked when the address calls for it (wizard/calendar-read.ts).
    'calendar.ics-feed': Object.freeze({ allowPrivate: false }),
    'calendar.calcom': Object.freeze({ baseUrl: '', allowPrivate: false }),
    'booking.calcom': Object.freeze({ baseUrl: '', allowPrivate: false }),
    'booking.calendly': Object.freeze({ plan: 'free' }),
    // Blank: a calendar is created for the receptionist at the terminal; meetings are 30 minutes.
    'booking.google': Object.freeze({ calendar: '', slotMinutes: '' }),
    'calendar.caldav': Object.freeze({ allowPrivate: false }),
    'calendar.google': Object.freeze({ calendar: 'primary' }),
    'channel.phone-twilio': Object.freeze({
      // The operator presses a key before a caller is connected, so a voicemail never takes the call.
      whisperAccept: true,
      // Shown in the box, so nobody types the default to be safe (PANT-2746, f42).
      maxConcurrentCalls: String(DEFAULT_MAX_CONCURRENT_CALLS),
      // Incoming calls are checked with the token of the account the number is on.
      same_account_as_number: true,
    }),
    // Each provider's fast, low-cost model: what its model step calls the default.
    'llm.openai': Object.freeze({ model: MODEL_SUGGESTIONS.openai.default }),
    'llm.anthropic': Object.freeze({ model: MODEL_SUGGESTIONS.anthropic.default }),
    'llm.google': Object.freeze({ model: MODEL_SUGGESTIONS.google.default }),
    'llm.openai-compatible': Object.freeze({ model: MODEL_SUGGESTIONS['openai-compatible'].default }),
    'embeddings.google': Object.freeze({
      model: EMBEDDINGS_MODEL_SUGGESTIONS.google.default,
      [EMBEDDINGS_REUSE_FIELD]: false,
    }),
    'embeddings.openai': Object.freeze({
      model: EMBEDDINGS_MODEL_SUGGESTIONS.openai.default,
      [EMBEDDINGS_REUSE_FIELD]: false,
    }),
    'embeddings.openai-compatible': Object.freeze({
      model: EMBEDDINGS_MODEL_SUGGESTIONS['openai-compatible'].default,
      [EMBEDDINGS_REUSE_FIELD]: false,
    }),
    'numbers.signalwire': Object.freeze({ country: 'US' }),
    'channel.phone-signalwire': Object.freeze({ codec: 'PCMU@8000h' }),
    'numbers.telnyx': Object.freeze({ country: 'US' }),
    'channel.phone-telnyx': Object.freeze({ codec: 'PCMU@8000h' }),
    'numbers.bandwidth': Object.freeze({ country: 'US' }),
    'channel.phone-bandwidth': Object.freeze({ codec: 'PCMU@8000h' }),
    'numbers.sinch': Object.freeze({ country: 'US' }),
    'numbers.plivo': Object.freeze({ country: 'US' }),
    'channel.phone-plivo': Object.freeze({ same_account_as_number: true, shared: false }),
    'numbers.twilio': Object.freeze({ country: 'US' }),
    'channel.phone-sip': Object.freeze({ carrier: 'commio', transport: 'udp', forward_mode: 'bridge' }),
    // Copying a key is an explicit yes.
    [TTS_OPENAI_ID]: Object.freeze({
      model: SPEECH_MODELS[0],
      voice: SPEECH_VOICES[0],
      [REUSE_FIELD]: false,
    }),
    [TTS_XAI_ID]: Object.freeze({ voice: XAI_VOICES[0] }),
    // The receptionist greets as the call is answered, and a caller may talk over a reply.
    'voice_runtime.carrier_speech': Object.freeze({ greetingMode: 'welcome', interruptible: true }),
    // Gemini Live: the default model, the character's voice (blank), and the strict speech gate (Q1).
    // Copying the Google model's key is an explicit yes.
    'voice_runtime.gemini_live': Object.freeze({
      model: 'gemini-3.1-flash-live-preview',
      voice: '',
      gate: 'strict',
      reuse_model_account: false,
    }),
    'voice_runtime.xai_live': Object.freeze({
      model: 'grok-voice-3.0',
      voice: XAI_VOICES[0],
      gate: 'strict',
      reuse_voice_account: false,
    }),
    // Browser voice: OpenAI speech with its default voice. Copying the model key is an explicit yes.
    // Where a pinned server release exists (Linux, Windows x64) the download is the default, since a "no" there
    // is refused unless a path is given (PANT-3321); on macOS the path of an installed server is asked.
    'voice_runtime.livekit': Object.freeze({
      stt_provider: 'openai',
      tts_voice: 'alloy',
      reuse_model_for_speech: false,
      fetch_server: hasPinnedServer(),
      // A speech server of your own: the address and names a common free one uses (docs/adapters.md).
      baseUrl: LOCAL_SPEECH_DEFAULTS.baseUrl,
      stt_model: LOCAL_SPEECH_DEFAULTS.sttModel,
      tts_model: LOCAL_SPEECH_DEFAULTS.ttsModel,
      tts_voice_name: LOCAL_SPEECH_DEFAULTS.ttsVoice,
    }),
  });

/** The model on your own computer, whose choice suggests speech on your own computer too (PANT-3460). */
const LOCAL_MODEL = 'llm.openai-compatible';

/**
 * A default that depends on another answer: with a model on your own computer, the browser voice suggests a
 * speech server of your own, so that the audio stays there too (PANT-3460). Undefined: the plain default.
 */
export function suggestedSpeech(
  adapterId: string,
  field: string,
  answers: Readonly<Record<string, unknown>>,
): string | undefined {
  if (adapterId !== 'voice_runtime.livekit' || field !== 'stt_provider') return undefined;
  return answers['adapters.llm'] === LOCAL_MODEL ? LOCAL_SPEECH : undefined;
}

/** Fields never asked as a question of their own: the default stands unless something else sets them. */
export const ADAPTER_SILENT_FIELDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'channel.phone-plivo': Object.freeze(['same_account_as_number']),
  'calendar.ics-feed': Object.freeze(['allowPrivate']),
  'calendar.calcom': Object.freeze(['allowPrivate']),
  'booking.calcom': Object.freeze(['allowPrivate']),
  // Which calendar is chosen from the server's list, once the account is known (wizard/calendar-read.ts).
  'calendar.caldav': Object.freeze(['allowPrivate', 'CALENDAR']),
  // Given in the browser, once the client is known (wizard/calendar-read.ts).
  'calendar.google': Object.freeze(['REFRESH_TOKEN']),
  // Given in the browser after the review, with the calendar created there (wizard/booking-google.ts).
  'booking.google': Object.freeze(['REFRESH_TOKEN']),
});
