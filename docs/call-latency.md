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

## Where the time of a turn goes (PANT-4120)

`apps/receptionist/test/speed/turn-speed.live.test.ts` plays four invented calls through the phone bridge, the relay
session, the host and the engine with the real Gemini model and voice, and times each step from the caller's final
words. It needs a key and costs a few cents, so it runs only by hand; its head says how. Measured on 30 December 2026
from a desktop, with `gemini-3.6-flash` and `gemini-3.8-flash-tts`, middle and 95 % of the turns:

| Step | Before | With the head start |
| --- | --- | --- |
| First sentence written | not known | 1.23 s / 1.55 s |
| Whole answer there | 1.48 s / 1.79 s | 1.40 s / 1.74 s |
| Voice asked | 1.50 s / 1.80 s | 1.23 s / 1.55 s |
| First sound | 2.13 s / 2.46 s | 2.01 s / 2.26 s |

These are 16 turns before and 7 after, so the table shows a direction, not a promise; most of the difference between
the columns of one step is chance. On the same 16 turns the voice could have started 0.06 to 0.37 s sooner, 0.2 s on average.
The end of speech comes on top: Deepgram waits 400 ms of quiet, Google's listening 400 ms (1200 ms after a sentence
that sounds unfinished).

What was done:

- **The voice gets a head start.** The model answers with what to say before the facts, and Cardea reads the answer
  while it is written. The first sentence goes to the voice at once. Nothing of it is played: when the reply has passed
  the guard, the action gate and every other check, and it begins with exactly those words, the sound that is already
  there is played. Otherwise it is thrown away. A model that does not stream, another carrier and the typed channels
  work as before. The voice service sees the first sentence before the checks do, and a sentence that is thrown away
  may still be charged by it.
- **Connections to Google stay open** for 30 seconds. Node closes an idle one after four, so a caller who spoke longer
  paid for a new one. It saves about 75 ms for each connection here, too little to show in the table.

What was tried and left out:

- **Saying the first sentence before the rest is there.** A reply is refused as a whole, so only words that state
  nothing ("Thanks, Riley.") could go ahead. That was 2 of 16 turns, 0.1 s each.
- **A shorter prompt.** A request of four tokens needs 1.2 s to its first token too; the wait is the model's own.
  Gemini's prompt cache took effect in about one request of ten.
- **Other models.** `gemini-3.5-flash-lite` answers in 0.9 s, `gemini-3.8-flash-lite-tts` speaks after 0.45 s instead of
  0.87 s. Both sound and answer differently, so they are the operator's choice, not a new default.

`speech.early_answer` (off by default) can start the model before the end of the turn is certain. With Google's listening
that is the largest gain left on the same model. It costs extra model calls, and Deepgram gives no sign to start on.
