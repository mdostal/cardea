// What moves the live face (PANT-3170, PANT-3422): the conversation state sets an expression the face blends
// into over 300 ms, the voice's own sound shapes the mouth (aa, ih, ou, ee, oh or closed, from
// `createVoiceAnalyser`), stress in the voice lifts the brows and nods the head, and the face blinks and
// moves its eyes at natural times, more at the end of a phrase. The head follows the eyes on a soft spring, takes
// a new bearing now and then, nods while it listens and beats time while it speaks; the body breathes, the neck
// and chest come after the head, and wings, ears and tail have a life of their own (PANT-4483). Everything random
// comes from the seed.
//
// At rest the face is neutral and a smile is an action (PANT-4681): one as the face first appears (unless it is
// listening or thinking by then), one with `pleased` and `goodbye`, easing off as it speaks after either. No other state smiles, and one that begins ends
// the smile that is on.
//
// Both functions here run inside the Meet page: they are sent as source text, so they use nothing from
// outside their own bodies (no imports, no module constants) and only plain JavaScript.

export interface FacePose {
  /** Control weights, 0..1, keyed by control name. */
  weights: Record<string, number>;
  /** Head turn in degrees. */
  yaw: number;
  pitch: number;
  roll: number;
  /**
   * The body under and around the head (PANT-4483), each part's own turn in degrees: `body`, `neck` (both carry
   * the head, whose own turn above is the whole of it), `wingLeft`, `wingRight`, `earLeft`, `earRight` (roll
   * raises them, whichever side they are on) and `tail1` to `tail4`. A model without a part leaves it out.
   */
  parts?: Record<string, FaceTurn>;
  /** How far breathing lifts the body, in parts of the framed head's radius. */
  lift?: number;
}

export interface FaceTurn {
  yaw: number;
  pitch: number;
  roll: number;
}

/** What the driver reads from the voice: a `VoiceFrame` from `createVoiceAnalyser`, or one made from phonemes. */
export interface FaceVoice {
  level: number;
  voiced: boolean;
  aa: number;
  ih: number;
  ou: number;
  ee: number;
  oh: number;
  stress?: number;
  /** Lips together and hissing sounds, 0..1, for a face that can show them (`pressed` and `hiss` in its weights). */
  pressed?: number;
  hiss?: number;
}

export interface FaceDriver {
  setState(state: string): void;
  /**
   * The voice's loudness right now, 0..1; 0 when nothing is playing. Opens the jaw only, for a page that
   * cannot read the voice's sound; `setVoice` replaces it.
   */
  setLoudness(level: number): void;
  /** The newest reading of the voice, taken at `nowMs`; call it 30 times a second or more while it plays. */
  setVoice(frame: FaceVoice, nowMs: number): void;
  update(nowMs: number): FacePose;
  readonly state: string;
}

/** Builds the driver for one face. `seed` keeps blinks, gaze and sway repeatable in tests. */
export function createFaceDriver(seed = 1): FaceDriver {
  const CONTROLS = [
    'smile',
    'frown',
    'browUp',
    'browDown',
    'eyesWide',
    'blink',
    'jawOpen',
    'mouthRound',
    'mouthWide',
    'aa',
    'ih',
    'ou',
    'ee',
    'oh',
    'lookLeft',
    'lookRight',
    'lookUp',
    'lookDown',
  ];
  // The controls an expression sets; the rest come from the voice, blinks and gaze.
  const EXPRESSION = ['smile', 'frown', 'browUp', 'browDown', 'eyesWide'];
  const SHAPES = ['aa', 'ih', 'ou', 'ee', 'oh'];
  // Each state's expression, and its bearing: the head's turn (yaw to the viewer's right, pitch up), how far the
  // body leans in, and how the ears and wings are held, in degrees. Anything not named is 0.
  interface Bearing {
    w: Record<string, number>;
    yaw?: number;
    pitch?: number;
    roll?: number;
    lean?: number;
    ears?: number;
    wings?: number;
  }
  const BEARING = ['yaw', 'pitch', 'roll', 'lean', 'ears', 'wings'] as const;
  const PRESETS: Record<string, Bearing> = {
    idle: { w: { browUp: 0.25 } },
    listening: {
      w: { browUp: 0.5, eyesWide: 0.3 },
      yaw: 3,
      pitch: 1,
      roll: -6,
      lean: 4,
      ears: 13,
      wings: 2,
    },
    thinking: { w: { browDown: 0.34, browUp: 0.12 }, yaw: -12, pitch: 7, roll: 7, lean: -2, ears: -7, wings: -3 },
    speaking: { w: { browUp: 0.48 }, yaw: 2, lean: 1, ears: 4, wings: 3 },
    pleased: { w: { smile: 0.85, browUp: 0.62 }, pitch: 3, roll: 4, lean: 2, ears: 12, wings: 13 },
    sorry: { w: { frown: 0.85, browUp: 0.75 }, yaw: -3, pitch: -8, roll: -5, lean: -3, ears: -12, wings: -10 },
    confused: {
      w: { browUp: 0.7, eyesWide: 0.15, frown: 0.3, browDown: 0.12 },
      roll: 11,
      yaw: 4,
      lean: 1,
      ears: 6,
      wings: -2,
    },
    goodbye: { w: { smile: 0.75, browUp: 0.45 }, pitch: 1, roll: -4, lean: 2, ears: 8, wings: 16 },
  };
  // Feelings that stay as a trace while the face speaks after them.
  const MOODS = ['pleased', 'sorry', 'confused', 'goodbye'];
  const MOOD_TRACE = 0.35;
  // A smile of its own, soft in and soft out: how strong, how long in all, and how long it comes and goes. The
  // opening one is over within 1.5 s; the one left from a mood only goes, from as strong as it was.
  const MOOD_SMILE_MS = 1600;
  let smile = { strength: 0.6, ms: 1400, rise: 400, fall: 600 };
  let smileStart: number | undefined;
  // The states a smile may run on in; any other ends it with the blend into that state.
  const SMILE_STATES = ['idle', 'speaking', 'pleased', 'goodbye'];
  // An expression change blends over this long (smoothstep).
  const BLEND_MS = 300;
  // A voice reading older than this counts as silence.
  const VOICE_STALE_MS = 150;
  let state = 'idle';
  let mood: string | undefined;
  let loudness = 0;
  let last: number | undefined;
  let rng = seed >>> 0 || 1;
  const random = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 4294967296;
  };
  const weights: Record<string, number> = {};
  for (const control of CONTROLS) weights[control] = 0;
  // The expression as it stands before the voice changes it, so a blend from it does not count the voice twice.
  const shown: Record<string, number> = {};
  // The expression blend: where it started, where it goes, and when it started.
  let from: Bearing | undefined;
  let blendStart: number | undefined;
  const base = { yaw: 0, pitch: 0, roll: 0, lean: 0, ears: 0, wings: 0 };
  let jaw = 0;
  // The mouth shapes, eased towards each voice reading as it comes.
  const shapes: Record<string, number> = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  let voice: FaceVoice | undefined;
  let voiceAt = -1;
  let pressed = 0;
  let mouthAt: number | undefined;
  let stress = 0;
  // Phrases: when the voice began and was last heard, and whether this phrase's end was marked.
  let phraseStart = -1;
  let lastVoiced = -1;
  let phraseEnded = true;
  let nextBlink: number | undefined;
  let blinkStart = -1;
  const gaze = { x: 0, y: 0 };
  const gazeTarget = { x: 0, y: 0 };
  let nextGaze: number | undefined;
  // How far eyes at their limit are turned, in degrees, and how much they hold the viewer against the head.
  const EYE_DEGREES = 32;
  let hold = 1;

  // The head on a soft spring: it starts slowly, passes its goal by a hair and settles, as a neck does.
  const spring = { yaw: 0, pitch: 0, roll: 0, vYaw: 0, vPitch: 0, vRoll: 0 };
  let settled = false;
  /** A bearing of its own that the head takes for a while, so it is never held in one place. */
  const posture = { yaw: 0, pitch: 0, roll: 0 };
  let nextPosture: number | undefined;
  /** The eyes lead; the head sets out a moment later. */
  const follow = { x: 0, y: 0 };
  let nodStart = -1;
  let nodSize = 0;
  let nextNod: number | undefined;
  let beat = 0;
  let stressed = false;
  // Breathing: where in the breath it is (0..1), and the body that comes after the head.
  let breath = 0;
  const body = { yaw: 0, roll: 0, lean: 0 };
  const neck = { yaw: 0, pitch: 0, roll: 0 };
  // Ears, wings and tail: held as the state holds them, with a flick, a flutter and a swing of their own.
  const held = { ears: 0, wings: 0 };
  const flick = { left: -1, right: -1 };
  let nextFlick: number | undefined;
  let flutterStart = -1;
  let nextFlutter: number | undefined;
  let tailPhase = 0;
  let energy = 0;

  const clamp = (value: number, limit: number) => Math.min(Math.max(value, -limit), limit);
  /** A slow wandering between -1 and 1 that does not repeat to the eye. */
  const wander = (seconds: number, which: number) =>
    (Math.sin(seconds * 0.61 + which * 1.7) +
      Math.sin(seconds * 1.07 + which * 2.9) * 0.6 +
      Math.sin(seconds * 1.73 + which) * 0.3) /
    1.9;
  const approach = (from: number, to: number, dt: number, tau: number) =>
    from + (to - from) * (1 - Math.exp(-dt / tau));
  const target = (name: string) => {
    const preset = PRESETS[name] ?? { w: {} };
    const trace = name === 'speaking' && mood ? PRESETS[mood] : undefined;
    if (!trace) return preset;
    const mix = (a: number | undefined, b: number | undefined) => (a ?? 0) * (1 - MOOD_TRACE) + (b ?? 0) * MOOD_TRACE;
    const w: Record<string, number> = {};
    // The smile is left out: after `pleased` it goes on as a short action and then rests, not as a held trace.
    for (const control of EXPRESSION) w[control] = control === 'smile' ? 0 : mix(preset.w[control], trace.w[control]);
    const mixed: Bearing = { w };
    for (const name of BEARING) mixed[name] = mix(preset[name], trace[name]);
    return mixed;
  };
  const shapeOf = (frame: FaceVoice, shape: string) =>
    shape === 'aa'
      ? frame.aa
      : shape === 'ih'
        ? frame.ih
        : shape === 'ou'
          ? frame.ou
          : shape === 'ee'
            ? frame.ee
            : frame.oh;
  const voiced = (at: number) => voice?.voiced === true && at - voiceAt <= VOICE_STALE_MS;
  // Moves the mouth from the last reading to `at`: open quickly, change shape a little slower, and close
  // fast in silence so the lips meet within 80 ms of the voice stopping.
  const advanceMouth = (at: number) => {
    if (mouthAt === undefined || at <= mouthAt) {
      mouthAt = mouthAt === undefined ? at : mouthAt;
      return;
    }
    const dt = Math.min(at - mouthAt, 1000);
    mouthAt = at;
    const speaking = voiced(at);
    for (const shape of SHAPES) {
      const want = speaking && voice ? Math.min(Math.max(Number(shapeOf(voice, shape)) || 0, 0), 1) : 0;
      const now = shapes[shape] ?? 0;
      shapes[shape] = approach(now, want, dt, want > now ? 35 : speaking ? 45 : 12);
    }
    stress = approach(stress, speaking && voice ? Math.min(Math.max(Number(voice.stress) || 0, 0), 1) : 0, dt, 120);
  };
  const lookAt = (x: number, y: number) => {
    gazeTarget.x = x;
    gazeTarget.y = y;
  };
  // A new place to look, by state: mostly at the camera, up and aside when thinking.
  const glance = (now: number) => {
    // Away from the viewer only now and then, and never for long.
    const towards = state === 'thinking' ? 0.12 : state === 'idle' ? 0.6 : state === 'speaking' ? 0.68 : 0.78;
    const away = gazeTarget.x !== 0 || gazeTarget.y !== 0;
    if (random() < (away && state !== 'thinking' ? 1 : towards)) {
      // At the camera, with the small jumps eyes make between somebody's eyes and mouth.
      lookAt((random() * 2 - 1) * 0.07, (random() * 2 - 1) * 0.05);
    } else if (state === 'thinking') {
      // Mostly to the side the head is turned to; a look the other way is small and does not turn it back.
      const x = 0.45 + random() * 0.4;
      lookAt(random() < 0.75 ? x : -x * 0.45, 0.35 + random() * 0.45);
    } else lookAt((random() < 0.5 ? -1 : 1) * (0.3 + random() * 0.4), (random() * 2 - 1) * 0.35);
    const glancing = state !== 'thinking' && Math.abs(gazeTarget.x) > 0.2;
    nextGaze =
      now + (glancing ? 350 + random() * 450 : state === 'listening' ? 900 + random() * 2400 : 700 + random() * 1700);
  };
  /** A bump that rises and falls once while `t` runs from 0 to 1. */
  const bump = (t: number) => (t <= 0 || t >= 1 ? 0 : Math.sin(Math.PI * t) ** 2);

  return {
    get state() {
      return state;
    },
    setState(next: string) {
      if (!PRESETS[next] || next === state) return;
      if (MOODS.includes(next)) mood = next;
      else if (next === 'idle') mood = undefined;
      // Blend from wherever the face is now, so a change in the middle of a blend does not jump.
      const w: Record<string, number> = {};
      for (const control of EXPRESSION) w[control] = shown[control] ?? 0;
      from = { ...base, w };
      blendStart = last;
      if (last !== undefined) {
        if (!SMILE_STATES.includes(next)) smile.strength = 0;
        else if (next === 'speaking' && (state === 'pleased' || state === 'goodbye')) {
          smile = { strength: shown.smile ?? 0, ms: MOOD_SMILE_MS, rise: 0, fall: MOOD_SMILE_MS };
          smileStart = last;
        }
      }
      state = next;
    },
    setLoudness(level: number) {
      loudness = Number.isFinite(level) ? Math.min(Math.max(level, 0), 1) : 0;
    },
    setVoice(frame: FaceVoice, now: number) {
      if (!frame || !Number.isFinite(now)) return;
      advanceMouth(now);
      voice = frame;
      pressed = Math.max(pressed, Math.min(Number(frame.pressed) || 0, 1));
      voiceAt = now;
      if (frame.voiced) {
        if (lastVoiced < 0 || now - lastVoiced > 300) phraseStart = now;
        lastVoiced = now;
        phraseEnded = false;
      }
    },
    update(now: number): FacePose {
      const dt = last === undefined ? 1000 : Math.min(Math.max(now - last, 0), 1000);
      last = now;
      const goal = target(state);
      if (from === undefined) {
        // The first frame takes the state's expression as it is.
        from = { ...goal, w: { ...goal.w } };
      }
      if (blendStart === undefined) blendStart = now;
      const t = Math.min(Math.max((now - blendStart) / BLEND_MS, 0), 1);
      const s = t * t * (3 - 2 * t);
      const blend = (a: number | undefined, b: number | undefined) => (a ?? 0) + ((b ?? 0) - (a ?? 0)) * s;
      advanceMouth(now);
      if (smileStart === undefined) {
        smileStart = now;
        if (!SMILE_STATES.includes(state)) smile.strength = 0;
      }
      const soft = (part: number) => {
        const p = Math.min(Math.max(part, 0), 1);
        return p * p * (3 - 2 * p);
      };
      const smiled = now - smileStart;
      const smiling =
        smile.strength * (smile.rise > 0 ? soft(smiled / smile.rise) : 1) * soft((smile.ms - smiled) / smile.fall);
      const open = Math.min(
        SHAPES.reduce((sum, shape) => sum + (shapes[shape] ?? 0), 0),
        1,
      );
      for (const control of EXPRESSION) {
        let w = blend(from.w[control], goal.w[control]);
        if (control === 'smile') w = Math.max(w, smiling);
        shown[control] = w;
        // The mouth's own expression gives way a little to the shapes while speaking, but stays as a trace.
        if (control === 'smile' || control === 'frown') w *= 1 - 0.35 * open;
        if (control === 'browUp') w = Math.min(1, w + stress * 0.25);
        weights[control] = w;
      }
      for (const name of BEARING) base[name] = blend(from[name], goal[name]);

      // The mouth: the voice's shapes when a reading is fresh, otherwise the loudness opening the jaw. Both
      // ways fill both sets of mouth controls; the model's payload keeps the shapes when it can make them,
      // or jawOpen, mouthRound and mouthWide when it cannot.
      const fromVoice = voice !== undefined && now - voiceAt <= VOICE_STALE_MS * 2;
      const level = fromVoice ? 0 : Math.min(loudness * 1.4, 1);
      jaw = approach(jaw, level, dt, level > jaw ? 45 : 90);
      const aa = shapes.aa ?? 0;
      const ih = shapes.ih ?? 0;
      const ou = shapes.ou ?? 0;
      const ee = shapes.ee ?? 0;
      const oh = shapes.oh ?? 0;
      weights.aa = Math.min(1, aa + jaw * 0.85);
      weights.ih = ih;
      weights.ou = ou;
      weights.ee = ee;
      weights.oh = oh;
      weights.jawOpen = Math.min(1, jaw * 0.85 + aa * 0.85 + oh * 0.5 + ee * 0.35 + ih * 0.2 + ou * 0.15);
      weights.mouthRound = Math.min(1, ou * 0.9 + oh * 0.6);
      weights.mouthWide = Math.min(1, ih * 0.8 + ee * 0.6);
      const heard = voice !== undefined && now - voiceAt <= VOICE_STALE_MS ? voice : undefined;
      // The lips meet for a moment only: a reading between two frames counts for the next one.
      weights.pressed = heard ? pressed : 0;
      pressed = 0;
      weights.hiss = Math.min(Math.max(Number(heard?.hiss) || 0, 0), 1);
      const mouth = Math.max(open, jaw);

      // The end of a phrase (the voice quiet for 180 ms after half a second or more of speech) brings a
      // blink and a glance more often than not.
      const speaking = voiced(now);
      if (!phraseEnded && !speaking && lastVoiced >= 0 && now - lastVoiced >= 180) {
        phraseEnded = true;
        if (lastVoiced - phraseStart >= 500) {
          if (blinkStart < 0 && random() < 0.7) nextBlink = now + 40 + random() * 140;
          if (random() < 0.5) nextGaze = now + random() * 150;
        }
      }

      // Blink every two and a half to five and a half seconds, a quick close and a slower open.
      if (nextBlink === undefined) nextBlink = now + 1500 + random() * 2000;
      if (blinkStart < 0 && now >= nextBlink) blinkStart = now;
      let blink = 0;
      if (blinkStart >= 0) {
        const b = now - blinkStart;
        blink = b < 70 ? b / 70 : b < 110 ? 1 : b < 250 ? 1 - (b - 110) / 140 : 0;
        if (b >= 250) {
          blinkStart = -1;
          // Now and then two in a row.
          nextBlink = now + (random() < 0.14 ? 120 : 2300 + random() * 3000);
        }
      }
      weights.blink = blink;

      // The eyes jump (fast) to a new place every one to four seconds; the head follows a little.
      if (nextGaze === undefined) nextGaze = now + 800 + random() * 1500;
      if (now >= nextGaze) glance(now);
      gaze.x = approach(gaze.x, gazeTarget.x, dt, 30);
      gaze.y = approach(gaze.y, gazeTarget.y, dt, 30);
      // The eyes stay on the viewer while the head turns under them, as eyes do; thinking lets them go with it.
      hold = approach(hold, state === 'thinking' ? 0 : 1, dt, 160);
      const eyeX = clamp(gaze.x + (spring.yaw / EYE_DEGREES) * hold, 1);
      const eyeY = clamp(gaze.y - (spring.pitch / EYE_DEGREES) * hold, 1);
      weights.lookLeft = Math.max(-eyeX, 0);
      weights.lookRight = Math.max(eyeX, 0);
      weights.lookUp = Math.max(eyeY, 0);
      weights.lookDown = Math.max(-eyeY, 0);

      // How much is going on: the voice, mostly. It drives the size of what the body does.
      energy = approach(energy, speaking ? 1 : 0, dt, speaking ? 250 : 900);

      // A new bearing every few seconds, sooner and larger while speaking, small while listening.
      if (nextPosture === undefined) nextPosture = now + 600 + random() * 1200;
      if (now >= nextPosture) {
        const size = state === 'speaking' ? 1.3 : state === 'listening' ? 0.6 : state === 'thinking' ? 0.4 : 0.9;
        // Away from where it was, so that every change is one.
        const aside = random() < 0.8 ? (posture.yaw > 0 ? -1 : 1) : random() < 0.5 ? -1 : 1;
        posture.yaw = aside * (3 + random() * 5) * size;
        posture.pitch = (random() * 2 - 1) * 4.5 * size;
        posture.roll = (random() < 0.65 ? -aside : aside) * (1.5 + random() * 4.5) * size;
        nextPosture = now + (state === 'speaking' ? 600 + random() * 1100 : 2000 + random() * 3200);
      }
      // Nods: one or two small ones while listening, one as a goodbye or a pleased answer begins.
      if (nextNod === undefined) nextNod = now + 1800 + random() * 2500;
      if (now >= nextNod) {
        if (state === 'listening' || state === 'goodbye' || state === 'pleased') {
          nodStart = now;
          nodSize = 5 + random() * 4;
        }
        nextNod = now + 2600 + random() * 3600;
      }
      const nodding = nodStart < 0 ? 0 : (now - nodStart) / 950;
      const nod = nodStart < 0 || nodding >= 1 ? 0 : nodSize * (bump(nodding * 2) + 0.55 * bump(nodding * 2 - 0.95));
      // Stress in the voice: the head beats down with it, and tips a little to one side.
      if (stress > 0.35 && !stressed) {
        stressed = true;
        beat = (random() < 0.5 ? -1 : 1) * (1 + random() * 1.5);
      } else if (stress < 0.2) stressed = false;
      beat = approach(beat, 0, dt, 420);

      follow.x = approach(follow.x, gazeTarget.x, dt, 190);
      follow.y = approach(follow.y, gazeTarget.y, dt, 190);
      const seconds = now / 1000;
      // While it speaks the head is never at rest: a quicker wandering on top, as large as the talk is lively.
      const talk = (which: number) => wander(seconds * 2.3, which) * energy;
      // The face's own right is the viewer's left, so looking right turns the head to a smaller yaw.
      const wantYaw = clamp(base.yaw + posture.yaw - follow.x * 9 + wander(seconds, 0) * 2.4 + talk(6) * 5, 17);
      const wantPitch = clamp(
        base.pitch +
          posture.pitch +
          follow.y * 6 +
          wander(seconds, 1) * 1.8 +
          talk(7) * 3.2 +
          mouth * 1.8 -
          stress * 5.5 -
          nod,
        14,
      );
      const wantRoll = clamp(base.roll + posture.roll + beat * 2 + wander(seconds, 2) * 2 + talk(8) * 4, 14);
      if (!settled) {
        settled = true;
        spring.yaw = base.yaw;
        spring.pitch = base.pitch;
        spring.roll = base.roll;
      }
      // Small steps, so the spring is the same at any frame rate; a long gap is walked as a second.
      for (let left = Math.min(dt, 1000); left > 0; left -= 10) {
        const h = Math.min(left, 10) / 1000;
        spring.vYaw += ((wantYaw - spring.yaw) * 52 - spring.vYaw * 11.5) * h;
        spring.vPitch += ((wantPitch - spring.pitch) * 95 - spring.vPitch * 14.5) * h;
        spring.vRoll += ((wantRoll - spring.roll) * 48 - spring.vRoll * 11) * h;
        spring.yaw += spring.vYaw * h;
        spring.pitch += spring.vPitch * h;
        spring.roll += spring.vRoll * h;
      }
      const turn = { yaw: clamp(spring.yaw, 18), pitch: clamp(spring.pitch, 15), roll: clamp(spring.roll, 15) };

      // Breath: about 15 a minute at rest and 22 while speaking, in faster than out.
      breath = (breath + dt / (4000 - energy * 1300)) % 1;
      const fill =
        breath < 0.4
          ? (1 - Math.cos((breath / 0.4) * Math.PI)) / 2
          : (1 + Math.cos(((breath - 0.4) / 0.6) * Math.PI)) / 2;
      weights.breathe = fill;

      // The body comes after the head, a moment later and less far; the neck takes a third of what is left.
      body.yaw = approach(body.yaw, turn.yaw * 0.24, dt, 420);
      body.roll = approach(body.roll, turn.roll * 0.16 + wander(seconds, 3) * 2.2, dt, 480);
      body.lean = approach(body.lean, base.lean, dt, 500);
      neck.yaw = approach(neck.yaw, turn.yaw * 0.3, dt, 160);
      neck.pitch = approach(neck.pitch, turn.pitch * 0.35, dt, 160);
      neck.roll = approach(neck.roll, turn.roll * 0.35, dt, 180);

      // Ears: up when it listens, back when it is sorry, trailing the head's nods, with a flick now and then.
      held.ears = approach(held.ears, base.ears + energy * stress * 6, dt, 160);
      if (nextFlick === undefined) nextFlick = now + 900 + random() * 2200;
      if (now >= nextFlick) {
        const which = random();
        if (which < 0.6) flick.left = now;
        if (which > 0.45) flick.right = now;
        nextFlick = now + 1700 + random() * 3600;
      }
      const flicked = (at: number) => (at < 0 ? 0 : bump((now - at) / 420) * 13 - bump((now - at - 290) / 420) * 5);
      const trail = clamp(-spring.vPitch * 0.09, 9);
      // Wings: they rise with each breath, open on a stressed word, and flutter to settle every few seconds.
      held.wings = approach(held.wings, base.wings + energy * (2 + stress * 7), dt, 220);
      if (nextFlutter === undefined) nextFlutter = now + 2500 + random() * 4000;
      if (now >= nextFlutter) {
        flutterStart = now;
        nextFlutter = now + 5000 + random() * 6500;
      }
      const fluttering = flutterStart < 0 ? 1 : (now - flutterStart) / 1100;
      const flutter = fluttering >= 1 ? 0 : Math.sin(fluttering * Math.PI * 6) * Math.sin(fluttering * Math.PI) * 9;
      const wing = clamp(held.wings + fill * 3.2 + wander(seconds, 5) * 1.8, 24);
      // Tail: a wave that runs to its tip, livelier while it speaks or is pleased.
      const lively = Math.max(energy, state === 'pleased' || state === 'goodbye' ? 1 : 0);
      tailPhase += (dt / 1000) * (1.5 + lively * 1.7);
      const parts: Record<string, FaceTurn> = {
        body: { yaw: body.yaw, pitch: -body.lean - fill * 0.9, roll: body.roll },
        neck: { yaw: neck.yaw, pitch: neck.pitch + body.lean * 0.6, roll: neck.roll },
        wingLeft: { yaw: 0, pitch: 0, roll: wing + flutter },
        wingRight: { yaw: 0, pitch: 0, roll: wing * 0.85 + flutter * 0.9 },
        earLeft: { yaw: 0, pitch: 0, roll: clamp(held.ears + flicked(flick.left) + trail, 28) },
        earRight: { yaw: 0, pitch: 0, roll: clamp(held.ears * 0.9 + flicked(flick.right) + trail, 28) },
      };
      for (let i = 1; i <= 4; i++) {
        const wave = Math.sin(tailPhase - i * 0.75) * (1.2 + i * 1.5) * (1 + lively * 0.5);
        parts[`tail${i}`] = { yaw: Math.sin(tailPhase * 0.63 - i * 0.6) * i * 2.2, pitch: 0, roll: wave };
      }
      return { weights: { ...weights }, ...turn, parts, lift: fill * 0.028 };
    },
  };
}

export interface FrameBudgetStats {
  /** Live frames drawn and how many of them ran over the budget. */
  frames: number;
  misses: number;
  /** How many times the camera fell back to still images, and whether it is on them now. */
  fallbacks: number;
  onStills: boolean;
  /** The falls that still count against the face: a good stretch takes them back one by one. */
  strikes: number;
  /** Set by the camera when drawing failed for good: the stills stay for the rest of the meeting. */
  permanent?: true;
  /** Render time of live frames, in ms. */
  p50: number;
  p95: number;
  max: number;
  /** Time between camera frames, in ms, whatever drew them. */
  intervalP50: number;
  intervalP95: number;
  intervalMax: number;
}

export interface FrameBudget {
  /** Whether the next frame may be drawn live. */
  live(nowMs: number): boolean;
  /** Whether that frame is only a trial after a rest: it is drawn and timed, and the still picture stays on. */
  trying(): boolean;
  /** Records how long a live frame took to draw; a frame over budget switches the camera to stills. */
  record(nowMs: number, renderMs: number): void;
  /** Records that a camera frame was produced (live or still), for frame-interval numbers. */
  tick(nowMs: number): void;
  stats(): FrameBudgetStats;
}

/**
 * The 15 fps budget: a live frame that takes longer than `budgetMs` to draw, or a page starved for a while
 * (`STARVED_OF` of the last `STARVED_WINDOW` frames came more than two budgets after the one before), puts
 * the camera on still images for `cooldownMs`. One late frame is not a miss: the page stalls once whenever it
 * decodes the next reply's audio or loads the model, and still images would not have come sooner.
 *
 * The face comes back once the page keeps time again and `TRIAL_FRAMES` frames drawn out of sight were quick
 * enough, so nobody sees it come and go. Each fall is a strike and every `GOOD_MS` of live frames takes one
 * back. From `maxFallbacks` strikes on the rests are long, twice as long each time up to `MOST_RESTS`
 * cooldowns: a computer that cannot do it is asked ever more seldom, one that was busy for a while gets its
 * face back.
 */
export function createFrameBudget(options: {
  budgetMs: number;
  cooldownMs: number;
  maxFallbacks: number;
}): FrameBudget {
  const { budgetMs, cooldownMs, maxFallbacks } = options;
  const KEEP = 2000;
  // Sent to the page as source: the constants live inside.
  const STARVED_WINDOW = 8;
  const STARVED_OF = 4;
  const TRIAL_FRAMES = 15;
  const GOOD_MS = 60_000;
  const LONG_RESTS = 12;
  const MOST_RESTS = 120;
  const renders: number[] = [];
  const intervals: number[] = [];
  let frames = 0;
  let misses = 0;
  let fallbacks = 0;
  let strikes = 0;
  let stillsUntil = -1;
  /** Frames of the trial still to come before the face is shown again. */
  let trial = 0;
  let goodSince: number | undefined;
  let lastTick: number | undefined;
  let lastInterval = 0;
  /** Whether each of the last frame intervals was starved, newest last: of live frames, and of all frames. */
  const late: boolean[] = [];
  const pace: boolean[] = [];
  const push = (list: number[], value: number) => {
    list.push(value);
    if (list.length > KEEP) list.shift();
  };
  const note = (list: boolean[]) => {
    list.push(lastInterval > budgetMs * 2);
    if (list.length > STARVED_WINDOW) list.shift();
  };
  const starved = (list: boolean[]) => list.filter(Boolean).length >= STARVED_OF;
  const fallBack = (now: number) => {
    fallbacks += 1;
    strikes += 1;
    goodSince = undefined;
    trial = TRIAL_FRAMES;
    const over = strikes - maxFallbacks;
    stillsUntil = now + cooldownMs * (over < 0 ? 1 : Math.min(LONG_RESTS * 2 ** over, MOST_RESTS));
  };
  const pct = (list: number[], p: number) => {
    if (list.length === 0) return 0;
    const sorted = [...list].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p + 0.5))] ?? 0;
  };
  return {
    live(now: number) {
      return now >= stillsUntil && (trial === 0 || !starved(pace));
    },
    trying() {
      return trial > 0;
    },
    record(now: number, renderMs: number) {
      frames += 1;
      push(renders, renderMs);
      note(late);
      if (renderMs > budgetMs || starved(late)) {
        misses += 1;
        late.length = 0;
        fallBack(now);
        return;
      }
      if (trial > 0) {
        trial -= 1;
        return;
      }
      goodSince ??= now;
      if (now - goodSince >= GOOD_MS) {
        strikes = Math.max(0, strikes - 1);
        goodSince = now;
      }
    },
    tick(now: number) {
      if (lastTick !== undefined) {
        lastInterval = now - lastTick;
        push(intervals, lastInterval);
        note(pace);
      }
      lastTick = now;
    },
    stats() {
      return {
        frames,
        misses,
        fallbacks,
        onStills: trial > 0,
        strikes,
        p50: pct(renders, 0.5),
        p95: pct(renders, 0.95),
        max: renders.length ? Math.max(...renders) : 0,
        intervalP50: pct(intervals, 0.5),
        intervalP95: pct(intervals, 0.95),
        intervalMax: intervals.length ? Math.max(...intervals) : 0,
      };
    },
  };
}
