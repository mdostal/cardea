// The website's face (PANT-3713): Doorway, the character Cardea comes with, drawn as the page's own SVG and
// moved by the operator UI's face code (the shared face driver, the 2D layer picker, the listening nod and
// the made-up voice). The picture is in the page and reads without this script; the script adds the state
// buttons, the movement, and a 3D view that is fetched only when a visitor asks for it. Under reduced motion
// the face changes expression and mouth and does not move.
import { createFaceDriver, type FacePose } from '../../../receptionist/src/character/live-face/driver';
import { type LayeredFrame, layeredFace } from '../../../receptionist/src/character/live-face/layered';
import { pretendVoice } from '../live/face-motion';

/** The variants the page's SVG draws. */
const PARTS = {
  eyes: ['open', 'closed', 'wide', 'squint'],
  brows: ['neutral', 'raised', 'furrowed'],
  mouth: ['X', 'B', 'C', 'D', 'E', 'F'],
} as const;

/** Each mouth shape as the three bars' heights (left, middle, right) and how far the outer bars move in. */
export const MOUTHS: Record<string, { heights: [number, number, number]; inward: number }> = {
  X: { heights: [6, 10, 6], inward: 0 },
  B: { heights: [7, 9, 7], inward: -1.5 },
  C: { heights: [9, 14, 9], inward: 0 },
  D: { heights: [11, 19, 11], inward: 0 },
  E: { heights: [10, 16, 10], inward: 1.5 },
  F: { heights: [8, 12, 8], inward: 2.5 },
};
const BAR_X = [19, 29, 39] as const;
const BAR_MIDDLE = 46;
/** How far a full smile lifts the outer bars, in the picture's units (64 high). */
const SMILE_LIFT = 3;
/** Long enough for the opening smile to be over, so a still face rests in its state's own expression. */
const SETTLE_MS = 1500;
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
const DARK = '(prefers-color-scheme: dark)';

/** Shows the one variant of a part the frame picked and hides the others. */
function show(svg: SVGSVGElement, part: string, name: string | undefined): void {
  for (const el of svg.querySelectorAll<SVGElement>(`[data-${part}]`)) {
    if (el.getAttribute(`data-${part}`) === name) el.removeAttribute('display');
    else el.setAttribute('display', 'none');
  }
}

/** Sets the three bars for a mouth shape, lifted at the sides by the smile. */
function mouth(svg: SVGSVGElement, letter: string | undefined, smile: number): void {
  const shape = MOUTHS[letter ?? 'X'] ?? MOUTHS.X;
  if (!shape) return;
  svg.querySelectorAll<SVGRectElement>('[data-bar]').forEach((bar, i) => {
    const height = shape.heights[i] ?? 6;
    const side = i === 0 ? 1 : i === 2 ? -1 : 0;
    const lift = side === 0 ? 0 : Math.min(Math.max(smile, 0), 1) * SMILE_LIFT;
    bar.setAttribute('x', String((BAR_X[i] ?? 29) + side * shape.inward));
    bar.setAttribute('y', String(BAR_MIDDLE - height / 2 - lift));
    bar.setAttribute('height', String(height));
  });
}

/** Draws one frame: the picked eyes, brows and mouth, and the features moved by the head and the gaze. */
function draw(svg: SVGSVGElement, frame: LayeredFrame, pose: FacePose): void {
  show(svg, 'eyes', frame.eyes);
  show(svg, 'brows', frame.brows);
  mouth(svg, frame.mouth, Number(pose.weights.smile) || 0);
  // The features move inside the doorway; the arch itself stays still, as the logo's rules ask.
  const features = svg.querySelector<SVGGElement>('[data-features]');
  if (features) {
    const x = frame.head.x * 64;
    const y = frame.head.y * 64;
    features.setAttribute(
      'transform',
      `translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${frame.head.roll.toFixed(2)} 32 36)`,
    );
  }
  const eyes = svg.querySelector<SVGGElement>('[data-gaze]');
  if (eyes)
    eyes.setAttribute('transform', `translate(${(frame.gaze.x * 64).toFixed(2)} ${(frame.gaze.y * 64).toFixed(2)})`);
}

/** The face on the page, or nothing when the page has none. */
export function startFace(root: ParentNode = document): (() => void) | undefined {
  const figure = root.querySelector<HTMLElement>('[data-face]');
  const svg = figure?.querySelector<SVGSVGElement>('svg[data-face-picture]');
  if (!figure || !svg) return undefined;
  const buttons = [...figure.querySelectorAll<HTMLButtonElement>('button[data-state]')];
  const status = figure.querySelector<HTMLElement>('[data-face-status]');
  const reducedQuery = matchMedia(REDUCED_MOTION);
  let state = 'idle';
  let driver = createFaceDriver(Math.floor(Math.random() * 1e9) + 1);
  let id = 0;
  let onScreen = true;
  let gone = false;
  let scene: { draw(pose: FacePose, now: number, still: boolean): void; dispose(): void } | undefined;

  const pose = (now: number) => {
    if (state === 'speaking') driver.setVoice(pretendVoice(now), now);
    return driver.update(now);
  };
  /** A new driver already blended into the state, drawn still: the only frame under reduced motion. */
  const settle = () => {
    const now = performance.now();
    driver = createFaceDriver(Math.floor(Math.random() * 1e9) + 1);
    driver.setState(state);
    driver.update(now - SETTLE_MS);
    // The mouth follows a reading only from the next one on, so the still "aa" is read a moment earlier.
    if (state === 'speaking')
      driver.setVoice({ level: 0.4, voiced: true, aa: 0.8, ih: 0, ou: 0, ee: 0, oh: 0 }, now - 100);
    const p = driver.update(now);
    if (reducedQuery.matches) {
      Object.assign(p, { yaw: 0, pitch: 0, roll: 0 });
      Object.assign(p.weights, { blink: 0, lookLeft: 0, lookRight: 0, lookUp: 0, lookDown: 0 });
    }
    draw(svg, layeredFace(p, PARTS, true), p);
    scene?.draw(p, now, true);
  };
  const running = () => !gone && onScreen && !document.hidden && !reducedQuery.matches;
  const tick = (now: number) => {
    id = 0;
    if (!running()) return;
    const p = pose(now);
    draw(svg, layeredFace(p, PARTS, false), p);
    scene?.draw(p, now, false);
    id = requestAnimationFrame(tick);
  };
  const wake = () => {
    if (id === 0 && running()) id = requestAnimationFrame(tick);
  };

  const choose = (wanted: string) => {
    state = state === wanted ? 'idle' : wanted;
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.state === state));
    figure.dataset.faceState = state;
    driver.setState(state);
    if (reducedQuery.matches) settle();
    else wake();
  };
  for (const b of buttons) {
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => choose(b.dataset.state ?? 'idle'));
  }
  const controls = figure.querySelector<HTMLElement>('[data-face-controls]');
  if (controls) controls.hidden = false;

  const watcher =
    'IntersectionObserver' in window
      ? new IntersectionObserver((entries) => {
          onScreen = entries.some((e) => e.isIntersecting);
          wake();
        })
      : undefined;
  watcher?.observe(figure);
  const onVisibility = () => wake();
  document.addEventListener('visibilitychange', onVisibility);
  const onMotion = () => {
    settle();
    wake();
  };
  reducedQuery.addEventListener('change', onMotion);

  // 3D: fetched only when asked for, and offered only where the browser can draw it.
  const toggle = figure.querySelector<HTMLButtonElement>('button[data-face-3d]');
  const stage = figure.querySelector<HTMLElement>('[data-face-stage]');
  let observer: ResizeObserver | undefined;
  const say = (text: string) => {
    if (status) status.textContent = text;
  };
  const close3d = () => {
    observer?.disconnect();
    observer = undefined;
    scene?.dispose();
    scene = undefined;
    stage?.replaceChildren();
    if (stage) stage.hidden = true;
    svg.removeAttribute('display');
    if (toggle) {
      toggle.textContent = 'Show in 3D';
      toggle.setAttribute('aria-pressed', 'false');
    }
  };
  const open3d = async () => {
    if (!toggle || !stage) return;
    toggle.disabled = true;
    say('Loading the 3D face…');
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    stage.replaceChildren(canvas);
    stage.hidden = false;
    try {
      const { openDoorway } = await import('./three');
      const opened = await openDoorway(canvas, matchMedia(DARK).matches);
      if (gone) {
        opened.dispose();
        return;
      }
      scene = opened;
      const fit = () => {
        const box = stage.getBoundingClientRect();
        opened.resize(
          Math.max(1, Math.round(box.width)),
          Math.max(1, Math.round(box.height)),
          Math.min(devicePixelRatio || 1, 2),
        );
      };
      fit();
      observer = new ResizeObserver(fit);
      observer.observe(stage);
      canvas.addEventListener('webglcontextlost', () => {
        close3d();
        say('The 3D face stopped; showing the picture.');
      });
      svg.setAttribute('display', 'none');
      toggle.textContent = 'Show in 2D';
      toggle.setAttribute('aria-pressed', 'true');
      say('Showing the face in 3D.');
      settle();
      wake();
    } catch {
      close3d();
      say('This browser could not draw the 3D face; the picture stays.');
    } finally {
      toggle.disabled = false;
    }
  };
  if (toggle && stage && 'WebGLRenderingContext' in window) {
    toggle.hidden = false;
    toggle.setAttribute('aria-pressed', 'false');
    toggle.addEventListener('click', () => {
      if (scene) {
        close3d();
        say('Showing the picture.');
      } else void open3d();
    });
  }

  settle();
  wake();
  return () => {
    gone = true;
    if (id) cancelAnimationFrame(id);
    watcher?.disconnect();
    document.removeEventListener('visibilitychange', onVisibility);
    reducedQuery.removeEventListener('change', onMotion);
    close3d();
  };
}
