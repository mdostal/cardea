// How the shared face driver moves a picture face (PANT-4773). The driver turns a head in space and shapes a
// modelled mouth; a portrait can only be bent a little, so each movement is brought down to this person's own
// measure, softly. A drawn head that jumps looks wrong long before a modelled one does: the head has a highest
// speed and gathers it gently, the lids take their time at the camera's own frame rate, and the lips never move
// faster than a drawn mouth can.
//
// `createPictureMoves` runs inside the Meet page: it is sent as source text, so it uses nothing from outside
// its own body.
import type { FacePose } from './driver.js';
import type { PictureMoves, PicturePose } from './picture-format.js';

/**
 * Turns the driver's pose at `nowMs` into the picture's controls. Call it once a frame. It starts from the
 * neutral rest, where the still picture is, and moves from there. `viewWidth` is how much of the portrait the
 * camera shows.
 */
export function createPictureMoves(
  moves: PictureMoves,
  viewWidth = 2400,
): (pose: FacePose, nowMs: number) => PicturePose {
  // How far each mouth shape carries the lips, in points: what the speed limit counts.
  const REACH = [48, 34, 16, 20];
  const LIPS_PER_SECOND = 290;
  const LIPS_CLOSE_PER_SECOND = 400;
  const OPEN_MS = 30;
  const CLOSE_MS = 60;
  const PRESS_MS = 12;
  const mouth = [0, 0, 0, 0];
  let press = 0;
  // How far one degree of turn, nod and roll carries the face on a picture 1280 points wide, and the head's
  // highest speed there and how fast it is reached, a second: about two points a frame at 15 frames.
  const CARRY = [4.4, 4.4, 3.4].map((x) => (x * 2400) / viewWidth);
  const HEAD_SPEED = 31;
  const HEAD_GATHER = 120;
  /** The most time one frame may move the head by, in ms: after a late frame it goes on, it does not jump to catch up. */
  const HEAD_FRAME_MS = 75;
  const head = [0, 0, 0];
  const headSpeed = [0, 0, 0];
  const goal = [0, 0, 0];
  // The lids: a blink the driver begins is carried out whole, in two frames down and three up at the least.
  const LID_DOWN_MS = 110;
  const LID_UP_MS = 210;
  let lid = 0;
  let closing = false;
  let blinked = false;
  // The hair hangs on a slack spring behind the head.
  let hang: number | undefined;
  let speed = 0;
  let last: number | undefined;
  const part = (x: unknown) => Math.min(Math.max(Number(x) || 0, 0), 1);
  const within = (x: number, limit: number) => Math.min(Math.max(x, -limit), limit);
  /** Follows small movements fully and comes to rest at the limit. */
  const soft = (x: number, limit: number) => (limit > 0 ? limit * Math.tanh(x / limit) : 0);
  const size = (v: number[]) => Math.hypot(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0);

  return (pose, now) => {
    const dt = last === undefined ? 0 : Math.min(Math.max(now - last, 0), 1000);
    last = now;
    const w = pose.weights;
    const [aa, ih, ou, ee, oh] = [part(w.aa), part(w.ih), part(w.ou), part(w.ee), part(w.oh)];
    const pressed = part(w.pressed);
    // The driver names its shapes by letter: `ih` is the sound of "see", `ee` the one of "bed".
    // Round lips are a small part of what the voice reading gives, and the easiest to miss: they count for more.
    const raw = [1.35 * aa + 0.5 * ee + 0.4 * oh + 0.08 * ih, 2 * ou + 1.4 * oh, ih + 0.45 * ee];
    // The leading shape takes more of the mouth, so that sounds look different from each other.
    const sum = raw.reduce((a, x) => a + x, 0);
    const sharp = raw.map((x) => x ** 1.7);
    const all = sharp.reduce((a, x) => a + x, 0);
    const [open0 = 0, round = 0, wide0 = 0] = sharp.map((x) => (all > 0 ? part((x / all) * sum ** 0.75) : 0));
    // An s or an f is said through lips that stay a little apart.
    // Between two sounds, and for the lips of an m, b or p, the mouth shuts faster than it changes shape.
    const shut = Math.max(pressed, sum < 0.02 && !w.hiss ? 0.6 : 0);
    const wideWant = Math.max(wide0 * (1 - 0.5 * round), 0.34 * part(w.hiss) * (1 - round));
    const want = [open0, round, wideWant, 0].map((x, i) => part(x) * (1 - pressed) * (moves.mouth[i] ?? 0));
    const step = want.map((x, i) => {
      const from = mouth[i] ?? 0;
      const slow = x > from ? OPEN_MS : CLOSE_MS + (PRESS_MS - CLOSE_MS) * shut;
      return (x - from) * (1 - Math.exp(-dt / slow));
    });
    const reach = step.reduce((total, x, i) => total + Math.abs(x) * (REACH[i] ?? 0), 0);
    const fastest = LIPS_PER_SECOND + (LIPS_CLOSE_PER_SECOND - LIPS_PER_SECOND) * shut;
    const share = Math.min(1, (fastest * dt) / 1000 / Math.max(reach, 1e-6));
    step.forEach((x, i) => {
      mouth[i] = (mouth[i] ?? 0) + x * share;
    });
    press += (pressed - press) * (1 - Math.exp(-dt / 40));
    const [ah = 0, oo = 0, wide = 0, ff = 0] = mouth;
    const open = Math.min(1, ah + oo + wide + ff);

    // The head goes where the driver looks, and brakes in time to stop there.
    const aim = [
      soft(pose.yaw * 0.5, moves.turn),
      soft(-pose.pitch * 0.3, moves.nod),
      soft(pose.roll * 0.25, moves.roll),
    ];
    for (let left = Math.min(dt, HEAD_FRAME_MS); left > 0; left -= 8) {
      const h = Math.min(left, 8) / 1000;
      const way = [0, 0, 0];
      for (let i = 0; i < 3; i++) {
        goal[i] = (goal[i] ?? 0) + ((aim[i] ?? 0) * (CARRY[i] ?? 1) - (goal[i] ?? 0)) * (1 - Math.exp(-h / 0.12));
        way[i] = (goal[i] ?? 0) - (head[i] ?? 0);
      }
      const far = size(way);
      const pace = Math.min(far * 5, HEAD_SPEED, Math.sqrt(HEAD_GATHER * far));
      const turn = way.map((x, i) => (far > 1e-6 ? (x / far) * pace : 0) - (headSpeed[i] ?? 0));
      const gather = Math.min(1, (HEAD_GATHER * h) / Math.max(size(turn), 1e-6));
      for (let i = 0; i < 3; i++) {
        headSpeed[i] = (headSpeed[i] ?? 0) + (turn[i] ?? 0) * gather;
        head[i] = (head[i] ?? 0) + (headSpeed[i] ?? 0) * h;
      }
    }
    const [turn = 0, nod = 0, roll = 0] = head.map((x, i) => x / (CARRY[i] ?? 1));
    const pull = turn * 3.2 + roll * 4;
    if (hang === undefined) hang = pull;
    for (let left = dt; left > 0; left -= 8) {
      const h = Math.min(left, 8) / 1000;
      speed += (-(hang - pull) * 30 - speed * 4.6) * h;
      hang += speed * h;
    }

    const blink = part(w.blink);
    if (blink > 0 && !blinked && dt > 0) closing = true;
    blinked = blink > 0;
    if (closing) {
      lid = Math.min(1, lid + Math.min(dt / LID_DOWN_MS, 0.5));
      if (lid > 0.999) closing = false;
    } else lid = Math.max(0, lid - Math.min(dt / LID_UP_MS, 0.3));
    // Down softly at both ends; up at once by a third, so that no opening eye stands as a slit for a frame.
    const lids = closing || lid > 0.999 ? lid * lid * (3 - 2 * lid) : lid ** 1.3;

    // At rest the face is neutral; a smile is an action, and gives way to the mouth while it speaks.
    const smiling = part(part(w.smile) * 1.25);
    const neu = 1 - smiling;
    return {
      // The last slit of a closing eye is a hard line of white and colour in a drawn face: the lids meet there.
      closed: lids > 0.8 ? 1 : lids,
      ah,
      oo,
      ee: wide,
      ff,
      mm: 0.3 * press * Math.max(0, 1 - 4 * open),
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
