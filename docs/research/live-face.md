Checked 19 December 2026 (PANT-3170). The live face is the prototype that the GNM v4 study (PANT-3002, PR #342) recommended and the operator approved, with Ember first: the character's own rigged model on the Google Meet camera, in place of its still pictures. How it behaves and how to turn it on is in [meetings.md](../meetings.md#joining-by-link-with-a-browser-bot); this page holds the measurements.

## What was built

- `character.live-face` (`apps/receptionist/src/character/live-face/`) reads the character's glTF, GLB or VRM model (positions, normals, base colours and textures, dense or sparse morph targets, VRM 0.x and 1.0 expressions and head bone), binds its morphs to nine face controls (smile, frown, brows up and down, eyes wide, blink, jaw open, mouth round and wide), and sends the page a compact payload.
- On the page, a small WebGL renderer draws the model into the camera's 1280×720 canvas at 15 fps. A driver eases the controls towards the expression of the current `character.state`, opens the jaw with the loudness of the voice, blinks and moves the head a little.
- A frame budget of 67 ms decides between the face and the stills: a frame that takes longer to draw, or a page starved for a while (4 of the last 8 frames more than two budgets apart), puts the camera on the stills for 5 seconds. Then 15 frames are drawn out of sight, and the face is shown again when all of them were in time (PANT-4773). Each minute of live frames takes one fall back; from three falls on the rests are 1, 2, 4, 8 and at most 10 minutes long.
- The model comes with the character (D66, D65–D67), from its maker's adapter. Until a maker supplies one, the stand-in is the GNM OpenXR head (Apache 2.0), converted to GLB by `../cardea-ops/scripts/research/gnm-openxr-head-glb.mjs`: 17,821 vertices in 6 parts, 68 expression morphs on each part (408 in all), every face control bound. The camera says "Test model: GNM OpenXR head (Apache 2.0), not the character" while it is drawn.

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

## Mouth shapes from the voice (PANT-3422)

Checked 24 December 2026. The mouth now follows the sound of the voice, not only its loudness:

- `createVoiceAnalyser` (`apps/receptionist/src/character/live-face/voice.ts`) reads the newest 32 ms of the voice being played. It downsamples to about 12 kHz and finds the pitch by autocorrelation, so breath and noise, which have no pitch, are not voiced. It then finds the first two formants from a 12th-order LPC envelope and picks among the five VRM mouth shapes (aa, ih, ou, ee, oh) or closed. Silence in the newest 10 ms closes the mouth at once, even while the rest of the window still holds the vowel. It works from the sound alone, so it fits every voice adapter and language. `phonemeVisemes` turns timed phonemes into the same shapes for an adapter that has them; they are never required.
- The Meet page reads it every 33 ms (30 times a second) while the live face is drawn, on its own timer. The 15 fps camera frame and its budget are unchanged, and so is the fallback to the stills.
- The driver eases the shapes: they open over about 35 ms and close over 12 ms in silence, so the lips meet within 80 ms of the voice stopping. An expression change blends over 300 ms (smoothstep). After a feeling (pleased, sorry, confused, goodbye), speaking keeps 35% of it as a trace. Stress in the voice (louder and higher than it has lately been) lifts the brows and dips the head a little. The eyes jump to a new place every one to four seconds, and the head follows slightly. The face blinks every 2.5 to 5.5 seconds, and the end of a phrase (180 ms quiet after half a second of speech) brings a blink 70% of the time and a glance 50% of the time. All of it comes from the driver's seed.
- The shapes and gaze bind to VRM 1.0 and 0.x presets, VRoid (`Fcl_MTH_A`…), VRChat (`vrc.v_aa`…), ARKit (`jawOpen`, `mouthFunnel`, `mouthPucker`, `mouthSmileLeft`, `mouthStretch*`, `mouthLowerDown*`, `eyeLook*`) and OpenXR names. A model with the shapes is moved by them. A model with a jaw only keeps jawOpen, mouthRound and mouthWide, filled from the same shapes.

The cost of one mouth reading (2048 samples) is 0.07 ms in Node and 0.05 ms in the page, 1.5–2 ms of page time a second at 30 readings a second. Bench on the same M4 Max with Google Chrome headless and the GNM head, 10 seconds a pass, the voice singing a, i, u, e and o in turn:

| pass | live frames | render p50 ms | render p95 ms | render max ms | interval p50 ms | interval p95 ms | misses | fallbacks | mouth reading ms |
|---|---|---|---|---|---|---|---|---|---|
| idle | 136 | 1.3 | 6.5 | 7.7 | 71.0 | 165.0 | 0 | 0 | 0.056 |
| 7 busy threads | 71 | 0.1 | 2.2 | 2.6 | 77.0 | 197.9 | 1 | 1 | 0.045 |

Frames stay far inside the 67 ms budget. As before, a loaded host starves the page now and then and the stills cover it. `--sheet <png>` draws the model saying each vowel, from the sung vowel through the analyser and the driver. On the GNM head the five mouths are clearly apart: a open, i flat and spread, u small and rounded, e half open and wide, o open and rounded.

Not done: speaker normalisation (the vowel targets are an adult voice; formants scaled by 1.15, as for a higher voice, still read right), and eye bones (gaze moves eye morphs; a model with eye bones only gets the head's small turn).

Not measured yet:

- **The operator's machine.** The numbers above are from the agent's build machine, not the operator's. To measure there, run this with headed desktop Chrome:

  ```bash
  npx tsx apps/receptionist/scripts/research/live-face-bench.ts --model <gnm_openxr_head.glb> --channel chrome --headed
  ```
- **A recorded Meet clip.** It has to be made on the operator's own desktop Chrome, with the operator in the meeting and the recording announced, never in a container or headless browser. Set `CARDEA_LIVE_FACE_TEST_MODEL` and `{"meet_camera": "character.live-face"}` on the receptionist and run `cardea meetings join`.

## Tests

- `apps/receptionist/test/character/live-face.test.ts` covers the model reader, the control binding, the payload and framing, loading from the character or the test model, the driver, the frame budget, and the page kit script running with nothing from its module.
- `apps/receptionist/test/character/live-face-voice.test.ts` (PANT-3422) checks that synthetic formant vowels at 48, 24 and 16 kHz and two voice pitches pick their shapes. It checks that silence, breath and noise keep the mouth closed and that it closes within 80 ms of the voice stopping. It also covers the 200–400 ms expression blend and the trace of a feeling while speaking, stress, a recorded sequence giving the same poses with the same seed, blinks and glances at phrase ends, and the name bindings.
- `apps/receptionist/test/adapters/meet-browser-camera.test.ts` covers the setting, the choice between stills and live face, and the order of the page scripts on join.
- `apps/receptionist/test/adapters/meet-browser/live-face-camera.test.ts` runs headless Chromium on a fake Meet page. It checks that the model replaces the stills, that the test-model notice is drawn, that the mouth moves with the voice, that frames over budget bring the stills back, and that a page without WebGL keeps the stills.
