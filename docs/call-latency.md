# Scripted call latency (PANT-2789, S7 U1)

Measure two turns on a fake Plivo line through the carrier speech session and phone audio bridge.
Start at the scripted final speech frame and stop at the first nonempty playAudio frame.
Interrupt during playback, before acknowledging the checkpoint. Measure from the incoming
interruption frame through clearAudio and require the runtime's barge_in on the same call.
A text reply alone proves neither measurement. Reject missing events and provider failures.

Verify uses delayed local providers and checks each turn independently. A separate opt-in
run uses real model and speech adapters with fictional input and saves only timings and
provider identifiers. Both runs exclude network transit to a phone and handset playback.
