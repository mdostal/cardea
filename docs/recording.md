# Call recording

What Cardea records, where it is kept, how a caller stops it, and what the operator must decide. The code is in `apps/receptionist/src/recording/`.

## What each path records

| Path | Audio | Transcript |
| --- | --- | --- |
| Phone (`channel.phone-twilio`) | Recorded through the carrier, when the receptionist's recording default says so | Kept with the call record |
| Browser voice (LiveKit) | Never | Kept; the call record says transcript only |
| Terminal | Never | Kept; the call record says transcript only |

The setup wizard's "Call recording" step says the same in three lines: "Phone: audio can be recorded through the carrier.", "Browser voice: transcript only.", "Terminal: transcript only."

- **Audio is the carrier's recording, not Cardea's.** No audio passes through Cardea or is stored by it. When audio is on, Cardea asks the carrier to record the call (both sides, as two channels) under the operator's own carrier account, and keeps only the carrier's recording id with the call record (`calls.show` returns it with `read_sensitive`). Listening to, downloading and deleting the audio is done in the carrier's console.
- **The transcript stays on this machine**, in the receptionist's own file, written once at the end of the call. Each call record carries `recording_mode` (`audio` or `transcript_only`) and `recording_state` (`on`, `off` or `stopped`).
- **Audio covers the conversation with the receptionist.** The recording starts when the caller first speaks after the announcement and stops when the conversation ends; the call after a forward, between the caller and the operator, is not recorded.
- If the carrier cannot start the recording, the call goes on, a warning is logged, and the call record says `transcript_only`.

## The recording default

Each receptionist has its own `recording.audio_default`, asked outright by the wizard ("Record call audio?"). It has three values:

- `true`: phone calls are recorded as audio, after the announcement.
- `false`: no audio is recorded. A transcript is still kept.
- not chosen: **the receptionist takes no call.** A phone call is refused with a busy signal, and `cardea doctor` fails for a receptionist that has a channel set up, naming the question that has not been answered. There is no silent default.

Changing the default is a settings change (`cardea settings set <slug> recording.audio_default true|false`), audited like any other. Nothing in a call can change it.

## The announcement

Whenever audio is recorded, the caller is told first: "This call is being recorded. If you would rather it was not, say "stop recording" at any time." It is spoken before the greeting, the caller cannot talk over it, and it is spoken even when the greeting is switched off. `recording.announce` cannot be set to `false` while audio is on, and the code ignores the flag when audio is on.

## A caller can stop recording, and nothing else

A caller who says "stop recording", "don't record this call", "turn off the recording", "I don't want to be recorded" or a close variant is obeyed at once:

- The decision is made by a fixed list of phrases in code (`recording/stop-detector.ts`), not by the model. It is deliberately narrow: a phrase it misses leaves recording on, and the caller can say it again in the announced words.
- The carrier recording stops. No further words of the conversation are kept: the transcript ends with the turn that asked, and the call's events after it carry no text. The message or summary of the call is still kept.
- The caller hears "I have stopped the recording." before the reply to that turn. The sentence is fixed and spoken by code, once, and only when the recording really stopped.
- The model is told once, as data: "recording was stopped at the caller's request". It decided nothing.
- One audit row `recording_state_changed` is written: the session id, `recording` to `stopped`, the reason. It holds nothing that was said.
- It is final for that call. Saying it twice does nothing more.

A caller cannot start a recording, turn one back on, or change any setting, whatever they say and whatever the model answers: the model has no action for recording, and the only control the conversation holds is `stop`.

## The operator can stop it too

`cardea calls recording-stop <slug> <session-id>` (operation `calls.recording.stop`, on the CLI, the operator API and MCP) stops the recording of a live call through the same control. It needs the `write` scope and a confirmation, the audit row names the surface it came through, and the model is told "recording was stopped by the operator". A call that is not live fails with `call_not_live`. There is no operation that starts a recording during a call. The live calls are in the running service, so the operator API of `cardea start` is where this works; the CLI command is another process and says so.

A caller who asks while an operator holds the conversation ([takeover.md](takeover.md)) is obeyed the same way and hears the same sentence. The operator's own lines are kept and dropped like the receptionist's.

## Consent and retention are the operator's to decide

- **Consent.** Many places require that everyone on a call is told it is recorded, and some require that they agree. Cardea announces every audio recording; it does not know the rules where you and your callers are. Check them before you turn audio on.
- **Retention.** Audio is kept by the carrier under your account, and transcripts are kept on this machine, until you delete them. Cardea has no retention period and deletes nothing by itself in this version.

## In this version

- The phone channel is not registered with `cardea start` yet (see `docs/phone.md`), so the stored default takes effect where a host is built with the receptionist's recording, which the setup wizard path will do. `cardea dev-phone` has no stored settings and reads `"recordAudio": true` from its config file instead (off when left out).
- `cardea talk` and `cardea talk --voice` keep nothing after the session, as before.
- Starting a carrier recording while the call is connected to the conversation relay has been tested against a fake carrier only. The first real call with audio on must check that the announcement is heard, that the carrier shows the recording, and that it stops when asked.
