// Small movements the operator app adds to the shared face driver (PANT-3421): a nod now and then while
// listening, and a mouth that speaks when the page cannot hear the voice itself (a typed conversation, a call
// drawn from its state, the preview on the character's page).
import type { FaceVoice } from '../../../receptionist/src/character/live-face/driver';

const NOD_EVERY_MS = 5200;
const NOD_MS = 700;

/** Degrees the head dips at `now` while listening: a short double nod about every five seconds, else 0. */
export function listeningNod(state: string, now: number): number {
  if (state !== 'listening') return 0;
  const at = now % NOD_EVERY_MS;
  if (at > NOD_MS) return 0;
  const t = at / NOD_MS;
  return -Math.abs(Math.sin(t * Math.PI * 2)) * 4.5 * (1 - t * 0.4);
}

const VOWELS = ['aa', 'ee', 'oh', 'ih', 'ou', 'aa', 'ih', 'oh'] as const;
const SYLLABLE_MS = 190;
/** Words of a few syllables with a breath between them. */
const PHRASE = 11;

/** A voice made up from the clock: syllables with a vowel each and a pause after a phrase. */
export function pretendVoice(now: number): FaceVoice {
  const syllable = Math.floor(now / SYLLABLE_MS);
  const silent = { level: 0, voiced: false, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0, stress: 0 };
  if (syllable % PHRASE >= PHRASE - 2) return silent;
  const swell = Math.sin(((now % SYLLABLE_MS) / SYLLABLE_MS) * Math.PI);
  // A fixed shuffle, so neighbouring phrases do not open the mouth the same way.
  const vowel = VOWELS[(syllable * 5 + Math.floor(syllable / PHRASE) * 3) % VOWELS.length] ?? 'aa';
  const weight = swell * (0.45 + ((syllable * 7) % 5) * 0.09);
  return { ...silent, level: weight * 0.5, voiced: true, stress: syllable % 6 === 0 ? 0.5 : 0, [vowel]: weight };
}

/** What a page that plays the voice hands the face: the newest samples, and the rate they play at. */
export interface PlayedSound {
  samples: Float32Array;
  rate: number;
}

const SHAPES = ['aa', 'ih', 'ou', 'ee', 'oh'] as const;
export type MouthShape = (typeof SHAPES)[number];
/** The shapes that stand in for a missing one, nearest first. A smaller opening than `aa` stays smaller. */
const STAND_INS: Record<MouthShape, readonly (readonly [MouthShape, number])[]> = {
  aa: [['oh', 1]],
  oh: [
    ['ou', 0.9],
    ['aa', 0.7],
  ],
  ou: [
    ['oh', 0.7],
    ['aa', 0.4],
  ],
  ee: [
    ['ih', 0.9],
    ['aa', 0.45],
  ],
  ih: [
    ['ee', 0.9],
    ['aa', 0.45],
  ],
};

/** The mouth in the shapes this model has: one it lacks goes to the nearest it has, so it never talks shut. */
export function mouthFor(
  wanted: Readonly<Record<MouthShape, number>>,
  has: (shape: MouthShape) => boolean,
): Partial<Record<MouthShape, number>> {
  const out: Partial<Record<MouthShape, number>> = {};
  for (const shape of SHAPES) {
    const [to, share] = has(shape) ? ([shape, 1] as const) : (STAND_INS[shape].find(([other]) => has(other)) ?? []);
    if (to !== undefined && share !== undefined) out[to] = Math.min((out[to] ?? 0) + wanted[shape] * share, 1);
  }
  return out;
}
