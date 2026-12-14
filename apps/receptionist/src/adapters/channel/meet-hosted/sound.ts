// Speech for a service that only plays MP3 files (j3-hosted-bot-join). Pure: text and bytes in.

/**
 * A quarter of a second of nothing: ten MPEG-2 layer III frames at 24 kHz whose side information is
 * all zero. The service plays a clip only in a bot that was created with one, and advises a silent one.
 */
export const SILENT_MP3: string = (() => {
  const frame = Buffer.alloc(96);
  frame.set([0xff, 0xf3, 0x44, 0xc4]);
  return Buffer.concat(Array.from({ length: 10 }, () => frame)).toString('base64');
})();

/** The longest clip the service takes, in characters of base64. */
export const CLIP_MAX_BASE64 = 1_835_008;

/** Kilobits a second of layer III, by the index in the frame header: MPEG-1, then MPEG-2 and 2.5. */
const RATES = [
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
];
const SAMPLE_RATES = [44_100, 48_000, 32_000];

/** The length of a tag at the start, which holds no sound. */
function tagLength(audio: Uint8Array): number {
  if (audio[0] !== 0x49 || audio[1] !== 0x44 || audio[2] !== 0x33) return 0;
  const [a = 0, b = 0, c = 0, d = 0] = audio.subarray(6, 10);
  return 10 + ((a << 21) | (b << 14) | (c << 7) | d);
}

/** How long `audio` plays, in milliseconds, counted frame by frame; 0 when it holds no MP3 frame. */
export function mp3Millis(audio: Uint8Array): number {
  let ms = 0;
  let at = tagLength(audio);
  while (at + 4 <= audio.length) {
    const [sync = 0, kind = 0, rates = 0] = audio.subarray(at, at + 3);
    const version = (kind >> 3) & 3;
    const bits = RATES[version === 3 ? 0 : 1]?.[rates >> 4];
    const base = SAMPLE_RATES[(rates >> 2) & 3];
    const frame = sync === 0xff && (kind & 0xe0) === 0xe0 && version !== 1 && ((kind >> 1) & 3) === 1;
    if (!frame || !bits || base === undefined) {
      at += 1;
      continue;
    }
    const perSecond = base / (version === 3 ? 1 : version === 2 ? 2 : 4);
    const samples = version === 3 ? 1152 : 576;
    ms += (samples / perSecond) * 1000;
    at += Math.floor(((samples / 8) * bits * 1000) / perSecond) + ((rates >> 1) & 1);
  }
  return ms;
}

/** The longest piece spoken as one clip. At the usual rate it stays well under `CLIP_MAX_BASE64`. */
export const CLIP_MAX_CHARS = 600;

/** `text` in pieces of at most `max` characters, cut after a sentence, else between words. */
export function clips(text: string, max: number): string[] {
  const pieces: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const head = rest.slice(0, max + 1);
    const sentence = Math.max(...['. ', '? ', '! ', '\n'].map((end) => head.lastIndexOf(end) + 1));
    const cut = sentence > max / 4 ? sentence : head.lastIndexOf(' ') > 0 ? head.lastIndexOf(' ') : max;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return rest === '' ? pieces : [...pieces, rest];
}
