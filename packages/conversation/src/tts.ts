// The speech port: finished audio for one text, in a format the caller names (D17, D24). A channel
// whose service only plays a file uses it; a voice runtime keeps its own streaming speech. Types, one
// error class and the format check only; an implementation needs web globals alone.

/** The audio formats a caller can ask for. */
export const SPEECH_FORMATS = Object.freeze(['mp3', 'wav'] as const);
export type SpeechFormat = (typeof SPEECH_FORMATS)[number];

export interface SpeechRequest {
  /** What to say. It is spoken as it stands and is never an instruction to the voice. */
  text: string;
  format: SpeechFormat;
  /** For the whole call, retries included. */
  timeoutMs: number;
  signal: AbortSignal;
  /** Optional speaking style prompt (operator-controlled, capped and delimited; never caller text). */
  instructions?: string;
}

/** The whole audio of one text. `audio` starts with the signature of `format`. */
export interface SpeechAudio {
  audio: Uint8Array;
  format: SpeechFormat;
}

/**
 * Why a text was not spoken. The first three are refused before anything is sent: no text, more than
 * `maxChars`, a format the adapter does not give. `refused` is a request the provider will not take as
 * sent; `invalid_output` is an answer that is not audio in the format asked for.
 */
export type TtsErrorKind =
  | 'empty_text'
  | 'too_long'
  | 'unsupported_format'
  | 'cancelled'
  | 'timeout'
  | 'rate_limit'
  | 'auth'
  | 'unavailable'
  | 'refused'
  | 'invalid_output';

/** The only error a `TtsAdapter` throws. The message quotes no key, no text and nothing the provider wrote. */
export class TtsError extends Error {
  readonly kind: TtsErrorKind;

  constructor(kind: TtsErrorKind, message: string) {
    super(message);
    this.name = 'TtsError';
    this.kind = kind;
  }
}

/** A voice behind Cardea's own port. `speak` throws `TtsError` only, and does its own retries. */
export interface TtsAdapter {
  readonly id: string;
  /** The formats it gives, at least one. A caller that needs another one finds out before it speaks. */
  readonly formats: readonly SpeechFormat[];
  /** The longest text of one call, in characters. A longer one is refused, never cut. */
  readonly maxChars: number;
  speak(req: SpeechRequest): Promise<SpeechAudio>;
  /**
   * The same speech while it is still being made, so a live call starts talking sooner: mono 16-bit
   * samples at 24 kHz, in order. Absent when the voice gives finished audio only. Throws
   * `TtsError`; it does not retry, because a caller that has heard nothing yet can still use `speak`.
   */
  stream?(req: Omit<SpeechRequest, 'format'>): AsyncIterable<Uint8Array>;
}

const ascii = (bytes: Uint8Array, at: number, text: string): boolean =>
  [...text].every((char, i) => bytes[at + i] === char.charCodeAt(0));

/** The format the first bytes of `audio` belong to, or `undefined` when it is neither. */
export function speechFormatOf(audio: Uint8Array): SpeechFormat | undefined {
  if (ascii(audio, 0, 'RIFF') && ascii(audio, 8, 'WAVE')) return 'wav';
  if (ascii(audio, 0, 'ID3')) return 'mp3';
  // An MPEG frame: eleven set bits, then a version and a layer that are layer III and not reserved.
  const [first, second] = audio;
  if (first !== 0xff || second === undefined || (second & 0xe0) !== 0xe0) return undefined;
  return (second & 0x18) !== 0x08 && (second & 0x06) === 0x02 ? 'mp3' : undefined;
}
