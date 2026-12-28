# Grill record: cardea-s33-installed-app

**Date:** 28 December 2026.

**Reviewer:** one independent agent. It was given the design, the research brief, CLAUDE.md and the decisions doc, and it checked them against `apps/receptionist/src` and `apps/operator-ui/src`. It read only: it ran no tests, opened no windows and changed nothing.

**Scoring:** each finding is scored 0–100, and a finding blocks the plan at 80 or above. All thirteen findings were taken, including those below 80.

**Checks by the planner:** the planner confirmed these findings in the code before changing the plan: G2, G3, G4, G5 and G12, plus the `live-checks.yaml` part of G13.
- G2 (`phone/stored.ts:275`)
- G3 (`phone/stored.ts:249`)
- G4 (`test/adapters/phone/busy-missed.test.ts:54`)
- G5 (`recording/host.ts:260`)
- G12 (`http/routes/health.ts:6`)
- G13 (`docs/live-checks.yaml`; `docs/live-checks.md` does not exist)

| ID | Score | Finding | Evidence | Answer | Where |
|---|---|---|---|---|---|
| G1 | 90 | Cardea's track has no per-frame played time. `play()` sends 8000-byte bursts faster than real time and sends one checkpoint per part. `clearAudio` does not say how much was played. | `phone-plivo/media.ts` around `play()`, line 287 | Taken. Cardea's track is laid by wall clock from the send time and the end of the previous part, at 8 bytes per ms. The checkpoint confirms the end, and `clearAudio` cuts the part. The bed is laid by its own clock. The caller's track is placed by payload timestamps. | design 3.4 "Timing"; `s33-call-sound` |
| G2 | 90 | Gemini Live and LiveKit take the socket raw and skip `mediaBridge`. Their runtimes report no audio. | `adapter.ts:249,280`; `phone/stored.ts:275` | Taken. Only the carrier-speech path is recorded. A raw runtime stays transcript-only and the page says why. `runtimeAudioRecording` is computed per channel and runtime. | design 3.4 "Which calls" |
| G3 | 90 | Recorder, playback and erase are Twilio-only and are chosen per receptionist. | `phone/stored.ts:113-118,249`; `core/main.ts:568-588`; `core/data-handling.ts:66` | Taken. All three sites choose by the call's `channelId`, using the `ErasersByChannel` shape. | design 3.4 "The recorder is chosen per call" |
| G4 | 85 | Changing the guard breaks `busy-missed.test.ts:54`. A greeting from the carrier's `<Speak>` never passes through Cardea. | `busy-missed.test.ts:54`; `streamXml` 333-353; `announcedGreeting` | Taken. The test is rewritten. The announcement goes inside `<Speak>` or through `session.speak`, depending on the greeting path, and both paths are tested. | design 3.4 "The guard has to change first" |
| G5 | 70 | Audio starts at the first handled turn, so the caller's first words are lost. | `recording/host.ts:260` | Taken. Recording starts when the announcement has finished playing. | design 3.4 "From the first word" |
| G6 | 65 | Three cases were left open: a second stream after a failed put-through, a caller's stop request, and the "recorded by your phone company" wording. | `adapter.ts` ~555-560; `detectStopRequest`; `RECORDING_PATH_STATEMENTS.phone` | Taken. The second stream goes on in the same file after a marked gap. A stop request closes the file at once. The Plivo wording becomes "recorded by Cardea on this computer". | design 3.4 "Stop, second stream, wording" |
| G7 | 85 | The terminal command the design said to keep does not exist. No path sets forward targets after the wizard. | `cli/commands/*`; `settings/protected.ts`; `screening-source.ts:69-75`; `browser-operations.ts:354` | Taken. The story is scoped as new work: a protected key, the operations, a pending approval, the browser approval entries and a new `cardea settings forward`. | design 3.3; `s33-put-through-page` |
| G8 | 70 | A copied D141 number goes stale after `forgetNumber`. The loop check covers only one receptionist. Nothing stops a premium-rate target. | `operator-call/number.ts` | Taken. The target stores a reference that is looked up at dial time. The loop check covers every receptionist of the install. A target in another country needs a tick, and premium-rate and short numbers are refused. | design 3.3; D152 (2) |
| G9 | 75 | A title with the call's outcome breaks fixed-title pushes (D77). Without a guard, a handover would give two pushes. | `notify-sw.js:13`; `push/notify.ts` handover set | Taken. The push has a fixed title, "A call ended", and carries only `{kind, id}`. It is skipped after a handover and respects `deliversNow`. | design 3.2 |
| G10 | 75 | The browser cannot tell that no device or channel will alert. | Subscriptions and channels are known only on the server | Taken. A read operation `ui.push.reach` is added on all three surfaces. | design 3.2 |
| G11 | 60 | A list of channel ids is fragile. The D141 operator call runs on `channel.phone-plivo`. | `events/types.ts:516`; `core/operator-call.ts:172` | Taken. An explicit `test` flag is put on the session and stored in a nullable column, with the channel list kept as the fallback for old rows. The operator call is checked and kept off Calls and alerts. Operator-only channels are question Q5. | design 3.1 |
| G12 | 60 | The health route is `/health`. `cardea setup browser --open` already exists. Several installs have several ports. Windows still shows the code screen. | `http/routes/health.ts:6`; `scripts/install:525-544`; D140; PANT-3717 | Taken, all four. | design 3.5 |
| G13 | 50 | An MCP test push lets an agent buzz the phone. The live-checks file is `.yaml`. The call-sound story is large. | `control/exclusions.ts`; `docs/live-checks.yaml` | Taken. `ui.push.test` is browser-only, with a written exclusion. The live checks go to `live-checks.yaml`. The call-sound story is built in three commits: timing, recorder choice, then announcement and guard. | design 3.2, 3.6, 10 |

## What the reviewer found right
- `<Dial>` ends the stream, so recording stops at the put-through as designed.
- On the carrier-speech path, both sides of the call pass through Cardea.
- `deleteLocal` already removes `.wav.part` files.
- The event envelope carries `channel.id`, so push and notices can leave tests out.
- Stopping the recording at the put-through fits D51.

## Left for the operator
These are questions Q1–Q6 in design section 7.
