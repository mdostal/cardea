// How the shared face driver moves a picture face (PANT-4773). The driver turns a head in space and shapes a
// modelled mouth; a portrait can only be bent a little, so each movement is brought down to this person's own
// measure, softly, and the lips never move faster than a drawn mouth can without jumping.
//
// `createPictureMoves` runs inside the Meet page: it is sent as source text, so it uses nothing from outside
// its own body.
import type { FacePose } from './driver.js';
import type { PictureMoves, PicturePose } from './picture-format.js';

/** Turns the driver's pose at `nowMs` into the picture's controls. Call it once a frame. */
export function createPictureMoves(moves: PictureMoves): (pose: FacePose, nowMs: number) => PicturePose {
  // How far each mouth shape carries the lips, in points: what the speed limit counts.
  const REACH = [48, 34, 16, 20];
  const LIPS_PER_SECOND = 255;
  const OPEN_MS = 30;
  const CLOSE_MS = 60;
  const mouth = [0, 0, 0, 0];
  // The hair hangs on a slack spring behind the head.
  let hang: number | undefined;
  let speed = 0;
  let last: number | undefined;
  const part = (x: unknown) => Math.min(Math.max(Number(x) || 0, 0), 1);
  const within = (x: number, limit: number) => Math.min(Math.max(x, -limit), limit);
  /** Follows small movements fully and comes to rest at the limit. */
  const soft = (x: number, limit: number) => (limit > 0 ? limit * Math.tanh(x / limit) : 0);

  return (pose, now) => {
    const dt = last === undefined ? 0 : Math.min(Math.max(now - last, 0), 1000);
    last = now;
    const w = pose.weights;
    const [aa, ih, ou, ee, oh] = [part(w.aa), part(w.ih), part(w.ou), part(w.ee), part(w.oh)];
    // The driver names its shapes by letter: `ih` is the sound of "see", `ee` the one of "bed".
    // Round lips are a small part of what the voice reading gives, and the easiest to miss: they count for more.
    const round = part(1.6 * ou + 1.1 * oh);
    const want = [part(aa + 0.5 * ee + 0.4 * oh + 0.08 * ih), round, part(ih + 0.45 * ee) * (1 - 0.5 * round), 0].map(
      (x, i) => x * (moves.mouth[i] ?? 0),
    );
    const step = want.map((x, i) => {
      const from = mouth[i] ?? 0;
      return (x - from) * (1 - Math.exp(-dt / (x > from ? OPEN_MS : CLOSE_MS)));
    });
    const reach = step.reduce((sum, x, i) => sum + Math.abs(x) * (REACH[i] ?? 0), 0);
    const share = Math.min(1, (LIPS_PER_SECOND * dt) / 1000 / Math.max(reach, 1e-6));
    step.forEach((x, i) => {
      mouth[i] = (mouth[i] ?? 0) + x * share;
    });
    const [ah = 0, oo = 0, wide = 0, ff = 0] = mouth;
    const open = Math.min(1, ah + oo + wide + ff);

    const turn = soft(pose.yaw * 0.5, moves.turn);
    const nod = soft(-pose.pitch * 0.3, moves.nod);
    const roll = soft(pose.roll * 0.25, moves.roll);
    const pull = turn * 3.2 + roll * 4;
    if (hang === undefined) hang = pull;
    for (let left = dt; left > 0; left -= 8) {
      const h = Math.min(left, 8) / 1000;
      speed += (-(hang - pull) * 30 - speed * 4.6) * h;
      hang += speed * h;
    }

    // At rest the face is neutral; a smile is an action, and gives way to the mouth while it speaks.
    const smiling = part(part(w.smile) * 1.25);
    const neu = 1 - smiling;
    return {
      closed: part(w.blink),
      ah,
      oo,
      ee: wide,
      ff,
      mm: 0,
      smile: smiling * moves.smile * (1 - 0.5 * open),
      neu,
      rel: (1 - open) * neu,
      // The driver holds the brows a little up at rest; the portrait's own are at rest already.
      brow: Math.max(-0.5 * moves.brow, Math.min(1, (part(w.browUp) - 0.25) * 1.7 - part(w.browDown)) * moves.brow),
      turn,
      nod,
      roll,
      // The driver's right is the face's own right, the viewer's left.
      gx: within((part(w.lookLeft) - part(w.lookRight)) * 1.4, 1) * moves.gaze[0],
      gy: within((part(w.lookDown) - part(w.lookUp)) * 1.5, 1) * moves.gaze[1],
      br: (part(w.breathe) * 2 - 1) * moves.breath,
      sway: within((hang - pull) * 2, moves.sway),
    };
  };
}
