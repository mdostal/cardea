// What the study runs by default, what it costs, and the defaults of a run. Models are listed by the name the route's
// API takes. The list grows by itself: `discovery.ts` adds a model the gateway lists in a family already here.
import type { LlmEntry } from './types.js';

/** US dollars a run may spend on providers before it stops; changed with `--cap`. */
export const DEFAULT_CAP_USD = 25;

/** Separately built memories each model is asked about; the scores are their average. */
export const DEFAULT_SETS = 1;

/** The public list of the gateway's models and prices; no key is needed to read it. */
export const GATEWAY_CATALOG_URL = 'https://ai-gateway.vercel.sh/v1/models';
export const GATEWAY_BASE_URL = 'https://ai-gateway.vercel.sh/v1';
export const XAI_BASE_URL = 'https://api.x.ai/v1';

const native = (route: LlmEntry['route'], ids: string[]): LlmEntry[] => ids.map((id) => ({ id, route }));
const gateway = (ids: string[]): LlmEntry[] =>
  ids.map((id) => {
    const [vendor, name] = id.split('/') as [string, string];
    return { id: name, route: 'gateway', vendor };
  });

/** The language models tested on 16 December 2026, which every run starts from. */
export const DEFAULT_LLM: readonly LlmEntry[] = Object.freeze([
  ...native('google', [
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.6-flash',
    'gemini-3.7-flash',
    'gemini-3.8-flash',
    'gemini-4-hydrogen',
    'gemini-4-neon',
    'gemini-4-carbon',
    'gemini-4-argon',
  ]),
  ...native('anthropic', ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2']),
  ...native('xai', ['grok-4.3', 'grok-4.7', 'grok-4.20-0309-non-reasoning']),
  ...gateway([
    'openai/gpt-6.1-terra',
    'openai/gpt-6-luna',
    'openai/gpt-5.6-luna',
    'openai/gpt-5.4-mini',
    'openai/gpt-oss-120b',
    'openai/gpt-oss-20b',
    'google/gemini-3.8-flash',
    'spacexai/grok-4.3',
    'spacexai/grok-4.7',
    'spacexai/grok-4.20-non-reasoning',
    'alibaba/qwen4-35b-a3b',
    'alibaba/qwen3.8-flash',
    'zai/glm-5.3-flash',
    'deepseek/deepseek-v4.1-flash',
    'moonshotai/kimi-k2.6',
    'meta/llama-4-scout',
    'meta/muse-ember-1.1',
    'mistral/mistral-small',
    'amazon/nova-lite',
    'minimax/minimax-m3.1-flash',
    'nvidia/nemotron-3.5-lightning',
  ]),
]);

export const DEFAULT_STT: readonly string[] = Object.freeze([
  'openai/whisper-1',
  'openai/gpt-transcribe',
  'openai/gpt-4o-mini-transcribe',
  'openai/gpt-4o-transcribe',
  'elevenlabs/scribe-v2',
  'assemblyai/universal-2',
  'assemblyai/stt-3.7',
  'mistral/voxtral-mini-transcribe-3',
  'mistral/voxtral-small-transcribe-3',
  'microsoft/mai-transcribe-2.5',
  'google/gemini-transcribe-1',
  'google/gemini-3.5-transcribe',
  'fish-audio/transcribe-1',
  'fish-audio/transcribe-2-pro',
  'inworld/inworld-stt-1',
  'spacexai/grok-stt',
]);

export interface TtsEntry {
  id: string;
  voice?: string;
}

export const DEFAULT_TTS: readonly TtsEntry[] = Object.freeze([
  { id: 'elevenlabs/eleven-flash-v2.5' },
  { id: 'elevenlabs/eleven-v4-turbo' },
  { id: 'elevenlabs/eleven-v3-conversational' },
  { id: 'elevenlabs/eleven-v4' },
  { id: 'openai/tts-1' },
  { id: 'openai/tts-1-hd' },
  { id: 'google/gemini-3.8-flash-tts' },
  { id: 'google/gemini-3.8-flash-lite-tts' },
  { id: 'fish-audio/s2.1-pro' },
  { id: 'fish-audio/s3-pro' },
  { id: 'inworld/inworld-tts-2-flash', voice: 'Ashley' },
  { id: 'inworld/inworld-tts-2', voice: 'Ashley' },
  { id: 'microsoft/mai-voice-2.1-flash' },
  { id: 'microsoft/mai-voice-2.1' },
  { id: 'assemblyai/tts-1.1' },
  { id: 'spacexai/grok-tts' },
]);

/** The transcriber that reads every voice's lines back, and the voices that speak the caller test clips. */
export const READER_STT = 'openai/gpt-transcribe';
export const CLIP_VOICES: readonly { id: string; voice?: string; tag: string }[] = Object.freeze([
  { id: 'elevenlabs/eleven-flash-v2.5', tag: 'el' },
  { id: 'openai/tts-1', voice: 'onyx', tag: 'oa' },
  { id: 'microsoft/mai-voice-2.1-flash', tag: 'ms' },
]);

export const DEFAULT_REALTIME: readonly string[] = Object.freeze([
  'openai/gpt-realtime-2.1',
  'openai/gpt-realtime-2',
  'openai/gpt-realtime-mini',
  'google/gemini-live-1',
  'google/gemini-3.8-live',
  'google/gemini-live-duplex-1',
  'elevenlabs/eleven-realtime-v1-mini',
  'elevenlabs/eleven-realtime-v1-max',
  'spacexai/grok-voice-3.0',
  'openai/gpt-live-1.1',
]);

/**
 * The two fixed judges that regrade every answer, so that no model grades itself: one on the provider's own API and
 * one through the gateway. Names are the API's. The same judges read the speech facts and the voice read-back.
 */
export const JUDGE_A = { provider: 'anthropic', model: 'claude-opus-5-5', usdPerMTok: [4, 20] } as const;
export const JUDGE_B = { provider: 'gateway', model: 'openai/gpt-6.1-terra', usdPerMTok: [1, 5] } as const;

/**
 * US dollars per million tokens in and out assumed for a model with no known price: what the plan estimates with and
 * what the spend meter charges, so that the cap still holds when the gateway's price list cannot be read.
 */
export const ASSUMED_PRICE: readonly [number, number] = Object.freeze([3, 15] as const);

/**
 * List prices (US dollars per million tokens in and out) for models the gateway's catalog does not list under the
 * name the route uses, checked on 16 December 2026. The catalog wins when it has the model.
 */
export const PRICE_FALLBACK: Readonly<Record<string, readonly [number, number]>> = Object.freeze({
  'gemini-3.5-flash': [1.5, 9],
  'gemini-3.5-flash-lite': [0.3, 2.5],
  'gemini-3.6-flash': [0.75, 3.75],
  'gemini-3.7-flash': [0.75, 3.75],
  'gemini-3.8-flash': [0.75, 3.75],
  'gemini-4-hydrogen': [1.5, 7.5],
  'gemini-4-neon': [3, 15],
  'gemini-4-carbon': [4, 20],
  'gemini-4-argon': [4, 20],
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-sonnet-5-5': [2, 10],
  'claude-opus-5-5': [4, 20],
  'claude-fable-5-2': [8, 40],
  'grok-4.3': [1.25, 2.5],
  'grok-4.7': [2, 6],
  'grok-4.20-0309-non-reasoning': [1.25, 2.5],
});

/** The gateway's owner prefix for each route's own API, to find a model in the catalog. */
export const CATALOG_VENDOR: Readonly<Record<string, string>> = Object.freeze({
  anthropic: 'anthropic',
  google: 'google',
  openai: 'openai',
  xai: 'spacexai',
});

/**
 * What one question or card update costs in tokens, measured on 16 December 2026, for an estimate before a run:
 * a reply carries the caller's card and the conversation, a card update the call it rewrites the card from.
 */
export const TOKENS = Object.freeze({
  reply: { input: 6900, output: 90 },
  card: { input: 1600, output: 400 },
  judge: { input: 420, output: 20 },
  /** Replies and card updates in one set: 100 questions, 200 calls. */
  repliesPerSet: 100,
  cardsPerSet: 200,
});

/** Seconds of audio in the test: 90 caller clips and 15 voice lines. */
export const SPEECH_TEST = Object.freeze({ clips: 90, clipSeconds: 6, lines: 15, lineChars: 60, callers: 30 });

/** What a model costs when neither the catalog nor an earlier run has its price, so the estimate stays an upper guess. */
export const UNKNOWN_PRICE: readonly [number, number] = Object.freeze([3, 15]);
export const UNKNOWN_STT_PER_MIN = 0.01;
export const UNKNOWN_TTS_PER_KCHAR = 0.2;
export const UNKNOWN_REALTIME_PER_MIN = 0.3;

/** The owner prefix of the gateway for models Cardea calls on the provider's own API, and the route that calls them. */
export const NATIVE_ROUTE_OF_OWNER: Readonly<Record<string, 'anthropic' | 'google' | 'xai'>> = Object.freeze({
  anthropic: 'anthropic',
  google: 'google',
  spacexai: 'xai',
});
