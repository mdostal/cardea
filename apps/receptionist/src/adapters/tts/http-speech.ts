// Speech over a plain HTTP call, for voice services with no AI SDK speech model (ElevenLabs, Deepgram,
// Cartesia and any server that speaks OpenAI's audio API). Each adapter says how one request is built;
// this file checks the request, retries, maps refusals and makes every channel's audio from the answer:
//   mp3   asked for as mp3
//   wav   asked for as wav, or built from raw samples where the provider gives no WAV (`wav: 'from_pcm'`)
//   stream  raw samples as they arrive (mono 16-bit at 24 kHz, the engine's stream format), so meetings
//           hear the first words before the last are made. A WAV stream is read past its header and
//           brought to 24 kHz when the server speaks at another rate.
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
import { resample, writeWav } from '../../room-sound/pcm.js';
import { SPEECH_RETRY_DELAYS_MS } from './ai-sdk-speech.js';
import { withSecondTry } from './second-try.js';

/** The sample rate of `TtsAdapter.stream`. */
export const STREAM_SAMPLE_RATE = 24_000;

/** What one request asks the provider for. `pcm` is raw mono 16-bit samples at 24 kHz. */
export type SpeechWant = 'mp3' | 'wav' | 'pcm';

export interface SpeechCall {
  url: string;
  headers: Record<string, string>;
  body: string;
}

export interface HttpSpeechOptions {
  id: string;
  maxChars: number;
  /** Undefined means no key is set. With `keyOptional` that is fine (a local server), otherwise `auth`. */
  apiKey: Secret | undefined;
  keyOptional?: boolean;
  /** Operator-controlled speaking style; only providers that take one use it. */
  instructions?: string;
  /** Builds one request. `key` is the revealed key, undefined only when the key is optional. */
  call(want: SpeechWant, text: string, key: string | undefined, instructions: string | undefined): SpeechCall;
  /** Where WAV comes from: the provider itself, or raw samples Cardea wraps. */
  wav: 'provider' | 'from_pcm';
  /** What a stream asks for: raw samples at 24 kHz, or a WAV stream at any rate. */
  stream: 'pcm' | 'wav';
  /** Replaces the global `fetch`; tests pass a stub so nothing reaches the network. */
  fetchImpl?: typeof fetch;
  retryDelaysMs?: readonly number[];
}

const FORMATS: readonly SpeechFormat[] = Object.freeze(['mp3', 'wav']);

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

/** A refusal with its HTTP status, never the provider's words. */
class Refused extends Error {
  constructor(readonly status: number) {
    super(`refused with status ${status}`);
  }
}

export function kindOfStatus(status: number): TtsErrorKind {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate_limit';
  return status === 408 || status >= 500 ? 'unavailable' : 'refused';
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

/** Raw little-endian 16-bit bytes as samples; an odd trailing byte is dropped. */
export function samplesOf(bytes: Uint8Array): Int16Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Int16Array(Math.floor(bytes.byteLength / 2));
  for (let i = 0; i < out.length; i += 1) out[i] = view.getInt16(i * 2, true);
  return out;
}

function bytesOf(samples: Int16Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i += 1) view.setInt16(i * 2, samples[i] as number, true);
  return out;
}

/** Joins chunks and hands back whole samples, keeping an odd byte for the next chunk. */
export async function* wholeSamples(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  let rest = new Uint8Array(0);
  for await (const chunk of chunks) {
    const joined = new Uint8Array(rest.length + chunk.length);
    joined.set(rest);
    joined.set(chunk, rest.length);
    const even = joined.length - (joined.length % 2);
    rest = joined.slice(even);
    if (even > 0) yield joined.slice(0, even);
  }
}

/**
 * A WAV stream as raw samples at 24 kHz. Servers that stream WAV write a header first, often with an
 * unknown length; the samples after it are passed on as they come. Anything that is not 16-bit PCM
 * is `invalid_output`.
 */
export async function* samplesFromWavStream(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  let head = new Uint8Array(0);
  let rate: number | undefined;
  let channels = 1;
  for await (const chunk of wholeSamplesAfterHeader()) yield chunk;

  async function* wholeSamplesAfterHeader(): AsyncGenerator<Uint8Array> {
    let rest = new Uint8Array(0);
    for await (const chunk of chunks) {
      let body = chunk;
      if (rate === undefined) {
        const joined = new Uint8Array(head.length + chunk.length);
        joined.set(head);
        joined.set(chunk, head.length);
        const found = wavDataStart(joined);
        if (found === 'more') {
          head = joined;
          if (head.length > 64 * 1024) throw new BadAudio();
          continue;
        }
        rate = found.sampleRate;
        channels = found.channels;
        body = joined.slice(found.at);
      }
      const frame = 2 * channels;
      const joined = new Uint8Array(rest.length + body.length);
      joined.set(rest);
      joined.set(body, rest.length);
      const whole = joined.length - (joined.length % frame);
      rest = joined.slice(whole);
      if (whole === 0) continue;
      let samples = samplesOf(joined.subarray(0, whole));
      if (channels === 2) {
        const mono = new Int16Array(samples.length / 2);
        for (let i = 0; i < mono.length; i += 1) {
          mono[i] = Math.round(((samples[i * 2] as number) + (samples[i * 2 + 1] as number)) / 2);
        }
        samples = mono;
      }
      yield bytesOf(resample(samples, rate, STREAM_SAMPLE_RATE));
    }
  }
}

class BadAudio extends Error {}

function ascii(bytes: Uint8Array, at: number, text: string): boolean {
  for (let i = 0; i < text.length; i += 1) if (bytes[at + i] !== text.charCodeAt(i)) return false;
  return true;
}

/** Where the samples of a WAV file begin, or 'more' while the header is still arriving. */
function wavDataStart(bytes: Uint8Array): { at: number; sampleRate: number; channels: number } | 'more' {
  if (bytes.length < 12) return 'more';
  if (!ascii(bytes, 0, 'RIFF') || !ascii(bytes, 8, 'WAVE')) throw new BadAudio();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let format: { sampleRate: number; channels: number } | undefined;
  for (let at = 12; ; ) {
    if (at + 8 > bytes.length) return 'more';
    const size = view.getUint32(at + 4, true);
    if (ascii(bytes, at, 'data')) {
      if (format === undefined) throw new BadAudio();
      return { at: at + 8, ...format };
    }
    if (ascii(bytes, at, 'fmt ')) {
      if (at + 24 > bytes.length) return 'more';
      const tag = view.getUint16(at + 8, true);
      const channels = view.getUint16(at + 10, true);
      const sampleRate = view.getUint32(at + 12, true);
      const bits = view.getUint16(at + 22, true);
      const pcm = tag === 1 || tag === 0xfffe;
      if (!pcm || bits !== 16 || channels < 1 || channels > 2 || sampleRate < 8000 || sampleRate > 48000) {
        throw new BadAudio();
      }
      format = { sampleRate, channels };
    }
    at += 8 + size + (size % 2);
  }
}

/** The body of a response as chunks; the reader is let go when the listener stops. */
async function* bodyChunks(response: Response): AsyncGenerator<Uint8Array> {
  if (response.body === null) return;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (value !== undefined && value.length > 0) yield value;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Builds a `TtsAdapter` over one HTTP speech endpoint. It gives mp3, wav and a stream. */
export function createHttpSpeech(opts: HttpSpeechOptions): TtsAdapter {
  const { id, maxChars } = opts;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const delays = opts.retryDelaysMs ?? SPEECH_RETRY_DELAYS_MS;
  const failed = (kind: TtsErrorKind) => new TtsError(kind, `${id}: ${MESSAGES[kind]}`);
  const keyOf = (): string | undefined | null =>
    opts.apiKey !== undefined ? opts.apiKey.reveal() : opts.keyOptional ? undefined : null;

  function check(req: Omit<SpeechRequest, 'format'>): string | undefined {
    if (req.signal.aborted) throw failed('cancelled');
    if (req.text.trim() === '') throw failed('empty_text');
    if (req.text.length > maxChars) throw failed('too_long');
    const key = keyOf();
    if (key === null) throw failed('auth');
    return key;
  }

  /** Why a call ended, from what was thrown and which signal fired. */
  function kindOfError(error: unknown, signal: AbortSignal, deadline: AbortSignal): TtsErrorKind {
    if (error instanceof TtsError) return error.kind;
    if (error instanceof Refused) return kindOfStatus(error.status);
    if (error instanceof BadAudio) return 'invalid_output';
    if (signal.aborted) return 'cancelled';
    if (deadline.aborted) return 'timeout';
    return 'unavailable';
  }

  async function post(
    want: SpeechWant,
    req: Omit<SpeechRequest, 'format'>,
    key: string | undefined,
    signal: AbortSignal,
  ) {
    const instructions = req.instructions ?? opts.instructions;
    const { url, headers, body } = opts.call(want, req.text, key, instructions);
    const response = await fetchImpl(url, { method: 'POST', headers, body, signal });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Refused(response.status);
    }
    return response;
  }

  /** One whole request. Says why it gave no audio instead of throwing. */
  async function attempt(
    req: SpeechRequest,
    key: string | undefined,
    deadline: AbortSignal,
    either: AbortSignal,
  ): Promise<SpeechAudio | TtsErrorKind> {
    const fromPcm = req.format === 'wav' && opts.wav === 'from_pcm';
    try {
      const response = await post(fromPcm ? 'pcm' : req.format, req, key, either);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (req.signal.aborted) return 'cancelled';
      if (fromPcm) {
        const samples = samplesOf(bytes);
        if (samples.length === 0) return 'invalid_output';
        return { audio: new Uint8Array(writeWav(samples, STREAM_SAMPLE_RATE)), format: 'wav' };
      }
      return speechFormatOf(bytes) === req.format ? { audio: bytes, format: req.format } : 'invalid_output';
    } catch (error) {
      return kindOfError(error, req.signal, deadline);
    }
  }

  return Object.freeze({
    id,
    formats: FORMATS,
    maxChars,
    async speak(req: SpeechRequest): Promise<SpeechAudio> {
      const key = check(req);
      if (!FORMATS.includes(req.format)) throw failed('unsupported_format');
      const deadline = AbortSignal.timeout(req.timeoutMs);
      const either = AbortSignal.any([req.signal, deadline]);
      for (let tries = 0; ; tries++) {
        const outcome = await attempt(req, key, deadline, either);
        if (typeof outcome !== 'string') return outcome;
        const delay = delays[tries];
        if (delay === undefined || !RETRIED.has(outcome)) throw failed(outcome);
        await pause(delay, either);
        if (either.aborted) throw failed(req.signal.aborted ? 'cancelled' : 'timeout');
      }
    },
    async *stream(req: Omit<SpeechRequest, 'format'>) {
      const key = check(req);
      const deadline = AbortSignal.timeout(req.timeoutMs);
      const either = AbortSignal.any([req.signal, deadline]);
      let heard = false;
      try {
        const start = (stop: AbortSignal) =>
          (async function* () {
            const response = await post(opts.stream, req, key, stop);
            const chunks = bodyChunks(response);
            yield* opts.stream === 'wav' ? samplesFromWavStream(chunks) : wholeSamples(chunks);
          })();
        for await (const bytes of withSecondTry(start, either)) {
          if (req.signal.aborted) throw failed('cancelled');
          if (bytes.length === 0) continue;
          heard = true;
          yield bytes;
        }
      } catch (error) {
        throw failed(kindOfError(error, req.signal, deadline));
      }
      if (!heard) throw failed('invalid_output');
    },
  });
}
