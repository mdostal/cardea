# Research brief: what a face really does today

30 December 2026, `dev` at 551e52c2c. Looked at and measured on one desktop computer with a graphics card, in Chromium on a local page running the
production camera scripts. Not in a real Meet, not with Chrome Stable. Paths are under `apps/receptionist/src/`. `MB/` is
`adapters/channel/meet-browser/`, `LF/` is `character/live-face/`.

## Short answer

| | Works | Missing |
|---|---|---|
| Graphics chip | gamescope gives Chrome the chip where it is installed: 14.9 fps, 0.24 core | nobody says which one was got; the check for "too slow" is blind; installers bring no display |
| 3D | mouth, eyes, blink, brows, head | neck, body, wings, tail, breathing; states look nearly alike |
| Framing | whole figure in the middle, plain colour or picture behind | head and shoulders; a setting |
| Choice on the page | still, 2D or 3D per assistant, at once | a default 2D face, making one, a preview with the voice |
| Proof | a live check with two seats measures sound | nothing records the picture the other guest gets |

## Facts the plan rests on

1. **States** (`character/states.ts`): idle, listening, thinking, speaking, pleased, sorry, confused, goodbye. No greeting, no surprise.
2. **Only the head bone moves in a meeting** (`LF/model.ts:495`, `LF/renderer.ts:383,432`): one weight per point, `aHead`. The page draws with
   three.js in code of its own (`apps/operator-ui/src/live/face-scene.ts`), and moves the head too. The driver that decides weights and pose
   (`LF/driver.ts`) is shared already.
3. **The example dragon** has root, body, neck, head and two wing bones, no tail bone, ARKit shapes, no recorded animations. Turning wings, body, neck and
   head outside the product gave clean pictures; the tail bent by a formula held to 16 degrees.
4. **Expressions are weak.** Badge and ring taken away, listening and pleased differ in 17% of the figure's pixels, while listening differs from itself
   2.5 seconds later in 11%.
5. **The fallback measures the page's own script** (`LF/driver.ts:380`), 0.5 ms, not the picture. At 9.5 frames a second it reported nothing.
   Nobody calls `cardeaCamera.liveFace()` (`MB/meet-page.ts:1025`), and "no WebGL" is dropped in silence.
6. **2D is not cheap without a chip**: 2.6 to 3.5 cores in software against 0.23 with one.
7. **Framing** is one centre and radius (`LF/payload.ts:38`). Another value gave a good head-and-shoulders picture. The ring has a fixed radius of 262
   (`MB/meet-page.ts:209,557`) and would cut through a large head.
8. **Display** (`MB/display.ts`): adapters `gamescope-headless`, `xvfb`, `existing`, `desktop`. The join refuses headless Chrome on purpose, so a small device needs
   a display that has the chip and X11.
9. **There is no default 2D face in the product.** The core ships a logo picture. The website has one, the Doorway with eyes, brows and mouths in 2D and 3D
   (`apps/operator-ui/src/site-face/`). Its spoken mouth is an ellipse at a fixed spot.
10. **The page**: a fresh install says "Wears no face". An own face means a linked maker account or a typed folder path. "Moving face" always draws 3D
    (`apps/operator-ui/src/screens/MovingFace.tsx:26`). Nowhere is the meeting's tile shown before a meeting.
11. **Sizes**: the canvas is 1280x720 at 15 frames; the guest got 960 or 640 wide.

## Measured, one face, voice playing

| Where | Drawing | Frames a second | Cores |
|---|---|---:|---:|
| Desktop, chip | 3D | 14.9 | 0.24 |
| Desktop, software, 4 threads | 3D | 9.5 | 4.9 |
| Desktop, software, 4 threads | 2D | 14.3 | 2.6 |
| Raspberry Pi 5, Xvfb | 3D | 2.7 | 3.0 |
| Raspberry Pi 5, weston headless with Xwayland | 3D | 15.1 | 0.71 |

The Pi's numbers were taken with the mouth shut and are to be taken again.

## inconsistency_risk_signals

- D66 says the core makes no character art; a default 2D face and a builder come close to that line.
- Stories PANT-3428 to 3432 are done, and their tests use a small test head and software drawing.
- Two drawings of the same model, one for the page and one for the meeting.
