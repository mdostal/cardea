// The sound of a meeting on the phone, for the recording Cardea makes itself (PANT-4256, PANT-4250): what the line
// brings and what Cardea says, mixed, as the room hears it. The phone company keeps none of it.
//
// What is said is sent faster than it is heard, so both sides are queues read by the clock. A line nobody has spoken
// on for a while brings silence and not nothing: the file must not take a quiet meeting for a lost one.
import type { RelayTimers } from '../../voice-runtime/carrier-speech/session.js';

const RATE = 8;
/** The rate a meeting's sound file takes is three times the phone's. */
const TIMES = 3;
const PIECE_MS = 100;
/** The line's own sound is at most this far behind: what is older was late, and is left out. */
const MOST_BEHIND = 1000 * RATE;

type Heard = (samples: Int16Array, atMs: number) => void;

export interface SoundTap {
  /** What the line brought, and what was sent to be spoken: 8 kHz. */
  line(samples: Int16Array): void;
  spoken(samples: Int16Array): void;
  /** What was still to be spoken was dropped. */
  cleared(): void;
  /** Hands the mixed sound over at 24 kHz until the returned function is called. */
  open(heard: Heard): () => void;
  close(): void;
}

/** A queue of samples. */
function queue() {
  let parts: Int16Array[] = [];
  let length = 0;
  const drop = (count: number, into?: Int32Array) => {
    let at = 0;
    while (at < count && parts.length > 0) {
      const first = parts[0] as Int16Array;
      const take = Math.min(first.length, count - at);
      if (into !== undefined) for (let i = 0; i < take; i += 1) (into[at + i] as number) += first[i] as number;
      at += take;
      length -= take;
      if (take === first.length) parts.shift();
      else parts[0] = first.subarray(take);
    }
  };
  return {
    add(samples: Int16Array) {
      parts.push(samples);
      length += samples.length;
    },
    drop,
    clear() {
      parts = [];
      length = 0;
    },
    length: () => length,
  };
}

export function createSoundTap(deps: { now(): number; timers: RelayTimers }): SoundTap {
  const line = queue();
  const spoken = queue();
  let heard: Heard | undefined;
  let timer: unknown;
  /** The time up to which the sound was handed over. */
  let until = 0;
  let last = 0;

  const give = () => {
    const now = deps.now();
    const count = Math.floor((now - until) * RATE);
    if (count <= 0 || heard === undefined) return;
    until += count / RATE;
    if (line.length() > count + MOST_BEHIND) line.drop(line.length() - count);
    const mixed = new Int32Array(count);
    line.drop(count, mixed);
    spoken.drop(count, mixed);
    const out = new Int16Array(count * TIMES);
    for (let i = 0; i < count; i += 1) {
      const sample = Math.max(-32768, Math.min(32767, mixed[i] as number));
      for (let step = 1; step <= TIMES; step += 1) {
        out[i * TIMES + step - 1] = Math.round(last + ((sample - last) * step) / TIMES);
      }
      last = sample;
    }
    heard(out, until);
  };
  const stop = () => {
    if (timer !== undefined) deps.timers.clearInterval(timer);
    timer = undefined;
    heard = undefined;
  };

  return {
    line(samples) {
      if (heard !== undefined) line.add(samples);
    },
    spoken(samples) {
      if (heard !== undefined) spoken.add(samples);
    },
    cleared: () => spoken.clear(),
    open(cb) {
      stop();
      line.clear();
      spoken.clear();
      heard = cb;
      until = deps.now();
      last = 0;
      timer = deps.timers.setInterval(give, PIECE_MS);
      return () => {
        if (heard === cb) stop();
      };
    },
    close: stop,
  };
}
