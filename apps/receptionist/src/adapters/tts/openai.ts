// The `tts.openai` descriptor: speech with OpenAI's models and the operator's own key. Optional: only a
// channel whose service plays finished audio needs it, so setup never asks for it (wizard/plan.ts).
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
import { openaiKeyGuide } from '../provider-guides.js';
import { createOpenAiSpeech } from './ai-sdk-speech.js';
import type { TtsCost, TtsVoice, TtsVoiceList } from './voices.js';

export const TTS_OPENAI_ID = 'tts.openai';

/** The answer that copies the key of the receptionist's OpenAI model instead of asking for one. */
export const REUSE_FIELD = 'reuse_model_account';

/** The default first. */
export const SPEECH_MODELS = ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd'] as const;

/** The voices every one of these models has. The default first. */
export const SPEECH_VOICES = ['alloy', 'ash', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer'] as const;

/**
 * The provider takes 4,096 characters, and the default model 2,000 tokens, which a text in a script
 * with a token or more to a character reaches first. A reply of the engine is 600 characters at most.
 */
export const SPEECH_MAX_CHARS = 2000;

const OPENAI_VOICE_LIST: readonly TtsVoice[] = Object.freeze(SPEECH_VOICES.map((name) => Object.freeze({ name })));

export const OpenAiSpeechSettingsSchema = z.strictObject({
  model: z.enum(SPEECH_MODELS).default(SPEECH_MODELS[0]),
  voice: z.enum(SPEECH_VOICES).default(SPEECH_VOICES[0]),
  instructions: z.string().trim().min(1).max(400).optional(),
});

const STEPS: readonly WizardStep[] = Object.freeze([
  {
    id: 'voice',
    title: 'The voice',
    help: [
      'Only a channel whose service plays finished audio uses this voice. Phone calls and the browser',
      `voice page have their own. ${SPEECH_MODELS[0]} is the default model. What the receptionist says is sent to`,
      'OpenAI, which charges for it.',
    ].join('\n'),
    fields: [
      { name: 'model', label: 'Speech model', kind: 'choice', required: true, choices: [...SPEECH_MODELS] },
      { name: 'voice', label: 'Voice', kind: 'choice', required: true, choices: [...SPEECH_VOICES] },
    ],
  },
  {
    id: 'reuse',
    title: 'OpenAI API key for speech',
    help: 'If this receptionist already uses an OpenAI model, answer yes to copy that key. Otherwise you paste one next.',
    fields: [{ name: REUSE_FIELD, label: 'Copy the OpenAI model key', kind: 'boolean', required: true }],
  },
  {
    id: 'api_key',
    title: 'OpenAI API key',
    help: 'Create a key at https://platform.openai.com/api-keys and paste it here. It is stored in this receptionist’s secrets, never in settings, and is not shown again.',
    fields: [{ name: LLM_KEY_SECRET, label: 'API key', kind: 'secret', required: true }],
    when: (answers) => answers[REUSE_FIELD] === false,
  },
]);

export const openaiSpeech: AdapterDescriptor<'tts'> & TtsVoiceList & TtsCost = Object.freeze({
  descriptorVersion: 1,
  id: TTS_OPENAI_ID,
  capability: 'tts',
  title: 'OpenAI speech',
  summary: 'Speaks replies with an OpenAI voice and your own key, where a channel plays finished audio.',
  firstParty: true,
  settingsVersion: 1,
  usdPerMinute: SPEECH_MINUTE.openai,
  settingsSchema: OpenAiSpeechSettingsSchema,
  secrets: Object.freeze([
    { name: LLM_KEY_SECRET, purpose: 'OpenAI API key used to speak this receptionist’s replies', required: true },
  ]),
  guide: openaiKeyGuide('API_KEY'),
  wizardSteps: STEPS,
  /** The voices every one of these models has; OpenAI documents no short description for them. */
  voices: () => OPENAI_VOICE_LIST,
  async doctor(ctx: DoctorContext): Promise<DoctorFinding[]> {
    if (await ctx.hasSecret(LLM_KEY_SECRET)) return [{ level: 'ok', message: `${TTS_OPENAI_ID}: API key is set` }];
    return [
      {
        level: 'fail',
        message: `${TTS_OPENAI_ID}: no API key is set`,
        fix: `Run \`cardea settings wizard ${ctx.scopeId} tts\` and enter an OpenAI API key, or copy the model's.`,
      },
    ];
  },
  async create(scope: Scope, settings: unknown): Promise<TtsAdapter> {
    const { model, voice, instructions } = OpenAiSpeechSettingsSchema.parse(settings ?? {});
    return createOpenAiSpeech({
      id: TTS_OPENAI_ID,
      model,
      voice,
      ...(instructions === undefined ? {} : { instructions }),
      formats: ['mp3', 'wav'],
      maxChars: SPEECH_MAX_CHARS,
      apiKey: await scope.secrets.get(LLM_KEY_SECRET),
    });
  },
});
