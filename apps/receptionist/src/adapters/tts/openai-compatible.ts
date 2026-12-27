// The `tts.openai-compatible` descriptor (PANT-3533): any speech server that speaks the OpenAI audio API
// (POST {address}/audio/speech), on this computer or elsewhere: Speaches, Kokoro-FastAPI, a hosted
// service, or OpenAI itself. An address, a model, a voice and an optional key; the address follows the
// same rules as `llm.openai-compatible`: https anywhere, plain http only on this computer.
import type {
  AdapterDescriptor,
  DoctorContext,
  DoctorFinding,
  Scope,
  TtsAdapter,
  WizardStep,
} from '@cardea/conversation';
import { z } from 'zod';
import { baseUrlCheck, baseUrlSchema } from '../llm/openai-compatible.js';
import { instructionsField, openId, WHERE_THIS_VOICE_SPEAKS } from './byo-voice.js';
import { createHttpSpeech } from './http-speech.js';
import { field, getJson, items, type RawVoice, type TtsVoice, type TtsVoiceList, voicesFrom } from './voices.js';

export const TTS_OPENAI_COMPATIBLE_ID = 'tts.openai-compatible';

/** The optional key of a speech server; the same name the LiveKit runtime's own speech server uses. */
export const SPEECH_SERVER_KEY_SECRET = 'SPEECH_SERVER_KEY';

/** The OpenAI audio API takes 4,096 characters a request. */
export const SPEECH_SERVER_MAX_CHARS = 4096;

/** Speaches on this computer, as its own guide sets it up. */
export const SPEECH_SERVER_EXAMPLE = {
  baseUrl: 'http://localhost:8000/v1',
  model: 'speaches-ai/Kokoro-82M-v1.0-ONNX',
  voice: 'af_heart',
} as const;

export const SpeechServerSettingsSchema = z.strictObject({
  baseUrl: baseUrlSchema,
  model: openId('model', 200),
  voice: openId('voice', 64),
  /** Sent as `instructions` when set; a server that does not take it ignores or refuses it. */
  instructions: instructionsField,
});
export type SpeechServerSettings = z.infer<typeof SpeechServerSettingsSchema>;

/** The address with no trailing slash, so `/audio/speech` joins it once. */
const joined = (baseUrl: string, path: string): string => `${baseUrl.replace(/\/+$/, '')}${path}`;

const STEPS: readonly WizardStep[] = Object.freeze([
  {
    id: 'server',
    title: 'Your speech server',
    help: [
      WHERE_THIS_VOICE_SPEAKS,
      'Type the address of a server that speaks the OpenAI audio API, its model and a voice. For Speaches on this',
      `computer: ${SPEECH_SERVER_EXAMPLE.baseUrl}, ${SPEECH_SERVER_EXAMPLE.model}, ${SPEECH_SERVER_EXAMPLE.voice}.`,
      'A server on another computer needs an address that starts with https. A server on this computer keeps',
      'what the receptionist says here; any other gets it.',
    ].join('\n'),
    fields: [
      { name: 'baseUrl', label: 'Address of the speech server', kind: 'text', required: true },
      { name: 'model', label: 'Model', kind: 'text', required: true },
      { name: 'voice', label: 'Voice', kind: 'text', required: true },
    ],
    check: (answers) => baseUrlCheck(answers.baseUrl, 'Type the address of the speech server.'),
  },
  {
    id: 'api_key',
    title: 'Key of the speech server (optional)',
    help: 'Most servers on your own computer need none: leave it empty. It is stored in this receptionist’s secrets, never in settings, and is not shown again.',
    fields: [{ name: SPEECH_SERVER_KEY_SECRET, label: 'API key', kind: 'secret', required: false }],
  },
]);

/** One voice of `GET {address}/audio/voices`: Speaches and Kokoro-FastAPI give objects, some servers names. */
export function speechServerVoice(raw: unknown): RawVoice {
  if (typeof raw === 'string') return { id: raw };
  return {
    id: field(raw, 'id') ?? field(raw, 'name'),
    label: field(raw, 'name'),
    language: field(raw, 'language'),
    tags: [field(raw, 'gender')],
  };
}

const authOf = (key: string | undefined): Record<string, string> =>
  key === undefined ? {} : { authorization: `Bearer ${key}` };

export const openaiCompatibleSpeech: AdapterDescriptor<'tts'> & TtsVoiceList = Object.freeze({
  descriptorVersion: 1,
  id: TTS_OPENAI_COMPATIBLE_ID,
  capability: 'tts',
  title: 'Speech server (OpenAI audio API)',
  summary: 'Speaks replies with any server that speaks the OpenAI audio API: one on this computer, or hosted.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: SpeechServerSettingsSchema,
  secrets: Object.freeze([
    { name: SPEECH_SERVER_KEY_SECRET, purpose: 'Key of the speech server, when it asks for one', required: false },
  ]),
  wizardSteps: STEPS,
  /** A server's voices are its own; there is no fixed list to document. */
  voices: (): readonly TtsVoice[] => [],
  async accountVoices(scope: Scope, settings: unknown, signal: AbortSignal) {
    const { baseUrl } = z.object({ baseUrl: baseUrlSchema }).parse(settings ?? {});
    const key = (await scope.secrets.get(SPEECH_SERVER_KEY_SECRET))?.reveal();
    const body = await getJson(joined(baseUrl, '/audio/voices'), authOf(key), signal);
    return voicesFrom(items(Array.isArray(body) ? body : field(body, 'voices')).map(speechServerVoice));
  },
  async doctor(ctx: DoctorContext): Promise<DoctorFinding[]> {
    const keyed = await ctx.hasSecret(SPEECH_SERVER_KEY_SECRET);
    return [
      {
        level: 'ok',
        message: `${TTS_OPENAI_COMPATIBLE_ID}: ${keyed ? 'a key is set' : 'no key is set, which most servers on this computer do not need'}`,
      },
    ];
  },
  async create(scope: Scope, settings: unknown): Promise<TtsAdapter> {
    const { baseUrl, model, voice, instructions } = SpeechServerSettingsSchema.parse(settings ?? {});
    return createHttpSpeech({
      id: TTS_OPENAI_COMPATIBLE_ID,
      maxChars: SPEECH_SERVER_MAX_CHARS,
      apiKey: await scope.secrets.get(SPEECH_SERVER_KEY_SECRET),
      keyOptional: true,
      ...(instructions === undefined ? {} : { instructions }),
      wav: 'provider',
      // Servers differ in the rate of raw `pcm`; a WAV stream says its rate, and Cardea resamples it.
      stream: 'wav',
      call: (want, text, key, style) => ({
        url: joined(baseUrl, '/audio/speech'),
        headers: { ...authOf(key), 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          voice,
          input: text,
          response_format: want,
          ...(style === undefined ? {} : { instructions: style }),
        }),
      }),
    });
  },
});
