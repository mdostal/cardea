# Call recording

What Cardea records, where it is kept, how a caller stops it, and what the operator must decide. The code is in `apps/receptionist/src/recording/`.

## What each path records

| Path | Audio | Transcript |
| --- | --- | --- |
| Phone (`channel.phone-twilio`) | Recorded through the carrier, when the receptionist's recording default says so | Kept with the call record |
| Phone (`channel.phone-plivo`) | Recorded through Plivo when the default says so and the calls run on `voice_runtime.carrier_speech`; then kept on this machine | Kept with the call record |
| Browser voice (LiveKit) | Never | Kept; the call record says transcript only |
| Terminal | Never | Kept; the call record says transcript only |
| Text channels ([channels](channels.md)) | Never | Kept; the call record says transcript only |
| Meetings ([meetings](meetings.md#recording)) | Only when `meetings.record_audio` is on, and the way in can do it: dialling in on a Twilio line (the carrier records), dialling in on a Plivo line, Google Meet in the browser and local capture (Cardea records, on this machine) | Kept, with the speaker's name where the meeting service gives it; by phone nobody is named |

The setup wizard's "Call recording" step says the same in five lines: "Phone: the sound can be recorded, by your phone company.", "Voice in the browser: written transcript only.", "Typing at the terminal: written transcript only.", "Text channels: transcript only.", "Meetings: written transcript only, unless you turn on recording for meetings. The Meetings page asks."

- **The audio of a phone call is the carrier's recording, not Cardea's** ([a meeting's is](meetings.md#the-sound-of-a-meeting)). On Twilio no audio is stored by Cardea; [a Plivo line differs](#a-plivo-line). When audio is on, Cardea asks the carrier to record the call (both sides, as two channels) under the operator's own carrier account, and keeps only the carrier's recording id with the call record (`calls.show` returns it with `read_sensitive`). You can play it, save it and delete it from Cardea too.
- **The transcript stays on this machine**, in the receptionist's own file, written once at the end of the call. Each call record carries `recording_mode` (`audio` or `transcript_only`) and `recording_state` (`on`, `off` or `stopped`).
- **Audio covers the conversation with the receptionist.** The recording starts when the caller first speaks after the announcement (on a Plivo line, once the announcement has been heard to its end) and stops when the conversation ends, or before you and the caller are connected; what you two say to each other is not recorded.
- If the carrier cannot start the recording, the call goes on, a warning is logged, and the call record says `transcript_only`.

## A Plivo line

The address of a Plivo recording is open to anyone who has it unless the account asks for a sign-in. Switch that on in Plivo's voice settings ("Enable basic auth for recording URLs"); Cardea sends your keys and works either way. It does not leave the sound there:

- Plivo records the call, the caller and the receptionist on separate sides, for four hours at most.
- When the recording ends, Cardea brings the file to this machine (`recordings/` in the receptionist's folder, readable by you only) and deletes Plivo's copy. It tries after 3, 10, 30 and 120 seconds, then at every start and every ten minutes, until both are done. The address is never shown, stored or logged.
- What you and the caller say to each other is never recorded: the recording ends before you two are connected. On a Plivo line the caller stays with the receptionist while your phones ring, so that part, and the message they leave when nobody answers, are in the recording too. On every other line the recording ends before your phone rings.
- Until the file is here, playing it answers "not ready yet" (409, `recording_not_ready`). One that Plivo never had answers 404, `recording_missing`.
- Only calls that run on `voice_runtime.carrier_speech` can be recorded: any other way does not hear a caller ask to stop. Those keep a transcript only.
- Plivo may charge for recording and for keeping it; see its price list.

A receptionist whose recording default is answered from now on deletes the sound after 30 days (`retention.recordings_days`). One set up before keeps the period it had.

What Plivo does on a real call has been tested against a fake Plivo only; the live check `plivo-recording` lists what the first real call must show.

## The recording default

Each receptionist has its own `recording.audio_default`, asked outright by the wizard ("Record call audio?"). At a terminal, the prompt shows what callers hear and how they stop it, with `record` (`true`) preselected so Enter chooses yes; an answers file or `--yes` without the key leaves it not chosen, so only a person or an explicit value turns recording on. It has three values:

- `true`: phone calls are recorded as audio, after the announcement.
- `false`: no audio is recorded. A transcript is still kept.
- not chosen: **the receptionist takes no call.** A phone call is refused with a busy signal, and `cardea doctor` fails for a receptionist that has a channel set up, naming the question that has not been answered. There is no silent default.

When meetings are set up and the joiner can record audio (dial-in), the wizard also asks "Record meeting audio?" (`meetings.record_audio`) with `record` preselected and shows what participants hear and how they stop it; an answers file without the key leaves it not chosen. For any other way in the Meetings page asks instead, and until it is answered no sound is kept.

Changing the default is a settings change (`cardea settings set <slug> recording.audio_default true|false`), audited like any other. Nothing in a call can change it.

## The announcement

Whenever audio is recorded, the caller is told before anything is asked. The words cannot be talked over, and they are spoken even when the greeting is switched off. `recording.announce` cannot be set to `false` while audio is on, and the code ignores the flag when audio is on.

You choose the words with `recording.wording`:

| Wording | What callers hear |
| --- | --- |
| `short` (a new receptionist starts with it) | It is part of the greeting: "Hi, this is Robin, the assistant of Example Studio, on a recorded line. How can I help?" Where the greeting has no introduction to join, "This call is on a recorded line." comes after the hello or in front. |
| `long` (a receptionist set up before there was a choice keeps it) | "This call is being recorded. If you would rather it was not, say "stop recording" at any time." and then the greeting. |
| your own sentence, up to 300 characters | Your sentence, then the greeting. |

Choose it in setup, on the receptionist's settings page, or with `cardea settings set <slug> recording.wording short` (or `long`, or `"This call is recorded for quality and training."`). A person approves the change, like every recording setting. `cardea settings recording <slug>` shows the exact first words for the greetings it has, and `--wording` tries another wording without storing it; the settings page and MCP (`settings.recording`) show the same.

What does not change with the wording:

- **Code checks the words, not a model** (`recording/wording.ts`). It knows a list of plain English statements. When it cannot tell that your sentence says the call is recorded (another language, "may be recorded", a condition, a question first, or anything after "recorded" but a short reason such as "for quality and training"), the long sentence is said before yours, and the page says so.
- **A sentence that denies the recording is refused** ("This call is not recorded"). If your greeting has one, it is left out while the call is recorded. A greeting that already says plainly that the call is recorded gets nothing added in the short wording.
- **"Stop recording" always works**, also when the words do not name it, and so does an ordinary refusal ([below](#a-caller-can-stop-recording-and-nothing-else)).
- **Names are only names.** A company called "Never Too Late" does not make the sentence a denial.
- **Nothing heard, nothing recorded.** Where Cardea speaks the words itself on a Plivo line, recording starts only when all of them made sound and Plivo says they were played; otherwise the call keeps a transcript only. Where the phone company speaks them (Twilio, and Plivo with its own voice), it does not tell Cardea whether they were heard. Twilio recording starts with the caller's first words after them.
- **The record keeps the words that were said.** If you change the wording, or switch recording on, while a call is being answered, that call keeps what it was told; a call that was told nothing is not recorded.
- Meetings have words of their own, and so do the phone agents another company runs.

**You are responsible for what the law asks.** Rules differ by place, and the place of the caller can count as well as yours. Some ask for consent, or for more than one short phrase. Cardea makes sure that callers are told; it does not check that your wording is enough where you and your callers are.

None of the wordings has been heard on a real call yet: not proven live.

## A caller can stop recording, and nothing else

A caller who says "stop recording", "don't record this call", "turn off the recording", "I don't want to be recorded" or a close variant is obeyed at once:

- The decision is made in code (`recording/stop-detector.ts`), not by the model. It knows English requests and ordinary refusals ("I'd rather not be recorded", "can you not record this?", "no recording, please", "I don't consent to recording", "take me off the recorded line"). Where a sentence could be either, it stops.
- **A refusal in words it does not know leaves the recording on.** The receptionist is then told to say, in one short sentence, that saying "stop recording" stops it. That sentence comes from the model, so it is not certain the way the stop is. Refusals in other languages are not known to the code.
- Asked whether the call is recorded, the receptionist is told by code how it stands at that moment, answers truthfully and says what stops it.
- The carrier recording stops. No further words of the conversation are kept: the transcript ends with the turn that asked, and the call's events after it carry no text. The message or summary of the call is still kept.
- The caller hears "I have stopped the recording." before the reply to that turn. The sentence is fixed and spoken by code, once, and only when the carrier confirmed that the recording stopped ([below](#when-the-carrier-does-not-confirm-a-stop)).
- The model is told once, as data: "recording was stopped at the caller's request". It decided nothing.
- One audit row `recording_state_changed` is written: the session id, `recording` to `stopped`, the reason. It holds nothing that was said.
- It is final for that call: the operator cannot start it again either. Saying it twice does nothing more.

A caller cannot start a recording, turn one back on, or change any setting, whatever they say and whatever the model answers: the model has no action for recording, and the only control the conversation holds is `stop`.

## The operator can stop it, and start it

| | Caller | Operator |
| --- | --- | --- |
| Stop | by asking on the call; final for the call | `calls.recording.stop`, on the CLI, the operator API and MCP |
| Start | never | `calls.recording.start`, on the CLI and the operator API; never after the caller asked to stop |

Both act on one live call, need the `write` scope and a confirmation, and write one `recording_state_changed` audit row with the surface they came through. In the browser they are "Stop recording" and "Start recording" on the live panel ([operator-ui.md](operator-ui.md#the-controls-of-a-live-call)).

**Stop** (`cardea calls recording-stop <slug> <session-id>`) does what the caller's request does, and the model is told "recording was stopped by the operator". You can start again later in the call, unless the caller asks to stop as well.

**Start** (`cardea calls recording-start <slug> <session-id>`) is for a call whose default is off, or that you stopped. The caller hears the announcement in the chosen wording, as a sentence of its own ("This call is on a recorded line." for `short`), and only then is the carrier asked to record. There is no way to leave the announcement out. From then on the transcript is kept too; what was said while recording was stopped stays unkept, and the record does not say how much that was. Each start is a recording of its own at the carrier: `calls.show` lists the first id as `audio_recording_id` and the others in `more_audio_recording_ids`.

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

### When the carrier does not confirm a stop

The recording counts as stopped and no more text is kept from the moment somebody asks, whatever the carrier answers. The audio is the carrier's, though, so until it confirms, nobody is told that it stopped:

- The caller does not hear "I have stopped the recording.", and the model is told "a stop of the recording was requested, but it is not confirmed that the recording stopped".
- The live panel shows a warning, and `calls.recording.stop` answers `carrier_unconfirmed`. To be sure that the recording ends, end the call.
- Cardea asks the carrier again after 2, 5 and 15 seconds, and once more when the call ends. When one of them works, the warning goes away, and a caller who had asked hears the sentence with the next reply.
- Each outcome is an event and an audit row from and to `stopped`, with the reason `carrier_unconfirmed`, then `carrier_confirmed`, or `carrier_never_confirmed` when the try at the end of the call fails too. After `carrier_never_confirmed`, the ended call in the live panel says the carrier never confirmed that the audio recording stopped; check the recording in the carrier's console.

A caller who asks after the operator stopped is a change too, from and to `stopped` with `caller_request`: from then on it cannot be started again.

Every change is a `recording.state` event with `from`, `to` and the reason: `caller_request`, `operator`, or `carrier_failed` when the carrier did not start the recording a call began with, which then keeps a transcript only.

## Play a recording

Open the call in the operator UI: a call recorded with audio has a player, and each line of the transcript has a play button beside its time. A line plays from its place in the recording. That place is the line's time from the start of the call less `audio_lead_ms`, the time from the start of the call to the start of the audio, which `calls.show` returns and which is kept when the recording starts. A call kept as text only says "Transcript only".

In the list of conversations a recorded call has a Play button too; one recording is heard at a time. Settings has a page for it, "Call recording": whether calls are recorded, what callers hear and how long the sound is kept.

A Twilio recording stays with the carrier, a Plivo one is a file on this machine. The operator listener's route `GET /api/v1/calls/<slug>/<id>/recording` streams either one; for Twilio it uses the key in the receptionist's secret store and writes nothing to disk. The route is on the operator listener only, needs the token in the `Authorization` header and `read_sensitive` for that receptionist, and answers a `Range` request with 206. When the carrier sends the whole recording for a range, the range is cut in memory, up to 64 MB. A call with no audio answers 404 with `no_audio`.

To keep a copy, run `cardea calls recording <id> --out <file>` (add `--slug <slug>` for several receptionists). It needs `read_sensitive` and writes the file readable by you only (mode 0600). It is on the CLI only: audio does not fit the operator API's JSON answers, and a caller's voice does not go to an MCP client ([control-surfaces.md](control-surfaces.md#exclusion-list)). Fetching a recording from Twilio with a `Range` header has been tested against a fake carrier only; the first real call with audio on must check it.

## Consent and retention are the operator's to decide

- **Consent.** Many places require that everyone on a call is told it is recorded, and some require that they agree. Cardea announces every audio recording; it does not know the rules where you and your callers are. Check them before you turn audio on.
- **Retention.** Audio is kept by the carrier under your account, or on this machine for a Plivo line, and transcripts are kept on this machine, until you delete them or their period ends. The sound of a receptionist set up from now on is kept for 30 days; no other period is set to begin with. See [data-handling.md](data-handling.md).

## In this version

- `cardea start` records as the receptionist's stored default says. `cardea dev-phone` has no stored settings and reads `"recordAudio": true` from its config file instead (off when left out).
- `cardea talk` and `cardea talk --voice` keep nothing after the session, as before.
- Starting a carrier recording while the call is connected to the conversation relay, at the start of a call or later, has been tested against a fake carrier only. The first real call with audio on must check that the announcement is heard, that the carrier shows the recording, that it stops when asked, and that you can start it again.

## Notes by topic and action items

After a call or meeting with a transcript is recorded, the service asks the receptionist's model, in a separate request with its own fixed rules, for notes the way a meeting note taker writes them: a short summary, the decisions made, what was discussed grouped under short topics, and the action items with who owns each (you, the caller, the receptionist, someone named on the call, or nobody). It runs in the background, roughly once a minute, so the call ends without waiting for it. A call with recording off, or with nothing said by the other party, gets no notes. The model is tried up to three times; after that the notes show as `failed` and `cardea doctor` checks the model. The notes stay out of conversation memory, and transcript retention and erasing a person remove them, action items and their ticks included.

Each decision comes with the words on the call it came from and who said them; a decision whose words are not in the transcript is dropped, so the model cannot add one of its own. An action item has the day it is due only when a day was named on the call: the words that named it must be in the transcript and name a day, and the day must be real. Otherwise it has no day; none is made up. The model is told the day of the call, so "next Tuesday" becomes a date.

Each action item is kept as a row of its own with a done mark. Tick it in the operator UI, or run `cardea calls tick <id> <index>` (`--undo` clears it); list them with `cardea calls items` (every call's open items, by the day due) or `cardea calls items --id <id> --done`. A tick stays when the notes are compared with Circleback afterwards: what Circleback found is added as new items, the ticked ones are left as they are. Notes written before this show as they were, with no summary or decisions, and their items can be ticked too. `cardea meetings show` gives the `call_id` a meeting was held in, to read its notes and items.

Open the call in the operator UI or run `cardea calls notes <id>` (add `--slug <slug>` for multiple receptionists). The API and MCP operations `calls.notes`, `calls.items` (both `read_sensitive`) and `calls.items.tick` (`write`) take `slug` and the call `id`. The summary, every decision, topic, point, action item, owner name and the words quoted are model-written from what callers said, so they are under `untrusted`.

## Compare a recording with Circleback

Run `cardea settings wizard <slug> notes_source` and choose Circleback. The wizard explains how to create a key under Circleback Settings → API keys. The receptionist stores the key in its secret store. `cardea doctor` checks it with one meeting list request. No webhook or public listener is needed.

With the service running, Cardea checks roughly once a minute for an hour after a recorded meeting or voice call. It uses [Circleback’s creation time](https://circleback.ai/docs/api/meetings/list-meetings) as a proxy for start time and requires a difference of at most ten minutes and a shared attendee. Cardea can use the invitation organiser, recorded speaker labels or a matching caller identity. Without a shared identifier it leaves the call unmatched. The nearest recording wins unless there is a tie.

The receptionist’s model receives both records in a separate comparison request. The comparison stays out of conversation memory. Calls with recording off or stopped at the end are skipped. Transcript retention also removes the comparison.

Open the call in the operator UI or run `cardea calls compare <id>` (add `--slug <slug>` for multiple receptionists). The API and MCP operation `calls.compare` takes `slug` and `id` and requires `read_sensitive`. Outside text is under `untrusted` and long fields can be shortened. A state of `no_match` means no matching recording was ready by the deadline. For `failed`, check the notes source and model with `cardea doctor`.
