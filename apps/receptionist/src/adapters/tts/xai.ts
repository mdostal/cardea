// The `tts.xai` descriptor: speech with xAI's voices (Ara and the others) and the operator's own key
// (PANT-3625). It gives MP3 and WAV, and streams samples as they are made, so a call starts talking sooner.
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
import { xaiKeyGuide } from '../provider-guides.js';
import { createXaiSpeech } from './ai-sdk-speech.js';
import type { TtsCost, TtsVoice, TtsVoiceList } from './voices.js';

export const TTS_XAI_ID = 'tts.xai';

/**
 * The provider's own list (GET /v1/tts/voices, read 2026-12-26), all of them multilingual. xAI describes the
 * first five; for the rest it says only whether the voice is female or male.
 */
const VOICES = {
  Ara: 'Warm, friendly',
  Eve: 'Energetic, upbeat',
  Leo: 'Authoritative, strong',
  Rex: 'Confident, clear',
  Sal: 'Smooth, balanced',
  Altair: 'Male',
  Atlas: 'Male',
  Aurora: 'Female',
  Carina: 'Female',
  Castor: 'Male',
  Celeste: 'Female',
  Cosmo: 'Male',
  Helios: 'Male',
  Helix: 'Male',
  Iris: 'Female',
  Kepler: 'Male',
  Liora: 'Female',
  Lumen: 'Male',
  Luna: 'Female',
  Lux: 'Male',
  Naksh: 'Male',
  Orion: 'Male',
  Perseus: 'Male',
  Rigel: 'Male',
  Sirius: 'Male',
  Ursa: 'Female',
  Zagan: 'Male',
  Zenith: 'Male',
} as const;

/** The default first. */
export const XAI_VOICES = Object.keys(VOICES) as [keyof typeof VOICES, ...(keyof typeof VOICES)[]];

const XAI_VOICE_LIST: readonly TtsVoice[] = Object.freeze(
  XAI_VOICES.map((name) => Object.freeze({ name, description: VOICES[name] })),
);

/** The provider takes 15,000 characters; a reply of the engine is 600 at most, so the others' limit is kept. */
export const XAI_SPEECH_MAX_CHARS = 2000;

export const XaiSpeechSettingsSchema = z.strictObject({
  voice: z.enum(XAI_VOICES).default(XAI_VOICES[0]),
  /** Taken so that a character's speaking style never makes the voice fail. xAI has no setting for one. */
  instructions: z.string().trim().min(1).max(400).optional(),
});

const STEPS: readonly WizardStep[] = Object.freeze([
  {
    id: 'voice',
    title: 'The xAI voice',
    help: [
      'Speaks replies with one of xAI’s voices, as they are made, so a call starts talking sooner.',
      `${XAI_VOICES[0]} is the default. What the receptionist says is sent to xAI, which charges for it.`,
    ].join('\n'),
    fields: [{ name: 'voice', label: 'Voice', kind: 'choice', required: true, choices: [...XAI_VOICES] }],
  },
  {
    id: 'api_key',
    title: 'xAI API key',
    help: 'Create a key at https://console.x.ai and paste it here. It is stored in this receptionist’s secrets, never in settings, and is not shown again.',
    fields: [{ name: LLM_KEY_SECRET, label: 'API key', kind: 'secret', required: true }],
  },
]);

export const xaiSpeech: AdapterDescriptor<'tts'> & TtsVoiceList & TtsCost = Object.freeze({
  descriptorVersion: 1,
  id: TTS_XAI_ID,
  capability: 'tts',
  title: 'xAI speech',
  summary: 'Speaks replies with an xAI voice, such as Ara, and your own key.',
  firstParty: true,
  settingsVersion: 1,
  usdPerMinute: SPEECH_MINUTE.xai,
  settingsSchema: XaiSpeechSettingsSchema,
  secrets: Object.freeze([
    { name: LLM_KEY_SECRET, purpose: 'xAI API key used to speak this receptionist’s replies', required: true },
  ]),
  guide: xaiKeyGuide('API_KEY'),
  wizardSteps: STEPS,
  voices: () => XAI_VOICE_LIST,
  async doctor(ctx: DoctorContext): Promise<DoctorFinding[]> {
    if (await ctx.hasSecret(LLM_KEY_SECRET)) return [{ level: 'ok', message: `${TTS_XAI_ID}: API key is set` }];
    return [
      {
        level: 'fail',
        message: `${TTS_XAI_ID}: no API key is set`,
        fix: `Run \`cardea settings wizard ${ctx.scopeId} tts\` and enter an xAI API key.`,
      },
    ];
  },
  async create(scope: Scope, settings: unknown): Promise<TtsAdapter> {
    const { voice } = XaiSpeechSettingsSchema.parse(settings ?? {});
    return createXaiSpeech({
      id: TTS_XAI_ID,
      voice,
      formats: ['mp3', 'wav'],
      maxChars: XAI_SPEECH_MAX_CHARS,
      apiKey: await scope.secrets.get(LLM_KEY_SECRET),
    });
  },
});
