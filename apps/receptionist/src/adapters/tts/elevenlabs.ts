// The `tts.elevenlabs` descriptor (PANT-3533): speech with an ElevenLabs voice, cloned ones included, and
// the operator's own key. The API was read on 2026-12-25: POST /v1/text-to-speech/{voice_id}, its
// `/stream` twin, the `xi-api-key` header, `output_format` in the query, and GET /v2/voices for the
// account's voices.
import type { AdapterDescriptor, Scope, TtsAdapter, WizardStep } from '@cardea/conversation';
import { z } from 'zod';
import { elevenlabsGuide } from '../provider-guides.js';
import { instructionsField, keyDoctor, openId, WHERE_THIS_VOICE_SPEAKS } from './byo-voice.js';
import { createHttpSpeech, type SpeechWant } from './http-speech.js';
import {
  ACCOUNT_VOICES_CAP,
  field,
  getJson,
  items,
  type RawVoice,
  type TtsVoice,
  type TtsVoiceList,
  voicesFrom,
} from './voices.js';

export const TTS_ELEVENLABS_ID = 'tts.elevenlabs';
export const ELEVENLABS_KEY_SECRET = 'ELEVENLABS_API_KEY';
const API = 'https://api.elevenlabs.io';

/** Flash v2.5: low latency, many languages, the lower price. */
export const ELEVENLABS_DEFAULT_MODEL = 'eleven_flash_v2_5';

/** The characters one request may carry, per model, as ElevenLabs lists them. */
const MODEL_MAX_CHARS: Readonly<Record<string, number>> = Object.freeze({
  eleven_v4: 100_000,
  eleven_flash_v2_5: 40_000,
  eleven_flash_v2: 30_000,
  eleven_multilingual_v2: 10_000,
  eleven_v3: 5_000,
});
/** A model this list does not know gets the smallest limit any of them has. */
const UNKNOWN_MODEL_MAX_CHARS = 5_000;

export const ElevenLabsSettingsSchema = z.strictObject({
  /** A voice id from the voice list or the ElevenLabs voice library; any id the account can use. */
  voice: openId('voice', 64),
  model: openId('model', 64).default(ELEVENLABS_DEFAULT_MODEL),
  /** ElevenLabs takes no speaking style; a character's is kept and not sent. */
  instructions: instructionsField,
});

const OUTPUT: Readonly<Record<Exclude<SpeechWant, 'wav'>, string>> = Object.freeze({
  mp3: 'mp3_44100_128',
  pcm: 'pcm_24000',
});

const STEPS: readonly WizardStep[] = Object.freeze([
  {
    id: 'voice',
    title: 'The ElevenLabs voice',
    help: [
      WHERE_THIS_VOICE_SPEAKS,
      'Type the voice id: `cardea character voices` lists the voices of your account, cloned ones included, once',
      `the key is saved. ${ELEVENLABS_DEFAULT_MODEL} is the default model. What the receptionist says is sent to ElevenLabs.`,
    ].join('\n'),
    fields: [
      { name: 'voice', label: 'Voice id', kind: 'text', required: true },
      { name: 'model', label: 'Model', kind: 'text', required: false },
    ],
  },
  {
    id: 'api_key',
    title: 'ElevenLabs API key',
    help: 'It is stored in this receptionist’s secrets, never in settings, and is not shown again.',
    fields: [{ name: ELEVENLABS_KEY_SECRET, label: 'API key', kind: 'secret', required: true }],
  },
]);

/** One voice of `GET /v2/voices`. `labels` are the provider's own words such as accent, age and use. */
export function elevenlabsVoice(raw: unknown): RawVoice {
  const labels = field(raw, 'labels');
  const labelWords =
    typeof labels === 'object' && labels !== null ? Object.values(labels).filter((v) => typeof v === 'string') : [];
  const languages = items(field(raw, 'verified_languages'));
  return {
    id: field(raw, 'voice_id'),
    label: field(raw, 'name'),
    description: field(raw, 'description'),
    language: field(languages[0], 'locale') ?? field(languages[0], 'language'),
    tags: [field(raw, 'category'), ...labelWords],
    preview: field(raw, 'preview_url'),
  };
}

export const elevenlabsSpeech: AdapterDescriptor<'tts'> & TtsVoiceList = Object.freeze({
  descriptorVersion: 1,
  id: TTS_ELEVENLABS_ID,
  capability: 'tts',
  title: 'ElevenLabs voice',
  summary: 'Speaks replies with an ElevenLabs voice of your account, cloned ones included, and your own key.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: ElevenLabsSettingsSchema,
  secrets: Object.freeze([
    {
      name: ELEVENLABS_KEY_SECRET,
      purpose: 'ElevenLabs API key used to speak this receptionist’s replies',
      required: true,
    },
  ]),
  guide: elevenlabsGuide,
  wizardSteps: STEPS,
  /** ElevenLabs voices are ids of an account; there is no fixed list to document. */
  voices: (): readonly TtsVoice[] => [],
  async accountVoices(scope: Scope, _settings: unknown, signal: AbortSignal) {
    const key = await scope.secrets.get(ELEVENLABS_KEY_SECRET);
    if (key === undefined) throw new Error('no ElevenLabs key is set');
    const body = await getJson(
      `${API}/v2/voices?page_size=${ACCOUNT_VOICES_CAP}`,
      { 'xi-api-key': key.reveal() },
      signal,
    );
    return voicesFrom(items(field(body, 'voices')).map(elevenlabsVoice));
  },
  doctor: keyDoctor(TTS_ELEVENLABS_ID, ELEVENLABS_KEY_SECRET, 'ElevenLabs'),
  async create(scope: Scope, settings: unknown): Promise<TtsAdapter> {
    const { voice, model } = ElevenLabsSettingsSchema.parse(settings ?? {});
    return createHttpSpeech({
      id: TTS_ELEVENLABS_ID,
      maxChars: MODEL_MAX_CHARS[model] ?? UNKNOWN_MODEL_MAX_CHARS,
      apiKey: await scope.secrets.get(ELEVENLABS_KEY_SECRET),
      // ElevenLabs gives raw samples at 24 kHz only on the streaming path; Cardea wraps them as WAV.
      wav: 'from_pcm',
      stream: 'pcm',
      call: (want, text, key) => ({
        url: elevenlabsUrl(voice, want),
        headers: { 'xi-api-key': key ?? '', 'content-type': 'application/json' },
        body: JSON.stringify({ text, model_id: model }),
      }),
    });
  },
});

/** The address of one request: raw samples come from the streaming path, MP3 from the plain one. */
export function elevenlabsUrl(voice: string, want: SpeechWant): string {
  const path = `${API}/v1/text-to-speech/${encodeURIComponent(voice)}`;
  if (want === 'mp3') return `${path}?output_format=${OUTPUT.mp3}`;
  return `${path}/stream?output_format=${OUTPUT.pcm}`;
}
