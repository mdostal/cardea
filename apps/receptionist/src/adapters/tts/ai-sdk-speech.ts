// The speech wrapper around the Vercel AI SDK (D29). The rest of the application sees only the
// engine's `TtsAdapter`. Checked at build time against the pinned packages (ai 7.1.5):
//   @ai-sdk/openai 4.0.134  `POST /v1/audio/speech` with `response_format`; gives mp3 and wav itself
//   @ai-sdk/google 4.0.139  gives wav or raw samples, never mp3; asked for mp3 it returns wav with a
//                           warning. An adapter over it would need an encoder, so there is none yet
//   @ai-sdk/anthropic, @ai-sdk/openai-compatible  no speech
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import {
  type Secret,
  type SpeechAudio,
  type SpeechFormat,
  type SpeechRequest,
  speechFormatOf,
  type TtsAdapter,
  TtsError,
  type TtsErrorKind,
} from '@cardea/conversation';
import { APICallError, generateSpeech, NoSpeechGeneratedError, type SpeechModel } from 'ai';
import { keptFetch } from '../kept-fetch.js';
import { classifySdkError } from '../llm/ai-sdk.js';
import type { LlmFailure } from '../llm/errors.js';
import { googleSpeechSamples } from './google-stream.js';
import { withSecondTry } from './second-try.js';
import { xaiSpeechFile, xaiSpeechSamples } from './xai-stream.js';

/** How long to wait before each further attempt; their number is the number of retries. */
export const SPEECH_RETRY_DELAYS_MS: readonly number[] = Object.freeze([250, 1000]);

/** Asks the provider once for the whole audio of a request; throws what the provider or the network said. */
type Ask = (req: SpeechRequest, instructions: string | undefined, signal: AbortSignal) => Promise<Uint8Array>;

export interface OpenAiSpeechOptions {
  id: string;
  model: string;
  voice: string;
  /** Optional speaking style prompt (operator-controlled, capped and delimited). */
  instructions?: string;
  formats: readonly SpeechFormat[];
  maxChars: number;
  apiKey: Secret | undefined;
  /** Replaces the global `fetch`; tests pass a stub so nothing reaches the network. */
  fetchImpl?: typeof fetch;
  retryDelaysMs?: readonly number[];
}

const MESSAGES: Readonly<Record<TtsErrorKind, string>> = Object.freeze({
  empty_text: 'there is no text to speak',
  too_long: 'the text is longer than one call may be',
  unsupported_format: 'this voice does not give that audio format',
  cancelled: 'the call was cancelled',
  timeout: 'the provider did not answer in time',
  rate_limit: 'the provider is rate limiting this key',
  auth: 'no API key is set, or the provider rejected it',
  unavailable: 'the provider could not be reached or is unavailable',
  refused: 'the provider refused the request; check the model and the voice',
  invalid_output: 'the provider did not answer with audio in the format asked for',
});

/** Worth asking again: the same request may well succeed a moment later. */
const RETRIED: ReadonlySet<TtsErrorKind> = new Set(['rate_limit', 'unavailable']);

function kindOf(failure: LlmFailure): TtsErrorKind {
  switch (failure.type) {
    case 'http':
      if (failure.status === 401 || failure.status === 403) return 'auth';
      if (failure.status === 429) return 'rate_limit';
      return failure.status === 408 || failure.status >= 500 ? 'unavailable' : 'refused';
    case 'network':
      return 'unavailable';
    case 'aborted':
      return 'cancelled';
    case 'no_key':
      return 'auth';
    default:
      return failure.type;
  }
}

/** Waits `ms`, or less when `signal` ends the call first. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
    if (signal.aborted) done();
  });
}

/** The one request of a voice the SDK has. */
function throughSdk(model: SpeechModel, voice: string): Ask {
  return async ({ text, format }, instructions, abortSignal) => {
    const result = await generateSpeech({
      model,
      text,
      voice,
      ...(instructions === undefined ? {} : { instructions }),
      outputFormat: format,
      abortSignal,
      // The SDK's own retries wait for seconds and cannot be told which failures are worth one.
      maxRetries: 0,
    });
    return result.audio.uint8Array;
  };
}

function createSpeechAdapter(
  opts: Omit<OpenAiSpeechOptions, 'model'>,
  build: (apiKey: string, fetchImpl?: typeof fetch) => Ask,
  samples?: (apiKey: string, req: Omit<SpeechRequest, 'format'>, signal: AbortSignal) => AsyncIterable<Uint8Array>,
): TtsAdapter {
  const { id, formats, maxChars } = opts;
  const delays = opts.retryDelaysMs ?? SPEECH_RETRY_DELAYS_MS;
  // Without a key the provider would fall back to its environment variable; Cardea's keys come from the wizard only.
  const ask: Ask | undefined = opts.apiKey && build(opts.apiKey.reveal(), opts.fetchImpl);
  const failed = (kind: TtsErrorKind) => new TtsError(kind, `${id}: ${MESSAGES[kind]}`);

  /** One request. Says why it gave no audio instead of throwing. */
  async function attempt(
    once: Ask,
    req: SpeechRequest,
    deadline: AbortSignal,
    abortSignal: AbortSignal,
  ): Promise<SpeechAudio | TtsErrorKind> {
    const { format } = req;
    try {
      const audio = await once(req, req.instructions ?? opts.instructions, abortSignal);
      if (req.signal.aborted) return 'cancelled';
      return speechFormatOf(audio) === format ? { audio, format } : 'invalid_output';
    } catch (error) {
      if (NoSpeechGeneratedError.isInstance(error)) return 'invalid_output';
      return kindOf(classifySdkError(error, req.signal, deadline));
    }
  }

  return Object.freeze({
    id,
    formats,
    maxChars,
    async speak(req: SpeechRequest): Promise<SpeechAudio> {
      if (req.signal.aborted) throw failed('cancelled');
      if (req.text.trim() === '') throw failed('empty_text');
      if (req.text.length > maxChars) throw failed('too_long');
      if (!formats.includes(req.format)) throw failed('unsupported_format');
      if (ask === undefined) throw failed('auth');
      const deadline = AbortSignal.timeout(req.timeoutMs);
      const either = AbortSignal.any([req.signal, deadline]);
      for (let tries = 0; ; tries++) {
        const outcome = await attempt(ask, req, deadline, either);
        if (typeof outcome !== 'string') return outcome;
        const delay = delays[tries];
        if (delay === undefined || !RETRIED.has(outcome)) throw failed(outcome);
        await pause(delay, either);
        if (either.aborted) throw failed(req.signal.aborted ? 'cancelled' : 'timeout');
      }
    },
    ...(samples === undefined
      ? {}
      : {
          async *stream(req: Omit<SpeechRequest, 'format'>) {
            if (req.signal.aborted) throw failed('cancelled');
            if (req.text.trim() === '') throw failed('empty_text');
            if (req.text.length > maxChars) throw failed('too_long');
            if (opts.apiKey === undefined) throw failed('auth');
            const deadline = AbortSignal.timeout(req.timeoutMs);
            let heard = false;
            try {
              const instructions = req.instructions ?? opts.instructions;
              const full = instructions === undefined ? req : { ...req, instructions };
              const either = AbortSignal.any([req.signal, deadline]);
              const key = opts.apiKey.reveal();
              for await (const bytes of withSecondTry((stop) => samples(key, full, stop), either)) {
                if (req.signal.aborted) throw failed('cancelled');
                if (bytes.length === 0) continue;
                heard = true;
                yield bytes;
              }
            } catch (error) {
              if (error instanceof TtsError) throw error;
              throw failed(kindOf(classifySdkError(error, req.signal, deadline)));
            }
            if (!heard) throw failed('invalid_output');
          },
        }),
  });
}

/** Builds a `TtsAdapter` over OpenAI's speech models. */
export function createOpenAiSpeech(opts: OpenAiSpeechOptions): TtsAdapter {
  return createSpeechAdapter(opts, (apiKey, fetchImpl) =>
    throughSdk(createOpenAI({ apiKey, fetch: fetchImpl }).speech(opts.model), opts.voice),
  );
}

/** Builds a `TtsAdapter` over Google Gemini speech models (WAV output). */
export function createGoogleSpeech(opts: OpenAiSpeechOptions): TtsAdapter {
  return createSpeechAdapter(
    opts,
    (apiKey, fetchImpl) =>
      throughSdk(createGoogleGenerativeAI({ apiKey, fetch: fetchImpl ?? keptFetch }).speech(opts.model), opts.voice),
    (apiKey, req, signal) => googleSpeechSamples({ ...opts, apiKey, refused }, req, signal),
  );
}

/** Builds a `TtsAdapter` over xAI's voices, which have one model and take no speaking style. */
export function createXaiSpeech(opts: Omit<OpenAiSpeechOptions, 'model' | 'instructions'>): TtsAdapter {
  const call = (apiKey: string) => ({ voice: opts.voice, apiKey, fetchImpl: opts.fetchImpl, refused });
  return createSpeechAdapter(
    opts,
    (apiKey) =>
      ({ text, format }, _instructions, signal) =>
        xaiSpeechFile(call(apiKey), text, format, signal),
    (apiKey, { text }, signal) => xaiSpeechSamples(call(apiKey), text, signal),
  );
}

/** A refused speech stream as the SDK's own error, so `classifySdkError` reads it like any other call. */
const refused = (statusCode: number, url: string) =>
  new APICallError({ message: 'speech stream refused', url, requestBodyValues: {}, statusCode });
