// What moves the live face (PANT-3170): the conversation state sets an expression the face eases into,
// the voice's loudness opens the mouth, and the face blinks and sways a little on its own.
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

export interface FaceDriver {
  setState(state: string): void;
  /** The voice's loudness right now, 0..1; 0 when nothing is playing. */
  setLoudness(level: number): void;
  update(nowMs: number): FacePose;
  readonly state: string;
}

/** Builds the driver for one face. `seed` keeps blinks and sway repeatable in tests. */
export function createFaceDriver(seed = 1): FaceDriver {
  const CONTROLS = ['smile', 'frown', 'browUp', 'browDown', 'eyesWide', 'blink', 'jawOpen', 'mouthRound', 'mouthWide'];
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
  let state = 'idle';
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
  let mouth = 0;
  let syllable = 0;
  let nextBlink: number | undefined;
  let blinkStart = -1;

  const approach = (from: number, to: number, dt: number, tau: number) =>
    from + (to - from) * (1 - Math.exp(-dt / tau));

  return {
    get state() {
      return state;
    },
    setState(next: string) {
      if (PRESETS[next]) state = next;
    },
    setLoudness(level: number) {
      loudness = Number.isFinite(level) ? Math.min(Math.max(level, 0), 1) : 0;
    },
    update(now: number): FacePose {
      const dt = last === undefined ? 1000 : Math.min(Math.max(now - last, 0), 1000);
      last = now;
      const preset = PRESETS[state] ?? { w: {} };
      for (const control of CONTROLS) {
        if (control === 'blink' || control === 'jawOpen' || control === 'mouthRound' || control === 'mouthWide')
          continue;
        weights[control] = approach(weights[control] ?? 0, preset.w[control] ?? 0, dt, 220);
      }
      // The mouth follows the voice quickly, closes a little slower, and alternates rounded and wide shapes.
      const open = Math.min(loudness * 1.4, 1);
      mouth = approach(mouth, open, dt, open > mouth ? 45 : 90);
      syllable += dt * (0.5 + loudness * 6);
      const shape = Math.sin(syllable / 140);
      weights.jawOpen = mouth * 0.85;
      weights.mouthRound = mouth * Math.max(shape, 0) * 0.6;
      weights.mouthWide = mouth * Math.max(-shape, 0) * 0.5;

      // Blink every three to five seconds, a quick close and a slower open.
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
      weights.blink = blink;

      // A slow sway on top of the state's pose, so the face never freezes.
      const sway = now / 1000;
      pose.yaw = approach(pose.yaw, (preset.yaw ?? 0) + Math.sin(sway * 0.7) * 2.5, dt, 400);
      pose.pitch = approach(pose.pitch, (preset.pitch ?? 0) + Math.sin(sway * 0.53 + 1) * 1.5 + mouth * 2, dt, 300);
      pose.roll = approach(pose.roll, (preset.roll ?? 0) + Math.sin(sway * 0.41 + 2) * 1.2, dt, 400);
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
