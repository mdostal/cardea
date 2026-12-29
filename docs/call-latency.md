# Scripted call latency (PANT-2789, S7 U1)

Measure two turns on a fake Plivo line through the carrier speech session and phone audio bridge.
Start at the scripted final speech frame and stop at the first nonempty playAudio frame.
Interrupt during playback, before acknowledging the checkpoint. Measure from the incoming
interruption frame through clearAudio and require the runtime's barge_in on the same call.
A text reply alone proves neither measurement. Reject missing events and provider failures.

Verify uses delayed local providers and checks each turn independently. A separate opt-in
run uses real model and speech adapters with fictional input and saves only timings and
provider identifiers. Both runs exclude network transit to a phone and handset playback.

## Run it

Run `npm run test:latency`. It runs the budget test alone with one worker and
`CARDEA_LATENCY_BUDGETS=1`, as the test-latency step of `scripts/verify` does. Look for `Call latency (ms)`.
The test step of `scripts/verify` runs the same file in the parallel suite, where it checks the
call trace but not the budgets: other workers can stall it past them on a loaded host (PANT-3262).
The step also holds two camera checks to their limits: the live face (67 ms a frame) and the 2D face (mouth shut within 150 ms).
The defaults are 1500 ms for CARDEA_FIRST_AUDIO_MS and 250 ms for CARDEA_BARGE_STOP_MS.
Both limits accept whole milliseconds. Set either to 1 to exercise a failing gate.
The fake recognizer waits 20 ms on both final and interim input, the model 60 ms
and synthesis 40 ms. The carrier records clearAudio when it discards buffered audio.
The final barge_in confirms the relay processed the interruption.

## Optional live comparison

This sends fictional prompts and generated replies to OpenAI and incurs charges.
Use absolute paths outside the checkout. Run once per model and voice pair.

```sh
CARDEA_LIVE_LATENCY=1 CARDEA_LIVE_OPENAI_KEY_FILE="$HOME/.config/openai-key" \
CARDEA_LIVE_OUT="$HOME/call-reports" CARDEA_LIVE_MODEL=gpt-5.4-mini CARDEA_LIVE_VOICE=alloy \
npx vitest run --maxWorkers=1 apps/receptionist/test/e2e/call-latency.test.ts -t 'records a real'
```

The latest successful run replaces MODEL--SPEECHMODEL--VOICE.json in the output
directory. Only the model and synthesis use live services. Recognition, interruptions
and playback stay scripted. The fixed wait line is delayed to isolate model reply
latency. Live results are for comparison and have no pass threshold.
