// What moves the character's 3D face in the operator UI (PANT-3421). Pure, with no three.js in it, so it is
// tested on its own and the renderer (face/LiveFace.tsx) only copies its numbers onto the model.
//
// - The conversation state (`character.state`) sets an expression the face eases into. The presets are the
//   meeting camera's (`apps/receptionist/src/character/live-face/driver.ts`, PANT-3170), mapped to the VRM
//   expressions as its controls.ts does; the operator UI cannot import the server's code.
// - The loudness of the audio playing now opens the mouth. It opens quickly and closes faster still, and it
//   snaps shut when the sound stops, so an interruption shows at once.
// - On its own the face breathes, blinks, glances a little and rests its gaze on the person; it nods now and
//   then while listening; the arms hang at its sides, never in a T-pose.
// - With reduced motion only the expression, the blink and the mouth move: no sway, nod, glance or breath.

export const FACE_STATES = [
  'idle',
  'listening',
  'thinking',
  'speaking',
  'pleased',
  'sorry',
  'confused',
  'goodbye',
] as const;
export type FaceState = (typeof FACE_STATES)[number];

/** The VRM expressions the face sets: five moods, the blink and the five mouth shapes. */
export const FACE_EXPRESSIONS = [
  'happy',
  'sad',
  'surprised',
  'angry',
  'relaxed',
  'blink',
  'aa',
  'ih',
  'ou',
  'ee',
  'oh',
] as const;
export type FaceExpression = (typeof FACE_EXPRESSIONS)[number];
export type Mood = 'happy' | 'sad' | 'surprised' | 'angry' | 'relaxed';

interface Preset {
  smile?: number;
  frown?: number;
  browUp?: number;
  browDown?: number;
  eyesWide?: number;
  /** Head turn in degrees. */
  yaw?: number;
  pitch?: number;
  roll?: number;
}

const PRESETS: Readonly<Record<FaceState, Preset>> = {
  idle: { smile: 0.12 },
  listening: { smile: 0.18, browUp: 0.15, eyesWide: 0.1, pitch: 3, roll: -2 },
  thinking: { browDown: 0.35, frown: 0.05, yaw: -8, pitch: -5, roll: 5 },
  speaking: { smile: 0.2, browUp: 0.05 },
  pleased: { smile: 0.85, browUp: 0.3, pitch: 2 },
  sorry: { frown: 0.5, browUp: 0.45, pitch: 6, roll: -3 },
  confused: { browUp: 0.6, frown: 0.15, browDown: 0.1, roll: 9, yaw: 4 },
  goodbye: { smile: 0.65, browUp: 0.2, pitch: 2 },
};

/** A known state, or `idle` for anything else (a newer server may send a state this page does not know). */
export function faceState(state: string | undefined): FaceState {
  return (FACE_STATES as readonly string[]).includes(state ?? '') ? (state as FaceState) : 'idle';
}

/** The VRM mood weights, 0..1, the face eases into for `state`. */
export function expressionsFor(state: string): Record<Mood, number> {
  const p = PRESETS[faceState(state)];
  return {
    happy: p.smile ?? 0,
    sad: p.frown ?? 0,
    surprised: Math.min((p.browUp ?? 0) * 0.5 + (p.eyesWide ?? 0) * 0.5, 1),
    angry: (p.browDown ?? 0) * 0.6,
    relaxed: 0,
  };
}

/** The head pose, in degrees, `state` leans into. */
export function headFor(state: string): { yaw: number; pitch: number; roll: number } {
  const p = PRESETS[faceState(state)];
  return { yaw: p.yaw ?? 0, pitch: p.pitch ?? 0, roll: p.roll ?? 0 };
}

export interface FaceFrame {
  /** VRM expression weights, 0..1. */
  expressions: Record<FaceExpression, number>;
  /** Head and neck turn in degrees (pitch positive looks down). */
  head: { yaw: number; pitch: number; roll: number };
  /** The eyes' small offset from the person, in degrees. */
  gaze: { yaw: number; pitch: number };
  /** Chest rise in degrees, from breathing. */
  breath: number;
  /** Upper arms down from the T-pose and elbows bent, in degrees. */
  arms: { down: number; elbow: number };
  /** How open the mouth is, 0..1: the sum the mouth shapes are drawn from. */
  mouth: number;
}

export interface FaceMotion {
  setState(state: string): void;
  /** The loudness of the audio playing now, 0..1; 0 when nothing is playing. */
  setLevel(level: number): void;
  update(nowMs: number): FaceFrame;
  readonly state: FaceState;
}

/** The mouth's easing: it opens in about 40 ms and closes in about 20, then snaps shut. */
export const MOUTH_OPEN_MS = 40;
export const MOUTH_CLOSE_MS = 20;
const MOUTH_SNAP = 0.04;
const EXPRESSION_MS = 220;
/** The upper arms hang this far down from a T-pose; the elbows bend a little. */
export const ARMS_DOWN = 72;
const ELBOW = 12;

const approach = (from: number, to: number, dt: number, tau: number) => from + (to - from) * (1 - Math.exp(-dt / tau));

/** Builds the motion for one face. `seed` keeps blinks, glances and nods repeatable in tests. */
export function createFaceMotion(options: { seed?: number; reducedMotion?: boolean } = {}): FaceMotion {
  const still = options.reducedMotion === true;
  let rng = (options.seed ?? 1) >>> 0 || 1;
  const random = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 4294967296;
  };
  let state: FaceState = 'idle';
  let level = 0;
  let last: number | undefined;
  const moods: Record<Mood, number> = { happy: 0, sad: 0, surprised: 0, angry: 0, relaxed: 0 };
  const head = { yaw: 0, pitch: 0, roll: 0 };
  const gaze = { yaw: 0, pitch: 0 };
  let glance = { yaw: 0, pitch: 0 };
  let nextGlance: number | undefined;
  let mouth = 0;
  let syllable = 0;
  let nextBlink: number | undefined;
  let blinkStart = -1;
  let nextNod: number | undefined;
  let nodStart = -1;

  return {
    get state() {
      return state;
    },
    setState(next: string) {
      state = faceState(next);
    },
    setLevel(value: number) {
      level = Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0;
    },
    update(now: number): FaceFrame {
      const dt = last === undefined ? 1000 : Math.min(Math.max(now - last, 0), 1000);
      last = now;
      const target = expressionsFor(state);
      for (const mood of Object.keys(moods) as Mood[])
        moods[mood] = approach(moods[mood], target[mood], dt, EXPRESSION_MS);

      // The mouth follows the sound, alternating rounded and wide shapes as syllables do.
      const open = Math.min(level * 1.4, 1);
      mouth = approach(mouth, open, dt, open > mouth ? MOUTH_OPEN_MS : MOUTH_CLOSE_MS);
      if (open === 0 && mouth < MOUTH_SNAP) mouth = 0;
      syllable += dt * (0.5 + level * 6);
      const shape = Math.sin(syllable / 140);
      const round = mouth * Math.max(shape, 0);
      const wide = mouth * Math.max(-shape, 0);

      // A blink every three to five seconds: a quick close and a slower open.
      if (nextBlink === undefined) nextBlink = now + 1500 + random() * 2000;
      if (blinkStart < 0 && now >= nextBlink) blinkStart = now;
      let blink = 0;
      if (blinkStart >= 0) {
        const t = now - blinkStart;
        blink = t < 70 ? t / 70 : t < 190 ? 1 - (t - 70) / 120 : 0;
        if (t >= 190) {
          blinkStart = -1;
          nextBlink = now + 3000 + random() * 2000;
        }
      }

      const expressions: Record<FaceExpression, number> = {
        ...moods,
        blink,
        aa: mouth * 0.85,
        ih: wide * 0.4,
        ou: round * 0.6,
        ee: wide * 0.6,
        oh: round * 0.4,
      };
      if (still) {
        return {
          expressions,
          head: { yaw: 0, pitch: 0, roll: 0 },
          gaze: { yaw: 0, pitch: 0 },
          breath: 0,
          arms: { down: ARMS_DOWN, elbow: ELBOW },
          mouth,
        };
      }

      // Small glances that come back to the person; thinking looks aside and up.
      if (nextGlance === undefined || now >= nextGlance) {
        glance = random() < 0.6 ? { yaw: 0, pitch: 0 } : { yaw: (random() - 0.5) * 6, pitch: (random() - 0.5) * 3 };
        nextGlance = now + 800 + random() * 1700;
      }
      const aside = state === 'thinking' ? { yaw: -6, pitch: -4 } : { yaw: 0, pitch: 0 };
      gaze.yaw = approach(gaze.yaw, glance.yaw + aside.yaw, dt, 40);
      gaze.pitch = approach(gaze.pitch, glance.pitch + aside.pitch, dt, 40);

      // A nod now and then while listening: down and back in 600 ms.
      let nod = 0;
      if (state === 'listening') {
        if (nextNod === undefined) nextNod = now + 1200 + random() * 1500;
        if (nodStart < 0 && now >= nextNod) nodStart = now;
        if (nodStart >= 0) {
          const t = now - nodStart;
          nod = t < 600 ? Math.sin((t / 600) * Math.PI) * 6 : 0;
          if (t >= 600) {
            nodStart = -1;
            nextNod = now + 2500 + random() * 2500;
          }
        }
      } else {
        nextNod = undefined;
        nodStart = -1;
      }

      // A slow sway on the state's pose, so the face never freezes, and a breath every four seconds or so.
      const pose = headFor(state);
      const s = now / 1000;
      head.yaw = approach(head.yaw, pose.yaw + Math.sin(s * 0.7) * 2.5, dt, 400);
      head.pitch = approach(head.pitch, pose.pitch + Math.sin(s * 0.53 + 1) * 1.5 + mouth * 2, dt, 300);
      head.roll = approach(head.roll, pose.roll + Math.sin(s * 0.41 + 2) * 1.2, dt, 400);
      const breath = (Math.sin(s * Math.PI * 0.5) + 1) * 0.6;
      return {
        expressions,
        head: { yaw: head.yaw, pitch: head.pitch + nod, roll: head.roll },
        gaze: { ...gaze },
        breath,
        arms: { down: ARMS_DOWN - breath * 0.8, elbow: ELBOW + breath * 0.5 },
        mouth,
      };
    },
  };
}

/**
 * A speech-like loudness for a face whose audio this page does not play (the live view of a call): it
 * moves the mouth while the state is `speaking` and is 0 otherwise.
 */
export function speechLevel(nowMs: number): number {
  const s = nowMs / 1000;
  const syllables = Math.max(Math.sin(s * 2 * Math.PI * 3.3), 0);
  const phrase = 0.55 + 0.45 * Math.sin(s * 2 * Math.PI * 0.4);
  return syllables * phrase * 0.7;
}
