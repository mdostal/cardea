// Text that stands in for call audio in the fake run of `scripts/live-acceptance` (PANT-2788). The fake
// Deepgram "speaks" a line as its words framed by STX and ETX bytes, the fake Plivo carries those bytes
// in media frames exactly as it would mu-law, and whoever listens decodes them back into lines. Chunking
// is free: a line split across frames is joined again by the decoder.

const START = 0x02;
const END = 0x03;

/** The bytes that stand for `text` spoken. */
export function encodeSpeech(text: string): Buffer {
  return Buffer.concat([Buffer.from([START]), Buffer.from(text, 'utf8'), Buffer.from([END])]);
}

/** Reassembles spoken lines from a stream of byte chunks; bytes outside a line are ignored. */
export class SpeechDecoder {
  private current: number[] | undefined;

  /** Feeds one chunk; returns every line it completed, in order. */
  push(bytes: Uint8Array): string[] {
    const lines: string[] = [];
    for (const byte of bytes) {
      if (byte === START) this.current = [];
      else if (byte === END && this.current !== undefined) {
        lines.push(Buffer.from(this.current).toString('utf8'));
        this.current = undefined;
      } else this.current?.push(byte);
    }
    return lines;
  }
}
