// The `tts.google` descriptor: speech with Google Gemini TTS models and the operator's own key.
// Includes Google's Fern voice alongside the standard Gemini TTS voice catalog.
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
import { createGoogleSpeech } from './ai-sdk-speech.js';

export const TTS_GOOGLE_ID = 'tts.google';

/** The answer that copies the key of the receptionist's Google model instead of asking for one. */
export const GOOGLE_TTS_REUSE_FIELD = 'reuse_model_account';

/** Supported Google Gemini TTS models. Default first. */
export const GOOGLE_SPEECH_MODELS = ['gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts'] as const;

/**
 * Validated Google TTS / Gemini voice catalog, including Fern. Default first.
 */
export const GOOGLE_SPEECH_VOICES = [
  'Fern',
  'Aoede',
  'Charon',
  'Fenrir',
  'Kore',
  'Puck',
  'Leda',
  'Orus',
  'Zephyr',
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

export const GOOGLE_SPEECH_MAX_CHARS = 2000;

export const GoogleSpeechSettingsSchema = z.strictObject({
  model: z
    .enum(GOOGLE_SPEECH_MODELS, {
      error: () => `model must be one of: ${GOOGLE_SPEECH_MODELS.join(', ')}`,
    })
    .default(GOOGLE_SPEECH_MODELS[0]),
  voice: z
    .enum(GOOGLE_SPEECH_VOICES, {
      error: () =>
        `voice must be one of the supported Google voices (e.g. ${GOOGLE_SPEECH_VOICES.slice(0, 6).join(', ')})`,
    })
    .default(GOOGLE_SPEECH_VOICES[0]),
});

const STEPS: readonly WizardStep[] = Object.freeze([
  {
    id: 'voice',
    title: 'The Google voice',
    help: [
      'Speaks replies with a Google Gemini TTS voice (WAV output).',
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

export const googleSpeech: AdapterDescriptor<'tts'> = Object.freeze({
  descriptorVersion: 1,
  id: TTS_GOOGLE_ID,
  capability: 'tts',
  title: 'Google Gemini speech',
  summary: 'Speaks replies with a Google Gemini voice (including Fern) and your own key.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: GoogleSpeechSettingsSchema,
  secrets: Object.freeze([
    { name: LLM_KEY_SECRET, purpose: 'Google API key used to speak this receptionist’s replies', required: true },
  ]),
  wizardSteps: STEPS,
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
    const { model, voice } = GoogleSpeechSettingsSchema.parse(settings ?? {});
    return createGoogleSpeech({
      id: TTS_GOOGLE_ID,
      model,
      voice,
      formats: ['wav'],
      maxChars: GOOGLE_SPEECH_MAX_CHARS,
      apiKey: await scope.secrets.get(LLM_KEY_SECRET),
    });
  },
});
