// How the answers of an adapter's own wizard steps become its stored settings (s1-wizard-e2e).
// Most adapters ask exactly their settings, and their answers are stored as they are. A few ask
// in the operator's words and store something else: the model step offers a list and "other", the
// phone step asks whether to reuse the carrier token, the number step holds what the staged
// actions need. Each of those has an entry here; an adapter without one keeps the plain rule, and
// an answer with nowhere to go is still refused (fail closed).
//
// This is application data about this build's adapters. The engine's descriptor is unchanged.
import type { Answers } from '@cardea/conversation';
import {
  BOOKING_GOOGLE_ACCOUNT_FIELD,
  BOOKING_GOOGLE_CALENDAR_FIELD,
  BOOKING_GOOGLE_CLIENT_FIELD,
  BOOKING_GOOGLE_ID,
  BOOKING_GOOGLE_SLOT_FIELD,
  slotMinutesProblem,
} from '../adapters/booking/google/index.js';
import { routing } from '../adapters/channel/phone-plivo/descriptor.js';
import { PHONE_SIP_ID, SipSettingsSchema, splitList } from '../adapters/channel/phone-sip/descriptor.js';
import { SAME_ACCOUNT_FIELD } from '../adapters/channel/phone-twilio/descriptor.js';
import {
  EMBEDDINGS_REUSE_FIELD,
  type EmbeddingsProviderId,
  embeddingsModelFromAnswers,
} from '../adapters/embeddings/index.js';
import { LLM_KEY_SECRET, modelFromAnswers } from '../adapters/llm/descriptor-common.js';
import { NUMBERS_TWILIO_ID, TWILIO_SECRET_NAMES } from '../adapters/numbers/twilio/descriptor.js';
import { googleStt } from '../adapters/stt/google.js';
import { TTS_CARTESIA_ID } from '../adapters/tts/cartesia.js';
import { TTS_DEEPGRAM_ID } from '../adapters/tts/deepgram.js';
import { TTS_ELEVENLABS_ID } from '../adapters/tts/elevenlabs.js';
import { GOOGLE_TTS_REUSE_FIELD, TTS_GOOGLE_ID } from '../adapters/tts/google.js';
import { REUSE_FIELD, TTS_OPENAI_ID } from '../adapters/tts/openai.js';
import { TTS_OPENAI_COMPATIBLE_ID } from '../adapters/tts/openai-compatible.js';
import { TTS_XAI_ID } from '../adapters/tts/xai.js';
import { GEMINI_LIVE_REUSE_FIELD } from '../adapters/voice-runtime/gemini-live/descriptor.js';
import { GEMINI_LIVE_RUNTIME_ID } from '../adapters/voice-runtime/gemini-live/runtime.js';
import { SPEECH_KEY_SECRET } from '../adapters/voice-runtime/livekit/descriptor.js';
import { LIVEKIT_RUNTIME_ID } from '../adapters/voice-runtime/livekit/runtime.js';
import { LOCAL_SPEECH } from '../adapters/voice-runtime/livekit/speech-server.js';
import { XAI_LIVE_REUSE_FIELD, XAI_LIVE_RUNTIME_ID } from '../adapters/voice-runtime/xai-live/descriptor.js';

/** The answers key of the key an OpenAI model was given. */
const OPENAI_MODEL_KEY = `llm.openai.${LLM_KEY_SECRET}`;

export type TranslatedSettings =
  | {
      ok: true;
      settings: Record<string, unknown>;
      /**
       * Protected values this adapter takes from another adapter's answers: its own name, and the answers
       * key of the value. An optional one is left out when that value was not given.
       */
      copies?: readonly { name: string; from: string; optional?: boolean }[];
    }
  | { ok: false; reason: string };

/** Turns one adapter's own answers (non-secret, under the names it gave them) into its settings. */
export type AdapterAnswers = (own: Answers) => TranslatedSettings;

const filled = (value: Answers[string]): boolean => value !== undefined && value !== '';

const llm: AdapterAnswers = (own) => {
  const model = modelFromAnswers(own);
  if (model === undefined) return { ok: false, reason: 'no model was chosen.' };
  return { ok: true, settings: { model, ...(filled(own.baseUrl) ? { baseUrl: own.baseUrl } : {}) } };
};

const phoneTwilio: AdapterAnswers = (own) => {
  if (own[SAME_ACCOUNT_FIELD] !== true) {
    return {
      ok: false,
      reason: `${SAME_ACCOUNT_FIELD} must be yes in this version: incoming calls are checked with the Auth Token of the Twilio account the number is on.`,
    };
  }
  const calls = typeof own.maxConcurrentCalls === 'string' ? own.maxConcurrentCalls.trim() : '';
  return {
    ok: true,
    settings: {
      ...(typeof own.whisperAccept === 'boolean' ? { whisperAccept: own.whisperAccept } : {}),
      ...(calls === '' ? {} : { maxConcurrentCalls: Number(calls) }),
    },
    copies: [{ name: 'AUTH_TOKEN', from: `${NUMBERS_TWILIO_ID}.${TWILIO_SECRET_NAMES.authToken}` }],
  };
};

/** The number itself is found or bought after the receptionist exists (wizard/actions.ts); only the country is a setting. */
const numbersTwilio: AdapterAnswers = (own) => ({
  ok: true,
  settings:
    typeof own.country === 'string' && own.country.trim() !== '' ? { country: own.country.trim().toUpperCase() } : {},
});

/**
 * The local voice runtime asks in the operator's words: the speech provider and voice, whether to copy
 * the OpenAI model key, and the pinned download or an installed server's path. Fetching the pinned
 * server is left to `cardea talk --voice` and doctor; the setting records only an installed path.
 */
const livekit: AdapterAnswers = (own) => {
  const provider = typeof own.stt_provider === 'string' ? own.stt_provider : 'openai';
  const path = typeof own.serverBinary === 'string' && own.serverBinary !== '' ? own.serverBinary : null;
  if (provider === LOCAL_SPEECH) {
    // A speech server of your own (PANT-3460): its address and names; no OpenAI key is copied or asked.
    const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
    return {
      ok: true,
      settings: {
        stt: { provider, model: text(own.stt_model) },
        tts: { provider, model: text(own.tts_model), voice: text(own.tts_voice_name) },
        speechServer: { baseUrl: text(own.baseUrl) },
        serverBinary: path,
      },
    };
  }
  const voice = typeof own.tts_voice === 'string' && own.tts_voice !== '' ? { voice: own.tts_voice } : {};
  return {
    ok: true,
    settings: { stt: { provider }, tts: { provider, ...voice }, serverBinary: path },
    ...(own.reuse_model_for_speech === true ? { copies: [{ name: SPEECH_KEY_SECRET, from: OPENAI_MODEL_KEY }] } : {}),
  };
};

/** The speech adapter asks whether to copy the model's key, which is not a setting. */
const openaiSpeech: AdapterAnswers = ({ [REUSE_FIELD]: reuse, ...settings }) => ({
  ok: true,
  settings,
  ...(reuse === true ? { copies: [{ name: LLM_KEY_SECRET, from: OPENAI_MODEL_KEY }] } : {}),
});

const GOOGLE_MODEL_KEY = `llm.google.${LLM_KEY_SECRET}`;

/** Google's voice and Google's listening ask whether to copy the key of the Google model. */
const googleSpeech: AdapterAnswers = ({ [GOOGLE_TTS_REUSE_FIELD]: reuse, ...settings }) => ({
  ok: true,
  settings,
  ...(reuse === true ? { copies: [{ name: LLM_KEY_SECRET, from: GOOGLE_MODEL_KEY }] } : {}),
});

/** The bring-your-own voices (PANT-3533) ask their settings; a blank optional answer leaves the default. */
const filledOnly: AdapterAnswers = (own) => ({
  ok: true,
  settings: Object.fromEntries(Object.entries(own).filter(([, value]) => filled(value))),
});

/** Gemini Live asks whether to copy the Google model's key, and leaves a blank voice to the character. */
const geminiLive: AdapterAnswers = ({ [GEMINI_LIVE_REUSE_FIELD]: reuse, ...own }) => ({
  ok: true,
  settings: Object.fromEntries(Object.entries(own).filter(([, value]) => filled(value))),
  ...(reuse === true ? { copies: [{ name: LLM_KEY_SECRET, from: GOOGLE_MODEL_KEY }] } : {}),
});

/** xAI's live voice asks whether to copy the xAI voice's key. */
const xaiLive: AdapterAnswers = ({ [XAI_LIVE_REUSE_FIELD]: reuse, ...own }) => ({
  ok: true,
  settings: Object.fromEntries(Object.entries(own).filter(([, value]) => filled(value))),
  ...(reuse === true ? { copies: [{ name: LLM_KEY_SECRET, from: `${TTS_XAI_ID}.${LLM_KEY_SECRET}` }] } : {}),
});

const embeddings =
  (providerId: EmbeddingsProviderId): AdapterAnswers =>
  (own) => {
    const model = embeddingsModelFromAnswers(own);
    if (model === undefined) return { ok: false, reason: 'no embedding model was chosen.' };
    const reuse = own[EMBEDDINGS_REUSE_FIELD] === true;
    return {
      ok: true,
      settings: { model, ...(filled(own.baseUrl) ? { baseUrl: own.baseUrl } : {}) },
      ...(reuse ? { copies: [{ name: LLM_KEY_SECRET, from: `llm.${providerId}.${LLM_KEY_SECRET}` }] } : {}),
    };
  };

/**
 * Google booking: the meeting length is typed as text, and a calendar left blank is created at the
 * terminal after the review (wizard/booking-google.ts). A script names the calendar it books on.
 */
const bookingGoogle: AdapterAnswers = (own) => {
  const calendar = String(own[BOOKING_GOOGLE_CALENDAR_FIELD] ?? '').trim();
  if (calendar === '') {
    return {
      ok: false,
      reason: `no calendar was given: run cardea settings wizard <slug> booking at a terminal to create one, or give ${BOOKING_GOOGLE_ID}.${BOOKING_GOOGLE_CALENDAR_FIELD}.`,
    };
  }
  const slotProblem = slotMinutesProblem(own[BOOKING_GOOGLE_SLOT_FIELD]);
  if (slotProblem !== undefined) return { ok: false, reason: `${BOOKING_GOOGLE_SLOT_FIELD} ${slotProblem}` };
  const slot = String(own[BOOKING_GOOGLE_SLOT_FIELD] ?? '').trim();
  // Stored in lower case, as every address Cardea compares (D69's plus address is made from it).
  const account = String(own[BOOKING_GOOGLE_ACCOUNT_FIELD] ?? '')
    .trim()
    .toLowerCase();
  return {
    ok: true,
    settings: {
      clientId: own[BOOKING_GOOGLE_CLIENT_FIELD],
      calendar,
      ...(slot === '' ? {} : { slotMinutes: Number(slot) }),
      ...(account === '' ? {} : { account }),
    },
  };
};

/** An adapter that asks nothing and stores no settings. */
const noSettings: AdapterAnswers = () => ({ ok: true, settings: {} });

/** The SIP trunk step asks the numbers as one line of text; the stored settings hold them as a list. */
const phoneSip: AdapterAnswers = (own) => {
  const parsed = SipSettingsSchema.safeParse({
    carrier: own.carrier,
    trunkHost: own.trunk_host,
    numbers: splitList(typeof own.numbers === 'string' ? own.numbers : undefined),
    transport: own.transport,
    ...(own.forward_mode === undefined ? {} : { forwardMode: own.forward_mode }),
  });
  if (!parsed.success) return { ok: false, reason: 'Check the SIP trunk host and numbers (+E.164, comma separated).' };
  return { ok: true, settings: parsed.data };
};

export const ADAPTER_ANSWERS: Readonly<Record<string, AdapterAnswers>> = Object.freeze({
  'llm.openai': llm,
  'llm.anthropic': llm,
  'llm.google': llm,
  'llm.openai-compatible': llm,
  'embeddings.google': embeddings('google'),
  'embeddings.openai': embeddings('openai'),
  'embeddings.openai-compatible': embeddings('openai-compatible'),
  'numbers.signalwire': numbersTwilio,
  'channel.phone-signalwire': (own) => ({ ok: true, settings: { codec: own.codec } }),
  'numbers.telnyx': numbersTwilio,
  'channel.phone-telnyx': (own) => ({ ok: true, settings: { codec: own.codec } }),
  'numbers.bandwidth': numbersTwilio,
  // The callback password is derived from the numbers step's client secret.
  'channel.phone-bandwidth': (own) => ({
    ok: true,
    settings: { codec: own.codec },
    copies: [{ name: 'CLIENT_SECRET', from: 'numbers.bandwidth.CLIENT_SECRET' }],
  }),
  'numbers.sinch': numbersTwilio,
  'channel.phone-sinch': (_own) => ({ ok: true, settings: {} }),
  'numbers.plivo': numbersTwilio,
  'channel.phone-plivo': (own) => {
    const parsed = routing(own);
    if (!parsed.success || own[SAME_ACCOUNT_FIELD] !== true)
      return { ok: false, reason: 'Check Plivo routing and confirm use of the number account token.' };
    return {
      ok: true,
      settings: parsed.data,
      copies: [
        { name: 'AUTH_TOKEN', from: 'numbers.plivo.AUTH_TOKEN' },
        // The Deepgram key asked by stt.deepgram also gives the line its default voice (PANT-2932).
        { name: 'DEEPGRAM_API_KEY', from: 'stt.deepgram.DEEPGRAM_API_KEY', optional: true },
      ],
    };
  },
  'channel.phone-twilio': phoneTwilio,
  'numbers.sip-trunk': noSettings,
  [PHONE_SIP_ID]: phoneSip,
  [NUMBERS_TWILIO_ID]: numbersTwilio,
  [LIVEKIT_RUNTIME_ID]: livekit,
  [GEMINI_LIVE_RUNTIME_ID]: geminiLive,
  [XAI_LIVE_RUNTIME_ID]: xaiLive,
  [TTS_OPENAI_ID]: openaiSpeech,
  [TTS_GOOGLE_ID]: googleSpeech,
  [googleStt.id]: googleSpeech,
  [TTS_ELEVENLABS_ID]: filledOnly,
  [TTS_DEEPGRAM_ID]: filledOnly,
  [TTS_CARTESIA_ID]: filledOnly,
  [TTS_OPENAI_COMPATIBLE_ID]: filledOnly,
  [TTS_XAI_ID]: (settings) => ({ ok: true, settings }),
  [BOOKING_GOOGLE_ID]: bookingGoogle,
});
