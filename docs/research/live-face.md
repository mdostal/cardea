Checked 19 December 2026 (PANT-3170). The live face is the prototype that the GNM v4 study (PANT-3002, PR #342) recommended and the operator approved, with Ember first: the character's own rigged model on the Google Meet camera, in place of its still pictures. How it behaves and how to turn it on is in [meetings.md](../meetings.md#joining-by-link-with-a-browser-bot); this page holds the measurements.

## What was built

- `character.live-face` (`apps/receptionist/src/character/live-face/`) reads the character's glTF, GLB or VRM model (positions, normals, base colours and textures, dense or sparse morph targets, VRM 0.x and 1.0 expressions and head bone), binds its morphs to nine face controls (smile, frown, brows up and down, eyes wide, blink, jaw open, mouth round and wide), and sends the page a compact payload.
- On the page, a small WebGL renderer draws the model into the camera's 1280×720 canvas at 15 fps. A driver eases the controls towards the expression of the current `character.state`, opens the jaw with the loudness of the voice, blinks and moves the head a little.
- A frame budget of 67 ms decides between the face and the stills: a frame that takes longer to draw, or a page starved for a while (4 of the last 8 frames more than two budgets apart), puts the camera on the stills for 5 seconds; after the third fall it stays on them.
- The model comes with the character (D66, D65–D67), from its maker's adapter. Until a maker supplies one, the stand-in is the GNM OpenXR head (Apache 2.0), converted to GLB by `scripts/research/gnm-openxr-head-glb.mjs`: 17,821 vertices in 6 parts, 68 expression morphs on each part (408 in all), every face control bound. The camera says "Test model: GNM OpenXR head (Apache 2.0), not the character" while it is drawn.

## Frame times

`apps/receptionist/scripts/research/live-face-bench.ts` draws a model with the joiner's own page scripts on a fake Meet page (no Google page is loaded), for 20 seconds with nothing else running and again with a busy thread on every core. The state cycles through listening, thinking, speaking (with a voice) and idle. Render time is the time the page spends drawing a live frame; the GPU may finish part of the work later, so the frame interval is the number that shows whether the camera keeps 15 fps.

The agent's build machine (Apple M4 Max, 14 cores, Google Chrome 159 headless with its Metal GPU), GNM head:

| pass | live frames | render p50 ms | render p95 ms | render max ms | interval p50 ms | interval p95 ms | misses | fallbacks |
|---|---|---|---|---|---|---|---|---|
| idle | 276 | 1.7 | 2.1 | 2.8 | 71.2 | 150.3 | 0 | 0 |
| 14 busy threads | 174 | 3.2 | 4.1 | 6.6 | 99.9 | 152.6 | 1 | 1 |

- Drawing the head costs a few milliseconds, far inside the budget, even with every core busy.
- With every core busy, the page itself is starved: frames come about 100 ms apart (10 fps) and the camera fell back to the stills once, for 5 seconds. The fallback works under a loaded host.
- The first bench run counted every single late frame as a miss and fell back three times in 20 seconds even when idle: the page stalls once when it loads the model and once when it decodes each reply's audio. Those stalls are not the face's fault and stills would not have come sooner, so a miss now needs a page starved for a while. This change is in the same pull request.

Not measured yet:

- **The operator's machine.** The numbers above are from the agent's build machine, not the operator's. To measure there, run this with headed desktop Chrome:

  ```bash
  npx tsx apps/receptionist/scripts/research/live-face-bench.ts --model <gnm_openxr_head.glb> --channel chrome --headed
  ```
- **A recorded Meet clip.** It has to be made on the operator's own desktop Chrome, with the operator in the meeting and the recording announced, never in a container or headless browser. Set `CARDEA_LIVE_FACE_TEST_MODEL` and `{"meet_camera": "character.live-face"}` on the receptionist and run `cardea meetings join`.

## Tests

- `apps/receptionist/test/character/live-face.test.ts` covers the model reader, the control binding, the payload and framing, loading from the character or the test model, the driver, the frame budget, and the page kit script running with nothing from its module.
- `apps/receptionist/test/adapters/meet-browser-camera.test.ts` covers the setting, the choice between stills and live face, and the order of the page scripts on join.
- `apps/receptionist/test/adapters/meet-browser/live-face-camera.test.ts` runs headless Chromium on a fake Meet page. It checks that the model replaces the stills, that the test-model notice is drawn, that the mouth moves with the voice, that frames over budget bring the stills back, and that a page without WebGL keeps the stills.
