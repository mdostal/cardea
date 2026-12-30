// What a caller would hear, to play on the page before it is chosen (PANT-4293): the receptionist's voice made
// into what a phone line carries, the bed put under it by the same mixer and the same G.711 step a call goes
// through, a moment of the bed alone before and after. Nothing here sends anything anywhere.
import { LINE_RATE, wavToLine } from '../speech/telephone-audio.js';
import { loadRoomSoundClip, type RoomSoundClip } from './clips.js';
import { bedOnLine, createRoomSoundMixer, spokenOnLine } from './mixer.js';
import { muLawDecode, writeWav } from './pcm.js';

const BEFORE_S = 1.5;
const AFTER_S = 3;
const ALONE_S = 10;
/** A sample can be up to 300 characters; this much of it is enough to judge a bed by. */
const VOICE_MAX_S = 20;

export interface RoomSoundPreview {
  /** A WAV any browser plays, holding exactly the values the line had. */
  wav: Buffer;
  seconds: number;
}

/** Undefined when the bed cannot be read; throws when `voice` is no WAV. */
export function previewRoomSound(opts: {
  clip: Pick<RoomSoundClip, 'path'>;
  levelDbfs: number;
  /** The voice as WAV; without one the bed plays alone. */
  voice?: Uint8Array;
  random?: () => number;
}): RoomSoundPreview | undefined {
  const clip = loadRoomSoundClip(opts.clip, LINE_RATE);
  if (clip === undefined) return undefined;
  const bed = createRoomSoundMixer({
    clip,
    sampleRate: LINE_RATE,
    levelDbfs: opts.levelDbfs,
    ...(opts.random === undefined ? {} : { random: opts.random }),
  });
  const line =
    opts.voice === undefined
      ? bedOnLine(bed, ALONE_S * LINE_RATE)
      : Buffer.concat([
          bedOnLine(bed, BEFORE_S * LINE_RATE),
          spokenOnLine(bed, wavToLine(opts.voice).subarray(0, VOICE_MAX_S * LINE_RATE)),
          bedOnLine(bed, AFTER_S * LINE_RATE),
        ]);
  return {
    wav: writeWav(muLawDecode(line), LINE_RATE),
    seconds: Math.round((line.length / LINE_RATE) * 10) / 10,
  };
}
