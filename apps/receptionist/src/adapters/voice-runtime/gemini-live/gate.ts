// The speech gate (PANT-2921, grill L1, L7, L8): Live's audio for one response is held in Cardea and
// released to the phone only as far as the guarded transcript covers it. Audio is measured exactly,
// by its bytes of 8 kHz mu-law; guarded text covers audio at a fast-side rate of 50 ms a letter
// (20 letters a second), so the gate never releases more than the guarded words could take to say.
// - `strict` (the default): release only what the guarded transcript covers; all of it once the
//   whole reply passed the guard.
// - `cut`: release as it comes; a finding cuts it (a leak may be heard up to the cut).
// - `text_out`: Live answers in text and the TTS voice speaks it; no Live audio passes this gate.
import { MULAW_BYTES_PER_MS } from '../phone-audio.js';

export const GATE_MODES = Object.freeze(['strict', 'text_out', 'cut'] as const);
export type GateMode = (typeof GATE_MODES)[number];

/** How much audio one guarded letter covers, on the fast side. */
export const GATE_MS_PER_CHAR = 50;

/** Bytes of phone audio `chars` guarded letters cover. */
export const coveredBytes = (chars: number): number => Math.max(0, chars) * GATE_MS_PER_CHAR * MULAW_BYTES_PER_MS;

/** The first `chars` letters of `text`, cut back to whole words. */
export function wholeWordsOf(text: string, chars: number): string {
  if (chars >= text.length) return text;
  if (chars <= 0) return '';
  const cut = text.slice(0, chars + 1);
  const space = cut.lastIndexOf(' ');
  return (space > 0 ? cut.slice(0, space) : '').trim();
}

/** One Live response's audio as it waits behind the gate. */
export class ResponseGate {
  private readonly chunks: Buffer[] = [];
  private head = 0;
  private headOffset = 0;
  /** Bytes of audio received for the response. */
  received = 0;
  /** Bytes released to the phone. */
  released = 0;
  /** Letters of the transcript that passed the guard. */
  guardedChars = 0;
  /** The transcript so far, as Live sent it. */
  text = '';
  /** The whole reply passed the guard: release the rest. */
  private whole = false;
  /** Live said the response is complete. */
  complete = false;

  constructor(
    readonly responseId: string,
    readonly mode: GateMode,
    private readonly bytesPerMs: number = MULAW_BYTES_PER_MS,
  ) {}

  push(audio: Buffer): void {
    if (audio.length === 0) return;
    this.chunks.push(audio);
    this.received += audio.length;
  }

  guard(chars: number): void {
    this.guardedChars = Math.max(this.guardedChars, chars);
  }

  open(): void {
    this.whole = true;
  }

  get opened(): boolean {
    return this.whole;
  }

  /** The most bytes the gate lets out in all, now. */
  releasable(): number {
    if (this.mode === 'cut' || this.whole) return this.received;
    return Math.min(this.received, this.guardedChars * GATE_MS_PER_CHAR * this.bytesPerMs);
  }

  /** Up to `max` more bytes the gate lets out now; empty when it holds the rest back. */
  take(max: number): Buffer {
    const want = Math.min(max, this.releasable() - this.released);
    if (want <= 0) return Buffer.alloc(0);
    const parts: Buffer[] = [];
    let left = want;
    while (left > 0 && this.head < this.chunks.length) {
      const chunk = this.chunks[this.head] as Buffer;
      const piece = chunk.subarray(this.headOffset, this.headOffset + left);
      parts.push(piece);
      left -= piece.length;
      this.headOffset += piece.length;
      if (this.headOffset >= chunk.length) {
        this.head++;
        this.headOffset = 0;
      }
    }
    const out = Buffer.concat(parts);
    this.released += out.length;
    return out;
  }

  /** Everything received was released and Live finished the response. */
  drained(): boolean {
    return this.complete && this.whole && this.released >= this.received;
  }

  /**
   * The text the caller heard: the share of the transcript its released audio stands for, never more
   * than the fast-side rate allows, cut back to whole words. A transcript behind its audio only makes
   * this smaller, so it never claims words the caller did not hear.
   */
  heard(): string {
    if (this.released <= 0 || this.received <= 0) return '';
    const byRate = Math.floor(this.released / (GATE_MS_PER_CHAR * this.bytesPerMs));
    const byShare = Math.floor((this.text.length * Math.min(this.released, this.received)) / this.received);
    return wholeWordsOf(this.text, Math.min(byRate, byShare));
  }
}
