// The room sound mixer (D79): a looping background bed under the receptionist's outgoing voice.
// It works on 16-bit mono samples at one rate and knows nothing about carriers or meetings; the
// channel that owns the outgoing audio feeds its voice through `mix` and fills the gaps with `bed`.
//
// What it guarantees, each with a test:
//   - level: the bed sits at the set RMS level (-46 dBFS by default), whatever the clip's own;
//   - loop seam: the clip's tail is cross-faded into its head, so the loop has no click, and each
//     call starts somewhere else in it;
//   - the voice wins: the bed only ever takes the headroom the voice leaves, so the voice samples
//     are never scaled or covered and the sum never clips;
//   - stop on handover: `stop` fades the bed out in a few milliseconds and it stays silent.
import { ROOM_SOUND_LEVEL } from './kinds.js';
import { muLawDecode, muLawEncode } from './pcm.js';

export interface RoomSoundMixerOptions {
  /** The clip, mono 16-bit, already at the rate of the stream it is mixed into. */
  clip: Int16Array;
  sampleRate: number;
  /** The bed's RMS level in dBFS; clamped to the allowed range. */
  levelDbfs?: number;
  /** The loudest level taken; only the hold music, which plays with no voice over it, is allowed more. */
  maxDbfs?: number;
  /** Chooses the start point in the loop. */
  random?: () => number;
  /** How much of the tail is cross-faded into the head, in milliseconds. */
  crossfadeMs?: number;
  /** How long the fade-out of `stop` takes, in milliseconds. */
  fadeOutMs?: number;
}

export interface RoomSoundMixer {
  /** The next `length` samples of the bed alone, for the gaps between speech. */
  bed(length: number): Int16Array;
  /** The voice with the bed under it, same length; the bed moves on by that much. */
  mix(voice: Int16Array): Int16Array;
  /** Fades the bed out and keeps it silent: a person has taken the conversation, or it ended. */
  stop(): void;
  readonly stopped: boolean;
  /** One whole loop at the set level, starting at this call's start point (for a player that loops itself). */
  loop(): Int16Array;
}

const PEAK = 32767;

export const clampRoomSoundLevel = (level: number | undefined, max: number = ROOM_SOUND_LEVEL.max): number =>
  level === undefined || !Number.isFinite(level)
    ? ROOM_SOUND_LEVEL.default
    : Math.max(ROOM_SOUND_LEVEL.min, Math.min(max, level));

/**
 * The clip as a seamless loop at the level: its mean removed, its last `crossfade` samples folded
 * into its first ones with an equal-power fade, and the whole scaled to the RMS level.
 */
export function prepareRoomSoundLoop(clip: Int16Array, levelDbfs: number, crossfade: number): Float32Array {
  if (clip.length < 2) return new Float32Array(Math.max(1, clip.length));
  const fade = Math.max(0, Math.min(Math.floor(clip.length / 2), Math.floor(crossfade)));
  const length = clip.length - fade;
  let mean = 0;
  for (let i = 0; i < clip.length; i += 1) mean += clip[i] as number;
  mean /= clip.length;
  const loop = new Float32Array(length);
  for (let i = 0; i < length; i += 1) loop[i] = (clip[i] as number) - mean;
  for (let i = 0; i < fade; i += 1) {
    // At i = 0 the loop continues the tail exactly where the body left it; at i = fade it is the head.
    const turn = (i / fade) * (Math.PI / 2);
    loop[i] = (loop[i] as number) * Math.sin(turn) + ((clip[length + i] as number) - mean) * Math.cos(turn);
  }
  let sum = 0;
  for (let i = 0; i < length; i += 1) sum += (loop[i] as number) * (loop[i] as number);
  const rms = Math.sqrt(sum / length);
  if (rms === 0) return loop;
  const target = 32768 * 10 ** (levelDbfs / 20);
  const gain = target / rms;
  for (let i = 0; i < length; i += 1) loop[i] = (loop[i] as number) * gain;
  return loop;
}

export function createRoomSoundMixer(opts: RoomSoundMixerOptions): RoomSoundMixer {
  const level = clampRoomSoundLevel(opts.levelDbfs, opts.maxDbfs);
  const loop = prepareRoomSoundLoop(opts.clip, level, ((opts.crossfadeMs ?? 250) * opts.sampleRate) / 1000);
  const start = Math.min(loop.length - 1, Math.floor((opts.random ?? Math.random)() * loop.length));
  const fadeOut = Math.max(1, Math.round(((opts.fadeOutMs ?? 40) * opts.sampleRate) / 1000));
  let at = start;
  /** Samples of fade-out left; undefined while playing, 0 once silent. */
  let fading: number | undefined;

  const next = (): number => {
    if (fading === 0) return 0;
    let sample = loop[at] as number;
    at = at + 1 === loop.length ? 0 : at + 1;
    if (fading !== undefined) {
      sample *= fading / fadeOut;
      fading -= 1;
    }
    return sample;
  };

  return {
    bed(length) {
      const out = new Int16Array(length);
      if (fading === 0) return out;
      for (let i = 0; i < length; i += 1) out[i] = Math.round(Math.max(-PEAK, Math.min(PEAK, next())));
      return out;
    },
    mix(voice) {
      const out = new Int16Array(voice.length);
      if (fading === 0) {
        out.set(voice);
        return out;
      }
      for (let i = 0; i < voice.length; i += 1) {
        const spoken = voice[i] as number;
        // The bed gets only the headroom the voice leaves: the voice is never scaled or clipped.
        const room = PEAK - Math.min(PEAK, Math.abs(spoken));
        out[i] = Math.round(spoken + Math.max(-room, Math.min(room, next())));
      }
      return out;
    },
    stop() {
      fading ??= fadeOut;
    },
    get stopped() {
      return fading !== undefined;
    },
    loop() {
      const out = new Int16Array(loop.length);
      for (let i = 0; i < loop.length; i += 1) {
        out[i] = Math.round(Math.max(-PEAK, Math.min(PEAK, loop[(start + i) % loop.length] as number)));
      }
      return out;
    },
  };
}

/** The bed alone as a phone line carries it, for the gaps between speech. */
export const bedOnLine = (bed: RoomSoundMixer, length: number): Buffer => muLawEncode(bed.bed(length));

/**
 * What a phone line carries while the receptionist speaks: its line of G.711 mu-law with the bed under it.
 * A call and the preview on the page both go through here, so one sounds like the other.
 */
export const spokenOnLine = (bed: RoomSoundMixer | undefined, spoken: Buffer): Buffer =>
  bed === undefined || bed.stopped ? spoken : muLawEncode(bed.mix(muLawDecode(spoken)));
