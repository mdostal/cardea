// The 2D face (PANT-3430): the shared face driver's pose, drawn from the character's separate layers (body,
// eyes, brows, mouth shapes). The same control names move the 3D face and this one, so one driver serves
// both: blinks close the eyes, the voice's shapes pick a mouth, the brows and smile follow the state, gaze
// shifts the eyes, and the head turns, nods and tilts a little. Cardea makes no art (D65): the layers come
// from the character format and its adapters.
//
// `layeredFace` runs inside the Meet page as well as the operator UI: it is sent as source text, so it uses
// nothing from outside its own body (no imports, no module constants) and only plain JavaScript.

/** The pose fields this reads; a `FacePose` from `createFaceDriver` fits. */
export interface LayeredPose {
  weights: Record<string, number>;
  yaw: number;
  pitch: number;
  roll: number;
}

/** Which layer images the character has: eye and brow variants by name, mouth shapes by letter. */
export interface LayeredParts {
  eyes?: readonly string[];
  brows?: readonly string[];
  mouth?: readonly string[];
}

export interface LayeredFrame {
  /** The eye, brow and mouth images to draw; undefined when the character has none of that part. */
  eyes: string | undefined;
  brows: string | undefined;
  mouth: string | undefined;
  /**
   * Head movement on the screen: a shift right and down as a fraction of the picture's height, and a
   * clockwise tilt in degrees. The pose is the 3D face's: on screen, yaw turns right, pitch nods up and roll
   * tilts anticlockwise.
   */
  head: { x: number; y: number; roll: number };
  /**
   * Where the eyes look, right and down as a fraction of the picture's height, on top of the head's own movement.
   * The pose's left and right are the face's own: its right is the viewer's left.
   */
  gaze: { x: number; y: number };
}

/**
 * Picks the layers for a pose. Eyes: closed in a blink, wide when surprised or listening hard, squinting in a
 * broad smile, otherwise open. Brows: furrowed, raised or neutral. Mouth: the loudest of the voice's shapes
 * (aa D, ee B, ih C, oh E, ou F), an open jaw from loudness alone C or D, otherwise closed (X, or A). A
 * variant the character lacks falls back to the nearest one it has. `reduced` drops the head movement, the
 * gaze and the blinks (prefers-reduced-motion) and keeps the expression and the mouth.
 */
export function layeredFace(pose: LayeredPose, parts: LayeredParts = {}, reduced = false): LayeredFrame {
  const w = (name: string) => {
    const v = Number(pose.weights[name]);
    return Number.isFinite(v) ? Math.min(Math.max(v, 0), 1) : 0;
  };
  const pick = (have: readonly string[] | undefined, wanted: readonly string[]) => {
    if (!have) return undefined;
    for (const name of wanted) if (have.includes(name)) return name;
    return have[0];
  };

  const blink = reduced ? 0 : w('blink');
  const eyes =
    blink >= 0.5
      ? ['closed', 'squint', 'open']
      : w('eyesWide') >= 0.08 || w('browUp') >= 0.9
        ? ['wide', 'open']
        : w('smile') >= 0.5
          ? ['squint', 'open']
          : ['open'];
  const brows =
    w('browDown') >= 0.2 ? ['furrowed', 'neutral'] : w('browUp') >= 0.55 ? ['raised', 'neutral'] : ['neutral'];

  // The mouth: each shape's nearest neighbours, for a character that has only some of them.
  const NEAR: Record<string, string[]> = {
    D: ['D', 'C', 'E', 'B', 'X', 'A'],
    B: ['B', 'C', 'D', 'X', 'A'],
    C: ['C', 'B', 'D', 'X', 'A'],
    E: ['E', 'F', 'D', 'C', 'X', 'A'],
    F: ['F', 'E', 'G', 'B', 'X', 'A'],
    X: ['X', 'A', 'B'],
  };
  const shapes: [string, string][] = [
    ['aa', 'D'],
    ['ee', 'B'],
    ['ih', 'C'],
    ['oh', 'E'],
    ['ou', 'F'],
  ];
  let best = '';
  let bestWeight = 0.12;
  for (const [control, letter] of shapes) {
    const v = w(control);
    if (v > bestWeight) {
      best = letter;
      bestWeight = v;
    }
  }
  const jaw = w('jawOpen');
  const mouth = best || (jaw > 0.45 ? 'D' : jaw > 0.15 ? 'C' : 'X');

  const head = reduced
    ? { x: 0, y: 0, roll: 0 }
    : {
        x: (Number(pose.yaw) || 0) * 0.002,
        y: -(Number(pose.pitch) || 0) * 0.003,
        roll: -(Number(pose.roll) || 0) || 0,
      };
  const gaze = reduced
    ? { x: 0, y: 0 }
    : { x: (w('lookLeft') - w('lookRight')) * 0.012, y: (w('lookDown') - w('lookUp')) * 0.008 };
  return {
    eyes: pick(parts.eyes, eyes),
    brows: pick(parts.brows, brows),
    mouth: pick(parts.mouth, NEAR[mouth] ?? ['X', 'A']),
    head,
    gaze,
  };
}
