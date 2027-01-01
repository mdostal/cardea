// A code or pass the person gave for the verifier (D158). It goes from the channel straight to the verifier
// and nowhere else: not into a transcript, a recording, a log, an event, a summary or a model's context.
//
// The value sits in a private field. Turning a sealed code into text, JSON or an inspected object gives the
// same placeholder, so a stray log line or a transcript writer that gets hold of one writes nothing secret.
// Only `revealSealed` reads it, and only a verifier adapter calls that, when it writes to the verifier.
import { inspect } from 'node:util';

export const SEALED_PLACEHOLDER = '[code given to the verifier]';

export class SealedCode {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  get length(): number {
    return this.#value.length;
  }

  toString(): string {
    return SEALED_PLACEHOLDER;
  }

  toJSON(): string {
    return SEALED_PLACEHOLDER;
  }

  [inspect.custom](): string {
    return SEALED_PLACEHOLDER;
  }

  [Symbol.toPrimitive](): string {
    return SEALED_PLACEHOLDER;
  }

  /** Used by `revealSealed` only. */
  static reveal(code: SealedCode): string {
    return code.#value;
  }
}

/** What the person typed or keyed, sealed at once. Spaces and dashes people put in codes are dropped. */
export function seal(raw: string): SealedCode {
  return new SealedCode(raw.replace(/[\s-]+/g, ''));
}

/** The plain value, for a verifier adapter to write to the verifier's standard input. Nothing else calls it. */
export function revealSealed(code: SealedCode): string {
  return SealedCode.reveal(code);
}
