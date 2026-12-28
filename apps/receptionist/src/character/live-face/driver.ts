// What moves the live face (PANT-3170, PANT-3422): the conversation state sets an expression the face blends
// into over 300 ms, the voice's own sound shapes the mouth (aa, ih, ou, ee, oh or closed, from
// `createVoiceAnalyser`), stress in the voice lifts the brows and nods the head, and the face blinks and
// moves its eyes at natural times, more at the end of a phrase. Everything random comes from the seed.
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
  // Each state's expression and head pose; anything not named is 0.
  const PRESETS: Record<string, { w: Record<string, number>; yaw?: number; pitch?: number; roll?: number }> = {
    idle: { w: { smile: 0.12 } },
    listening: { w: { smile: 0.18, browUp: 0.15, eyesWide: 0.1 }, pitch: 3, roll: -2 },
    thinking: { w: { browDown: 0.35, frown: 0.05 }, yaw: -8, pitch: -5, roll: 5 },
    speaking: { w: { smile: 0.2, browUp: 0.05 } },
    pleased: { w: { smile: 0.85, browUp: 0.3 }, pitch: 2 },
    sorry: { w: { frown: 0.5, browUp: 0.45 }, pitch: 6, roll: -3 },
    confused: { w: { browUp: 0.6, frown: 0.15, browDown: 0.1 }, roll: 9, yaw: 4 },
    goodbye: { w: { smile: 0.65, browUp: 0.2 }, pitch: 2 },
  };
  // Feelings that stay as a trace while the face speaks after them.
  const MOODS = ['pleased', 'sorry', 'confused', 'goodbye'];
  const MOOD_TRACE = 0.35;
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
  const pose = { yaw: 0, pitch: 0, roll: 0 };
  // The expression blend: where it started, where it goes, and when it started.
  let from: { w: Record<string, number>; yaw: number; pitch: number; roll: number } | undefined;
  let blendStart: number | undefined;
  let base = { yaw: 0, pitch: 0, roll: 0 };
  let jaw = 0;
  // The mouth shapes, eased towards each voice reading as it comes.
  const shapes: Record<string, number> = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  let voice: FaceVoice | undefined;
  let voiceAt = -1;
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

  const approach = (from: number, to: number, dt: number, tau: number) =>
    from + (to - from) * (1 - Math.exp(-dt / tau));
  const target = (name: string) => {
    const preset = PRESETS[name] ?? { w: {} };
    const trace = name === 'speaking' && mood ? PRESETS[mood] : undefined;
    if (!trace) return preset;
    const mix = (a: number | undefined, b: number | undefined) => (a ?? 0) * (1 - MOOD_TRACE) + (b ?? 0) * MOOD_TRACE;
    const w: Record<string, number> = {};
    for (const control of EXPRESSION) w[control] = mix(preset.w[control], trace.w[control]);
    return {
      w,
      yaw: mix(preset.yaw, trace.yaw),
      pitch: mix(preset.pitch, trace.pitch),
      roll: mix(preset.roll, trace.roll),
    };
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
    stress = approach(stress, speaking && voice ? Math.min(Math.max(voice.stress ?? 0, 0), 1) : 0, dt, 120);
  };
  const lookAt = (x: number, y: number) => {
    gazeTarget.x = x;
    gazeTarget.y = y;
  };
  // A new place to look, by state: mostly at the camera, up and aside when thinking.
  const glance = (now: number) => {
    const towards = state === 'listening' ? 0.75 : state === 'thinking' ? 0.2 : 0.55;
    if (random() < towards) lookAt(0, 0);
    else if (state === 'thinking') lookAt((random() < 0.5 ? -1 : 1) * (0.3 + random() * 0.3), 0.25 + random() * 0.25);
    else lookAt((random() * 2 - 1) * 0.45, (random() * 2 - 1) * 0.25);
    nextGaze = now + 1200 + random() * 2600;
  };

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
      for (const control of EXPRESSION) w[control] = weights[control] ?? 0;
      from = { w, ...base };
      blendStart = last;
      state = next;
    },
    setLoudness(level: number) {
      loudness = Number.isFinite(level) ? Math.min(Math.max(level, 0), 1) : 0;
    },
    setVoice(frame: FaceVoice, now: number) {
      if (!frame || !Number.isFinite(now)) return;
      advanceMouth(now);
      voice = frame;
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
        from = { w: { ...goal.w }, yaw: goal.yaw ?? 0, pitch: goal.pitch ?? 0, roll: goal.roll ?? 0 };
      }
      if (blendStart === undefined) blendStart = now;
      const t = Math.min(Math.max((now - blendStart) / BLEND_MS, 0), 1);
      const s = t * t * (3 - 2 * t);
      const blend = (a: number | undefined, b: number | undefined) => (a ?? 0) + ((b ?? 0) - (a ?? 0)) * s;
      advanceMouth(now);
      const open = Math.min(
        SHAPES.reduce((sum, shape) => sum + (shapes[shape] ?? 0), 0),
        1,
      );
      for (const control of EXPRESSION) {
        let w = blend(from.w[control], goal.w[control]);
        // The mouth's own expression gives way a little to the shapes while speaking, but stays as a trace.
        if (control === 'smile' || control === 'frown') w *= 1 - 0.35 * open;
        if (control === 'browUp') w = Math.min(1, w + stress * 0.25);
        weights[control] = w;
      }
      base = {
        yaw: blend(from.yaw, goal.yaw),
        pitch: blend(from.pitch, goal.pitch),
        roll: blend(from.roll, goal.roll),
      };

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
        blink = b < 70 ? b / 70 : b < 190 ? 1 - (b - 70) / 120 : 0;
        if (b >= 190) {
          blinkStart = -1;
          nextBlink = now + 2500 + random() * 3000;
        }
      }
      weights.blink = blink;

      // The eyes jump (fast) to a new place every one to four seconds; the head follows a little.
      if (nextGaze === undefined) nextGaze = now + 800 + random() * 1500;
      if (now >= nextGaze) glance(now);
      gaze.x = approach(gaze.x, gazeTarget.x, dt, 30);
      gaze.y = approach(gaze.y, gazeTarget.y, dt, 30);
      weights.lookLeft = Math.max(-gaze.x, 0);
      weights.lookRight = Math.max(gaze.x, 0);
      weights.lookUp = Math.max(gaze.y, 0);
      weights.lookDown = Math.max(-gaze.y, 0);

      // A slow sway on top of the state's pose, so the face never freezes; stress dips the head.
      const sway = now / 1000;
      pose.yaw = approach(pose.yaw, base.yaw - gaze.x * 3 + Math.sin(sway * 0.7) * 2.5, dt, 400);
      pose.pitch = approach(
        pose.pitch,
        base.pitch + gaze.y * 2 + Math.sin(sway * 0.53 + 1) * 1.5 + mouth * 2 - stress * 3,
        dt,
        stress > 0.05 ? 150 : 300,
      );
      pose.roll = approach(pose.roll, base.roll + Math.sin(sway * 0.41 + 2) * 1.2, dt, 400);
      return { weights: { ...weights }, yaw: pose.yaw, pitch: pose.pitch, roll: pose.roll };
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
  permanent: boolean;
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
  /** Records how long a live frame took to draw; a frame over budget switches the camera to stills. */
  record(nowMs: number, renderMs: number): void;
  /** Records that a camera frame was produced (live or still), for frame-interval numbers. */
  tick(nowMs: number): void;
  stats(): FrameBudgetStats;
}

/**
 * The 15 fps budget: a live frame that takes longer than `budgetMs` to draw, or a page starved for a while
 * (`STARVED_OF` of the last `STARVED_WINDOW` frames came more than two budgets after the one before), puts
 * the camera on still images for `cooldownMs`; after `maxFallbacks` falls it stays on stills for the rest of
 * the meeting. One late frame is not a miss: the page stalls once whenever it decodes the next reply's audio
 * or loads the model, and still images would not have come sooner.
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
  const renders: number[] = [];
  const intervals: number[] = [];
  let frames = 0;
  let misses = 0;
  let fallbacks = 0;
  let stillsUntil = -1;
  let permanent = false;
  let lastTick: number | undefined;
  let lastInterval = 0;
  /** Whether each of the last frame intervals was starved, newest last. */
  const late: boolean[] = [];
  const push = (list: number[], value: number) => {
    list.push(value);
    if (list.length > KEEP) list.shift();
  };
  const fallBack = (now: number) => {
    fallbacks += 1;
    stillsUntil = now + cooldownMs;
    if (fallbacks >= maxFallbacks) permanent = true;
  };
  const pct = (list: number[], p: number) => {
    if (list.length === 0) return 0;
    const sorted = [...list].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p + 0.5))] ?? 0;
  };
  return {
    live(now: number) {
      return !permanent && now >= stillsUntil;
    },
    record(now: number, renderMs: number) {
      frames += 1;
      push(renders, renderMs);
      late.push(lastInterval > budgetMs * 2);
      if (late.length > STARVED_WINDOW) late.shift();
      const starved = late.filter(Boolean).length >= STARVED_OF;
      if (renderMs > budgetMs || starved) {
        misses += 1;
        late.length = 0;
        fallBack(now);
      }
    },
    tick(now: number) {
      if (lastTick !== undefined) {
        lastInterval = now - lastTick;
        push(intervals, lastInterval);
      }
      lastTick = now;
    },
    stats() {
      return {
        frames,
        misses,
        fallbacks,
        onStills: permanent || (lastTick ?? 0) < stillsUntil,
        permanent,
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
