// The `tts.google` descriptor: speech with Google Gemini TTS models and the operator's own key.
// Defaults to Google's documented prebuilt voices (Kore first) and current Gemini TTS models, while
// keeping both model and voice open as settings so newer provider models or voices work without a code change.
import type {
  AdapterDescriptor,
  DoctorContext,
  DoctorFinding,
  Scope,
  TtsAdapter,
  WizardStep,
} from '@cardea/conversation';
import { z } from 'zod';
import { LLM_KEY_SECRET } from '../llm/descriptor-common.js';
import { SPEECH_MINUTE } from '../prices.js';
import { googleKeyGuide } from '../provider-guides.js';
import { createGoogleSpeech } from './ai-sdk-speech.js';
import type { TtsCost, TtsVoice, TtsVoiceList } from './voices.js';

export const TTS_GOOGLE_ID = 'tts.google';

/** The answer that copies the key of the receptionist's Google model instead of asking for one. */
export const GOOGLE_TTS_REUSE_FIELD = 'reuse_model_account';

/** Documented Google Gemini TTS models, current models first. Kept open as a setting (D56). */
export const GOOGLE_SPEECH_MODELS = [
  'gemini-3.8-flash-tts',
  'gemini-3.8-flash-lite-tts',
  'gemini-2.5-flash-preview-tts',
  'gemini-2.5-pro-preview-tts',
] as const;

/**
 * Documented Google Gemini TTS prebuilt voices (30 star-named voices, Kore default first).
 * Voice is kept open as a setting so any voice name the provider accepts can be configured.
 */
export const GOOGLE_SPEECH_VOICES = [
  'Kore',
  'Zephyr',
  'Puck',
  'Charon',
  'Fenrir',
  'Leda',
  'Orus',
  'Aoede',
  'Callirrhoe',
  'Autonoe',
  'Enceladus',
  'Iapetus',
  'Umbriel',
  'Algieba',
  'Despina',
  'Erinome',
  'Algenib',
  'Rasalgethi',
  'Laomedeia',
  'Achernar',
  'Alnilam',
  'Schedar',
  'Gacrux',
  'Pulcherrima',
  'Achird',
  'Zubenelgenubi',
  'Vindemiatrix',
  'Sadachbia',
  'Sadaltager',
  'Sulafat',
] as const;

/** How Google describes each prebuilt voice, in its own one-word notes. */
export const GOOGLE_SPEECH_VOICE_STYLES: Readonly<Record<(typeof GOOGLE_SPEECH_VOICES)[number], string>> =
  Object.freeze({
    Kore: 'Firm',
    Zephyr: 'Bright',
    Puck: 'Upbeat',
    Charon: 'Informative',
    Fenrir: 'Excitable',
    Leda: 'Youthful',
    Orus: 'Firm',
    Aoede: 'Breezy',
    Callirrhoe: 'Easy-going',
    Autonoe: 'Bright',
    Enceladus: 'Breathy',
    Iapetus: 'Clear',
    Umbriel: 'Easy-going',
    Algieba: 'Smooth',
    Despina: 'Smooth',
    Erinome: 'Clear',
    Algenib: 'Gravelly',
    Rasalgethi: 'Informative',
    Laomedeia: 'Upbeat',
    Achernar: 'Soft',
    Alnilam: 'Firm',
    Schedar: 'Even',
    Gacrux: 'Mature',
    Pulcherrima: 'Forward',
    Achird: 'Friendly',
    Zubenelgenubi: 'Casual',
    Vindemiatrix: 'Gentle',
    Sadachbia: 'Lively',
    Sadaltager: 'Knowledgeable',
    Sulafat: 'Warm',
  });

const GOOGLE_VOICE_LIST: readonly TtsVoice[] = Object.freeze(
  GOOGLE_SPEECH_VOICES.map((name) => Object.freeze({ name, description: GOOGLE_SPEECH_VOICE_STYLES[name] })),
);

export const GOOGLE_SPEECH_MAX_CHARS = 2000;

const SINGLE_LINE_ID = /^[^\p{Cc}]+$/u;

export const GoogleSpeechSettingsSchema = z.strictObject({
  model: z
    .string()
    .trim()
    .min(1, 'model must not be empty')
    .max(128, 'model must be at most 128 characters')
    .regex(SINGLE_LINE_ID, 'model must be a single line')
    .default(GOOGLE_SPEECH_MODELS[0]),
  voice: z
    .string()
    .trim()
    .min(1, 'voice must not be empty')
    .max(64, 'voice must be at most 64 characters')
    .regex(SINGLE_LINE_ID, 'voice must be a single line')
    .default(GOOGLE_SPEECH_VOICES[0]),
  instructions: z.string().trim().min(1).max(400).optional(),
});

const STEPS: readonly WizardStep[] = Object.freeze([
  {
    id: 'voice',
    title: 'The Google voice',
    help: [
      'Speaks replies with a Google Gemini TTS voice (WAV output only).',
      'Channels that play WAV audio use it, and so do Plivo phone calls, which get it as 8 kHz phone audio; Twilio calls and MP3-only channels use their own voice runtime or an MP3-capable TTS adapter.',
      `${GOOGLE_SPEECH_MODELS[0]} is the default model and ${GOOGLE_SPEECH_VOICES[0]} is the default voice.`,
      'What the receptionist says is sent to Google, which charges for it.',
    ].join('\n'),
    fields: [
      { name: 'model', label: 'Speech model', kind: 'choice', required: true, choices: [...GOOGLE_SPEECH_MODELS] },
      { name: 'voice', label: 'Voice', kind: 'choice', required: true, choices: [...GOOGLE_SPEECH_VOICES] },
    ],
  },
  {
    id: 'reuse',
    title: 'Google API key for speech',
    help: 'If this receptionist already uses a Google Gemini model, answer yes to copy that key. Otherwise you paste one next.',
    fields: [{ name: GOOGLE_TTS_REUSE_FIELD, label: 'Copy the Google model key', kind: 'boolean', required: true }],
  },
  {
    id: 'api_key',
    title: 'Google API key',
    help: 'Create a key at https://aistudio.google.com/apikey and paste it here. It is stored in this receptionist’s secrets, never in settings, and is not shown again.',
    fields: [{ name: LLM_KEY_SECRET, label: 'API key', kind: 'secret', required: true }],
    when: (answers) => answers[GOOGLE_TTS_REUSE_FIELD] === false,
  },
]);

export const googleSpeech: AdapterDescriptor<'tts'> & TtsVoiceList & TtsCost = Object.freeze({
  descriptorVersion: 1,
  id: TTS_GOOGLE_ID,
  capability: 'tts',
  title: 'Google Gemini speech',
  summary: 'Speaks replies with a Google Gemini voice (WAV output) and your own key.',
  firstParty: true,
  settingsVersion: 1,
  usdPerMinute: SPEECH_MINUTE.google,
  settingsSchema: GoogleSpeechSettingsSchema,
  secrets: Object.freeze([
    { name: LLM_KEY_SECRET, purpose: 'Google API key used to speak this receptionist’s replies', required: true },
  ]),
  guide: googleKeyGuide('API_KEY'),
  wizardSteps: STEPS,
  /** Google's 30 documented prebuilt voices with its notes on each (PANT-2918). */
  voices: () => GOOGLE_VOICE_LIST,
  async doctor(ctx: DoctorContext): Promise<DoctorFinding[]> {
    if (await ctx.hasSecret(LLM_KEY_SECRET)) return [{ level: 'ok', message: `${TTS_GOOGLE_ID}: API key is set` }];
    return [
      {
        level: 'fail',
        message: `${TTS_GOOGLE_ID}: no API key is set`,
        fix: `Run \`cardea settings wizard ${ctx.scopeId} tts\` and enter a Google API key, or copy the model's.`,
      },
    ];
  },
  async create(scope: Scope, settings: unknown): Promise<TtsAdapter> {
    const { model, voice, instructions } = GoogleSpeechSettingsSchema.parse(settings ?? {});
    return createGoogleSpeech({
      id: TTS_GOOGLE_ID,
      model,
      voice,
      ...(instructions === undefined ? {} : { instructions }),
      formats: ['wav'],
      maxChars: GOOGLE_SPEECH_MAX_CHARS,
      apiKey: await scope.secrets.get(LLM_KEY_SECRET),
    });
  },
});
