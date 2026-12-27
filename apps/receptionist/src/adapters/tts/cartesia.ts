// The `tts.cartesia` descriptor (PANT-3533): speech with a Cartesia voice, cloned ones included, and the
// operator's own key. The API was read on 2026-12-25: POST /tts/bytes with a Bearer key and the required
// `Cartesia-Version` header, the format in `output_format`, and GET /voices for the account's voices.
import type { AdapterDescriptor, Scope, TtsAdapter, WizardStep } from '@cardea/conversation';
import { z } from 'zod';
import { CARTESIA_VERSION, cartesiaGuide } from '../provider-guides.js';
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

export const TTS_CARTESIA_ID = 'tts.cartesia';
export const CARTESIA_KEY_SECRET = 'CARTESIA_API_KEY';
const API = 'https://api.cartesia.ai';
export const CARTESIA_DEFAULT_MODEL = 'sonic-3.6';

/**
 * Cartesia's pages name no limit on one request that we could confirm; a reply of the engine is 600
 * characters at most, and a longer text is spoken in parts of this size.
 */
export const CARTESIA_MAX_CHARS = 2000;

export const CartesiaSettingsSchema = z.strictObject({
  /** A voice id from the voice list or Cartesia’s library; any id the account can use. */
  voice: openId('voice', 64),
  model: openId('model', 64).default(CARTESIA_DEFAULT_MODEL),
  /** The language of the text, as Cartesia names it (`en`, `de`); left out, Cartesia uses its default. */
  language: z
    .string()
    .trim()
    .regex(/^[a-z]{2}$/, 'language must be two letters such as en')
    .optional(),
  /** Cartesia takes no written speaking style; a character's is kept and not sent. */
  instructions: instructionsField,
});

const OUTPUT: Readonly<Record<SpeechWant, Record<string, unknown>>> = Object.freeze({
  mp3: { container: 'mp3', sample_rate: 44_100, bit_rate: 128_000 },
  wav: { container: 'wav', encoding: 'pcm_s16le', sample_rate: 24_000 },
  pcm: { container: 'raw', encoding: 'pcm_s16le', sample_rate: 24_000 },
});

/** The body of one request. */
export function cartesiaBody(
  settings: { voice: string; model: string; language?: string | undefined },
  want: SpeechWant,
  text: string,
): string {
  return JSON.stringify({
    model_id: settings.model,
    transcript: text,
    voice: settings.voice,
    output_format: OUTPUT[want],
    ...(settings.language === undefined ? {} : { language: settings.language }),
  });
}

const STEPS: readonly WizardStep[] = Object.freeze([
  {
    id: 'voice',
    title: 'The Cartesia voice',
    help: [
      WHERE_THIS_VOICE_SPEAKS,
      'Type the voice id: `cardea character voices` lists the voices of your account, cloned ones included, once',
      `the key is saved. ${CARTESIA_DEFAULT_MODEL} is the default model. What the receptionist says is sent to Cartesia.`,
    ].join('\n'),
    fields: [
      { name: 'voice', label: 'Voice id', kind: 'text', required: true },
      { name: 'model', label: 'Model', kind: 'text', required: false },
      { name: 'language', label: 'Language (two letters, optional)', kind: 'text', required: false },
    ],
  },
  {
    id: 'api_key',
    title: 'Cartesia API key',
    help: 'It is stored in this receptionist’s secrets, never in settings, and is not shown again.',
    fields: [{ name: CARTESIA_KEY_SECRET, label: 'API key', kind: 'secret', required: true }],
  },
]);

/** One voice of `GET /voices`. */
export function cartesiaVoice(raw: unknown): RawVoice {
  const accents = items(field(raw, 'accents'));
  return {
    id: field(raw, 'id'),
    label: field(raw, 'name'),
    description: field(raw, 'description') ?? field(raw, 'tagline'),
    language: field(accents[0], 'locale') ?? field(accents[0], 'accent') ?? field(raw, 'language'),
    tags: [field(raw, 'gender'), field(raw, 'is_owner') === true ? 'yours' : undefined],
    preview: field(raw, 'preview_file_url'),
  };
}

export const cartesiaSpeech: AdapterDescriptor<'tts'> & TtsVoiceList = Object.freeze({
  descriptorVersion: 1,
  id: TTS_CARTESIA_ID,
  capability: 'tts',
  title: 'Cartesia voice',
  summary: 'Speaks replies with a Cartesia voice of your account, cloned ones included: quick to start.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: CartesiaSettingsSchema,
  secrets: Object.freeze([
    {
      name: CARTESIA_KEY_SECRET,
      purpose: 'Cartesia API key used to speak this receptionist’s replies',
      required: true,
    },
  ]),
  guide: cartesiaGuide,
  wizardSteps: STEPS,
  /** Cartesia voices are ids of a library and an account; there is no fixed list to document. */
  voices: (): readonly TtsVoice[] => [],
  /** The account's own voices first, then Cartesia's library, at most `ACCOUNT_VOICES_CAP` in all. */
  async accountVoices(scope: Scope, _settings: unknown, signal: AbortSignal) {
    const key = await scope.secrets.get(CARTESIA_KEY_SECRET);
    if (key === undefined) throw new Error('no Cartesia key is set');
    const headers = { authorization: `Bearer ${key.reveal()}`, 'cartesia-version': CARTESIA_VERSION };
    const list = (owner: boolean) =>
      getJson(
        `${API}/voices?limit=${ACCOUNT_VOICES_CAP}${owner ? '&is_owner=true' : ''}&expand[]=preview_file_url`,
        headers,
        signal,
      ).then((body) => items(field(body, 'data')));
    const own = (await list(true)).map((raw) => ({ ...cartesiaVoice(raw), tags: [field(raw, 'gender'), 'yours'] }));
    const library = own.length >= ACCOUNT_VOICES_CAP ? [] : (await list(false)).map(cartesiaVoice);
    return voicesFrom([...own, ...library]);
  },
  doctor: keyDoctor(TTS_CARTESIA_ID, CARTESIA_KEY_SECRET, 'Cartesia'),
  async create(scope: Scope, settings: unknown): Promise<TtsAdapter> {
    const parsed = CartesiaSettingsSchema.parse(settings ?? {});
    return createHttpSpeech({
      id: TTS_CARTESIA_ID,
      maxChars: CARTESIA_MAX_CHARS,
      apiKey: await scope.secrets.get(CARTESIA_KEY_SECRET),
      wav: 'provider',
      stream: 'pcm',
      call: (want, text, key) => ({
        url: `${API}/tts/bytes`,
        headers: {
          authorization: `Bearer ${key ?? ''}`,
          'cartesia-version': CARTESIA_VERSION,
          'content-type': 'application/json',
        },
        body: cartesiaBody(parsed, want, text),
      }),
    });
  },
});
