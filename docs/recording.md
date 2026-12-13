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
- The caller hears "I have stopped the recording." before the reply to that turn. The sentence is fixed and spoken by code, once, and only when the carrier confirmed that the recording stopped (see [below](#when-the-carrier-does-not-confirm-the-stop)).
- The model is told once, as data: "recording was stopped at the caller's request". It decided nothing.
- One audit row `recording_state_changed` is written: the session id, `recording` to `stopped`, the reason. It holds nothing that was said.
- It is final for that call: the operator cannot start it again either. Saying it twice does nothing more.

### When the carrier does not confirm the stop

The carrier is asked to stop its audio recording, and its answer can fail (an error, a timeout). The transcript does not wait for it: nothing said after the request is kept, whatever the carrier does. For the audio:

- **The model is told the truth.** Instead of "recording was stopped at the caller's request" it is told, once, as data: "the caller asked to stop the recording; no more of the conversation is kept, but the carrier has not confirmed that the audio recording stopped" (for an operator stop, "the operator asked"). It is never told that the recording stopped.
- **The caller hears nothing fixed yet.** "I have stopped the recording." is not spoken while the stop is unconfirmed, and saying the phrase again does not make it spoken.
- **The stop is tried again** for that carrier recording: after 2, 5 and 15 seconds (`STOP_RETRY_DELAYS_MS` in `recording/control.ts`), and once more when the call ends; a try that is waiting is made at once then. The retries go to the recording that failed, never to one started later.
- **A later try that succeeds** tells the model, once and as data, "recording was stopped at the caller's request", and the caller hears "I have stopped the recording." before the next reply. A success at the end of the call says nothing to anyone on it, because there is nobody left to tell.
- **What the carrier did is recorded.** Each outcome is a `recording.state` event with `carrier`: `unconfirmed` with the stop itself, then `confirmed`, or `never_confirmed` when the try at the end of the call failed too. The later ones go from `stopped` to `stopped`. Each also writes an audit row `recording_carrier_stop` (actor `system`): the session id, the outcome in `to_value`, the reason. It holds nothing that was said.
- **The operator is warned.** While a stop is unconfirmed the live panel says "The carrier has not confirmed that the audio recording stopped. Cardea is trying again." under the recording line; after `never_confirmed`, the ended call's header says "the carrier never confirmed the audio stopped". Then check the recording at the carrier yourself: Cardea does not delete carrier recordings.

An operator stop that the carrier does not confirm answers with an error that says so; the state is `stopped` all the same, and the tries and reports above apply.

A caller cannot start a recording, turn one back on, or change any setting, whatever they say and whatever the model answers: the model has no action for recording, and the only control the conversation holds is `stop`.

## The operator can stop it, and start it

| | Caller | Operator |
| --- | --- | --- |
| Stop | by asking on the call; final for the call | `calls.recording.stop`, on the CLI, the operator API and MCP |
| Start | never | `calls.recording.start`, on the CLI and the operator API; never after the caller asked to stop |

Both act on one live call, need the `write` scope and a confirmation, and write one `recording_state_changed` audit row with the surface they came through. In the browser they are "Stop recording" and "Start recording" on the live panel ([operator-ui.md](operator-ui.md#the-controls-of-a-live-call)).

**Stop** (`cardea calls recording-stop <slug> <session-id>`) does what the caller's request does, and the model is told "recording was stopped by the operator". You can start again later in the call, unless the caller asks to stop as well.

**Start** (`cardea calls recording-start <slug> <session-id>`) is for a call whose default is off, or that you stopped. The caller hears the announcement above, word for word, and only then is the carrier asked to record. There is no way to leave the announcement out. From then on the transcript is kept too; what was said while recording was stopped stays unkept, and the record does not say how much that was. Each start is a recording of its own at the carrier: `calls.show` lists the first id as `audio_recording_id` and the others in `more_audio_recording_ids`.

A refused start changes nothing and answers with one of these codes:

| Code | Why |
| --- | --- |
| `stopped_by_caller` | The caller asked not to be recorded. It holds for the rest of the call |
| `already_recording` | Audio is being recorded already |
| `unsupported_by_runtime` | This channel or voice runtime cannot record audio, or cannot speak the announcement |
| `stopped` | Somebody stopped it again before the carrier had started |
| `carrier_failed` | The carrier did not start it. The caller has heard the announcement, and nothing is recorded |
| `not_live` | This receptionist has no such live call |

Starting is not an MCP tool: whether a person is recorded is decided by a person. The live calls are in the running service, so both work through the operator API of `cardea start`; the CLI commands run in another process and say so.

A caller who asks to stop while an operator holds the conversation ([takeover.md](takeover.md)) is obeyed the same way and hears the same sentence. The operator's own lines are kept and dropped like the receptionist's.

Every change is a `recording.state` event with `from`, `to` and the reason: `caller_request`, `operator`, or `carrier_failed` when the carrier did not start the recording a call began with, which then keeps a transcript only. A stop also carries `carrier` when the carrier did not confirm it at once (see [above](#when-the-carrier-does-not-confirm-the-stop)).

## Consent and retention are the operator's to decide

- **Consent.** Many places require that everyone on a call is told it is recorded, and some require that they agree. Cardea announces every audio recording; it does not know the rules where you and your callers are. Check them before you turn audio on.
- **Retention.** Audio is kept by the carrier under your account, and transcripts are kept on this machine, until you delete them. Cardea has no retention period and deletes nothing by itself in this version.

## In this version

- `cardea start` records as the receptionist's stored default says. `cardea dev-phone` has no stored settings and reads `"recordAudio": true` from its config file instead (off when left out).
- `cardea talk` and `cardea talk --voice` keep nothing after the session, as before.
- Starting a carrier recording while the call is connected to the conversation relay, at the start of a call or later, has been tested against a fake carrier only. The first real call with audio on must check that the announcement is heard, that the carrier shows the recording, that it stops when asked, and that you can start it again.
