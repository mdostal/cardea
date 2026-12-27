// The `tts.deepgram` descriptor (PANT-3533): speech with a Deepgram Aura-2 voice and the same key as
// Deepgram listening. The API was read on 2026-12-25: POST /v1/speak with the voice as `model`, the
// format in the query (always set, since the pages disagree on the defaults), 2,000 characters a request.
// Deepgram has no voice list endpoint and no cloned voices, so the documented voices are listed here.
import type { AdapterDescriptor, Scope, TtsAdapter, WizardStep } from '@cardea/conversation';
import { z } from 'zod';
import { deepgramSpeechGuide } from '../provider-guides.js';
import { DEEPGRAM_KEY_SECRET } from '../stt/deepgram-listener.js';
import { instructionsField, keyDoctor, openId, WHERE_THIS_VOICE_SPEAKS } from './byo-voice.js';
import { createHttpSpeech, type SpeechWant } from './http-speech.js';
import type { TtsVoice, TtsVoiceList } from './voices.js';

export const TTS_DEEPGRAM_ID = 'tts.deepgram';
export const DEEPGRAM_SPEAK_MAX_CHARS = 2000;
export const DEEPGRAM_DEFAULT_VOICE = 'aura-2-thalia-en';

/** Deepgram's own notes on its English Aura-2 voices, from its voice page (read 2026-12-25). */
const NOTED: readonly (readonly [string, string, string])[] = [
  ['amalthea', 'Filipino', 'feminine, young adult; engaging, natural, cheerful'],
  ['andromeda', 'American', 'feminine, adult; casual, expressive, comfortable'],
  ['apollo', 'American', 'masculine, adult; confident, comfortable, casual'],
  ['arcas', 'American', 'masculine, adult; natural, smooth, clear'],
  ['aries', 'American', 'masculine, adult; warm, energetic, caring'],
  ['asteria', 'American', 'feminine, adult; clear, confident, knowledgeable'],
  ['athena', 'American', 'feminine, mature; calm, smooth, professional'],
  ['atlas', 'American', 'masculine, mature; enthusiastic, confident, friendly'],
  ['aurora', 'American', 'feminine, adult; cheerful, expressive, energetic'],
  ['callista', 'American', 'feminine, adult; clear, energetic, professional'],
  ['cora', 'American', 'feminine, adult; smooth, melodic, caring'],
  ['cordelia', 'American', 'feminine, young adult; approachable, warm, polite'],
];

/** The other English Aura-2 voices, by name; the accent where the page gives one. */
const NAMED: readonly (readonly [string, string?])[] = [
  ['delia'],
  ['draco', 'British'],
  ['electra'],
  ['harmonia'],
  ['helena'],
  ['hera'],
  ['hermes'],
  ['hyperion', 'Australian'],
  ['iris'],
  ['janus'],
  ['juno'],
  ['jupiter'],
  ['luna'],
  ['mars'],
  ['minerva'],
  ['neptune'],
  ['odysseus'],
  ['ophelia'],
  ['orion'],
  ['orpheus'],
  ['pandora', 'British'],
  ['phoebe'],
  ['pluto'],
  ['saturn'],
  ['selene'],
  ['thalia'],
  ['theia', 'Australian'],
  ['vesta'],
  ['zeus'],
];

const DEEPGRAM_VOICES: readonly TtsVoice[] = Object.freeze(
  [
    ...NOTED.map(([name, accent, note]) => ({ name, accent, note })),
    ...NAMED.map(([name, accent]) => ({ name, accent, note: undefined })),
  ]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ name, accent, note }) =>
      Object.freeze({
        name: `aura-2-${name}-en`,
        label: name[0]?.toUpperCase() + name.slice(1),
        ...(note === undefined ? {} : { description: note }),
        language: accent === undefined ? 'en' : `en, ${accent}`,
      }),
    ),
);

/** `thalia` is taken as `aura-2-thalia-en`; a full model name is kept as it is. */
export function deepgramModelOf(voice: string): string {
  return /^aura-/.test(voice) ? voice : `aura-2-${voice.toLowerCase()}-en`;
}

export const DeepgramSpeechSettingsSchema = z.strictObject({
  /** A voice such as `aura-2-thalia-en`, or its short name `thalia`; any voice Deepgram offers. */
  voice: openId('voice', 64).default(DEEPGRAM_DEFAULT_VOICE),
  /** Deepgram's voice is its model; a character's model is kept and not sent. */
  model: openId('model', 64).optional(),
  /** Deepgram takes no speaking style; a character's is kept and not sent. */
  instructions: instructionsField,
});

const QUERY: Readonly<Record<SpeechWant, string>> = Object.freeze({
  mp3: 'encoding=mp3',
  wav: 'encoding=linear16&container=wav&sample_rate=24000',
  pcm: 'encoding=linear16&container=none&sample_rate=24000',
});

/** The address of one request. */
export function deepgramSpeakUrl(voice: string, want: SpeechWant): string {
  return `https://api.deepgram.com/v1/speak?model=${encodeURIComponent(deepgramModelOf(voice))}&${QUERY[want]}`;
}

const STEPS: readonly WizardStep[] = Object.freeze([
  {
    id: 'voice',
    title: 'The Deepgram voice',
    help: [
      WHERE_THIS_VOICE_SPEAKS,
      `${DEEPGRAM_DEFAULT_VOICE} is the default; \`cardea character voices\` lists Deepgram’s voices with its notes,`,
      'and any other Aura voice can be typed. What the receptionist says is sent to Deepgram.',
    ].join('\n'),
    fields: [{ name: 'voice', label: 'Voice', kind: 'text', required: false }],
  },
  {
    id: 'api_key',
    title: 'Deepgram API key',
    help: 'The same key Deepgram listening uses. It is stored in this receptionist’s secrets, never in settings, and is not shown again.',
    fields: [{ name: DEEPGRAM_KEY_SECRET, label: 'API key', kind: 'secret', required: true }],
  },
]);

export const deepgramSpeech: AdapterDescriptor<'tts'> & TtsVoiceList = Object.freeze({
  descriptorVersion: 1,
  id: TTS_DEEPGRAM_ID,
  capability: 'tts',
  title: 'Deepgram voice',
  summary: 'Speaks replies with a Deepgram Aura voice: quick to start and low in price, English first.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: DeepgramSpeechSettingsSchema,
  secrets: Object.freeze([
    {
      name: DEEPGRAM_KEY_SECRET,
      purpose: 'Deepgram API key used to speak this receptionist’s replies',
      required: true,
    },
  ]),
  guide: deepgramSpeechGuide,
  wizardSteps: STEPS,
  voices: () => DEEPGRAM_VOICES,
  doctor: keyDoctor(TTS_DEEPGRAM_ID, DEEPGRAM_KEY_SECRET, 'Deepgram'),
  async create(scope: Scope, settings: unknown): Promise<TtsAdapter> {
    const { voice } = DeepgramSpeechSettingsSchema.parse(settings ?? {});
    return createHttpSpeech({
      id: TTS_DEEPGRAM_ID,
      maxChars: DEEPGRAM_SPEAK_MAX_CHARS,
      apiKey: await scope.secrets.get(DEEPGRAM_KEY_SECRET),
      wav: 'provider',
      stream: 'pcm',
      call: (want, text, key) => ({
        url: deepgramSpeakUrl(voice, want),
        headers: { authorization: `Token ${key ?? ''}`, 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      }),
    });
  },
});
