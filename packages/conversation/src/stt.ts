// The `stt` capability port (D16): one stream of a caller's audio in, the caller's phrases out.
// An adapter turns speech into text, finds where a phrase ends and keeps its own buffer bounded;
// what is done with the phrases is the channel's business.

/** The audio encodings a stream can carry: 8-bit mu-law, or 16-bit little-endian linear PCM. */
export const STT_ENCODINGS = ['mulaw', 'pcm16'] as const;
export type SttEncoding = (typeof STT_ENCODINGS)[number];

/** Why a listening stream was refused or ended. Never carries audio, text or anything the provider wrote. */
export type SttErrorKind =
  'unsupported_audio' | 'cancelled' | 'auth' | 'rate_limit' | 'unavailable' | 'overflow' | 'invalid_output' | 'timeout';

export class SttError extends Error {
  override readonly name = 'SttError';
  constructor(
    readonly kind: SttErrorKind,
    message: string,
  ) {
    super(message);
  }
}

/** One phrase heard: an interim guess that may still change, or a final phrase the endpointing closed. */
export interface HeardPhrase {
  text: string;
  final: boolean;
  /**
   * With `final: false`, from an adapter that can tell: the voice went quiet and these are the words so far,
   * while it still decides whether the phrase is over. A reply may be prepared on them; only a final is a turn.
   */
  quiet?: boolean;
}

/** One listening stream asked of an adapter. */
export interface ListenRequest {
  encoding: SttEncoding;
  /** Samples per second, mono; 8000 on a phone line. */
  sampleRate: number;
  /** The silence that ends a phrase, in milliseconds; the adapter's own default when not given. */
  endpointingMs?: number;
  /** Ends the stream when the caller has gone; nothing is delivered after it fires. */
  signal: AbortSignal;
  /** Called for every phrase heard, in order. A final phrase is never empty. */
  onPhrase(phrase: HeardPhrase): void;
  /** Called at most once, when the stream fails; nothing is delivered after it. */
  onError(error: SttError): void;
}

/** A listening stream: audio goes in until it is closed. */
export interface SttStream {
  /** Feeds audio in the request's encoding. More than `maxBufferedBytes` not yet taken ends the stream with `overflow`. */
  audio(bytes: Uint8Array): void;
  /** Ends the stream; nothing is delivered after it. Calling it twice is harmless. */
  close(): void;
}

/** A speech-to-text adapter (`stt.<name>`). */
export interface SttAdapter {
  readonly id: string;
  /** The encodings it takes; at least one. */
  readonly encodings: readonly SttEncoding[];
  /** The most audio, in bytes, it holds before the provider takes it. */
  readonly maxBufferedBytes: number;
  /**
   * Opens one stream. Throws `SttError` straight away for an encoding it does not take
   * (`unsupported_audio`) or a signal that has already fired (`cancelled`); later failures
   * arrive through `onError`.
   */
  listen(req: ListenRequest): SttStream;
}
