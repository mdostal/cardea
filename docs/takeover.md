# Taking over a live call

While a receptionist talks to a caller, you can say a line yourself, take the conversation, give it back, put the call through or end it. The code is in `apps/receptionist/src/takeover/`; the five controls are operations on the CLI and the operator API.

## Who answers

A live conversation is in one of two modes:

- **`model`**: the receptionist answers. Every call starts here.
- **`operator`**: you answer, by typing lines that are spoken to the caller. The model is not called at all. What the caller says is still heard, shown live, transcribed and checked for a request to stop recording.

When you release the conversation, the model has everything that was said while you held it: the caller's lines as the caller's, yours as the receptionist's.

## The controls

| Operation | CLI | What it does | Confirmed |
| --- | --- | --- | --- |
| `calls.live.say` | `cardea calls say <slug> <id> "<line>"` | Speaks one line to the caller, word for word, in either mode | no |
| `calls.live.take` | `cardea calls take <slug> <id>` | Switches to `operator`. A reply the model was still working on is dropped and never spoken | yes |
| `calls.live.release` | `cardea calls release <slug> <id>` | Switches back to `model` | no |
| `calls.live.forward` | `cardea calls forward <slug> <id> [--target <target-id>]` | Puts the call through now to a configured forward target, the first one unless you name another | yes |
| `calls.live.end` | `cardea calls end <slug> <id>` | Speaks the configured closing line and ends the call. Doing it twice changes nothing | yes |

The recording of the call has two controls of its own, `calls.recording.stop` and `calls.recording.start`: you can start one that is off or that you stopped, the caller hears the announcement first, and after the caller asked to stop nobody can start it ([recording.md](recording.md#the-operator-can-stop-it-and-start-it)).

All five need the `write` scope and act on the live calls of the one receptionist you name; another receptionist's call is `not_live`. The session id is in `calls.live.list`, with the `controls` that call accepts and `forward_target`, the id and label of the target `calls.live.forward` uses when you name none (null when there is none). In the browser, the live panel has the same controls: see [operator-ui.md](operator-ui.md#the-controls-of-a-live-call).

A refused control answers with a fixed message that starts with one of these codes, and changes nothing:

| Code | Why |
| --- | --- |
| `not_live` | This receptionist has no such call, or it is ending or being put through |
| `unsupported_by_runtime` | The call's voice runtime cannot speak your line (see below) |
| `already_taken`, `not_taken` | Somebody holds the conversation already, or nobody does |
| `unknown_target`, `no_target` | No configured target has that id, or none is configured |
| `message_only` | A forward already failed on this call, so it can only take a message |
| `line_refused` | The line was empty, too long, too soon or looked like a credential |

## Where the controls work

The live calls are in the process that answers them: `cardea start`. The controls reach a call through **that service's operator API** (`POST /api/v1/operations/calls.live.*`), and `release` and `end` also through its MCP endpoint (`/mcp`, when `CARDEA_MCP_HTTP=1`).

Every `cardea` command is a process of its own and holds no calls, so `cardea calls say|take|release|forward|end`, `cardea calls recording-stop|recording-start`, `cardea calls live` and the same tools of `cardea mcp` over stdio send the request, with its confirmation, to the operator API of the service running on the same home, which runs and audits it (PANT-2787). Its answer or refusal is printed as it gave it. When no service runs on the home, a control fails with "Cardea is not running on this home, and only the running service holds live calls; run cardea start." and `cardea calls live` lists no call. The service audits the control as `via: api`, beside the `via: cli` (or `mcp`) row of the process that asked. A conversation in `cardea talk` runs inside that command and cannot be steered from a second terminal.

```sh
header=<a new file outside any git repository>
cardea token show --header-file "$header"
curl -s -H @"$header" -H 'Content-Type: application/json' \
  -d '{"slug":"<slug>","session_id":"<id>","line":"One moment please."}' \
  http://127.0.0.1:8752/api/v1/operations/calls.live.say
```

A confirmed control first answers `confirm_required` with the sentence to confirm; send the same request again with that sentence as `confirm`.

## What stays the same in both modes

- **The rules.** Nothing you or the caller say during a takeover becomes a rule or an instruction to the model. Your line is spoken and is history; there is no way to whisper a hint that only the model hears, because that would be a second way to instruct it. The one exception is outside a takeover: in a meeting, you can ask the sitting-in assistant to ask the room about a topic (proposed D126, [meetings.md](meetings.md#answering-your-assistant)); that request never changes a rule, a permission or a knowledge level. A fact counts as given only when the caller said it: the caller's lines to you count, yours do not.
- **The limits and the monitor.** The silence and turn limits are the model's: they end nothing while you hold the conversation, and silence counts again from the moment you release it (PANT-3303). The call length still counts: the call-length limit (5 minutes on the first number) ends a held call like any other. A minute before it, the live view shows a warning on the held call with the time left, counted down (`takeover.time_left`, PANT-3304); a take with less than a minute left shows it at once. Put the call through or release it before then if the caller needs longer.
- **The targets.** A forward goes to a target in the receptionist's settings, named by its id. No control has a field for a number. The questions that normally come before a forward do not hold yours back; the check of the target does. When nobody answers, the caller can leave a message, as after any failed forward.
- **What is kept.** Your lines are in the transcript as `operator` and in the call's events with `by: operator`. After the recording is stopped they are no more kept than the rest.

## Going back by itself

A conversation you took returns to `model` after 120 seconds without a line from you, so a caller is never left with nobody. On a phone call the silence limit is shorter and comes first when the caller is quiet too; the 120 seconds are for a caller who goes on talking while you do not answer.

## When a caller asks for you

By default your phone rings. `handover.ring` can send the caller to a signed-in browser instead
([phone.md](phone.md#where-a-caller-is-put-through)): `phone`, `app`, or `app_then_phone`.

With `app` or `app_then_phone`, `push.handover` on and a device subscribed to push (Devices, "Turn push
on"), a forward the model decides on a live call becomes a handover (s12-push, D92 point 6). The
receptionist tells the caller it is fetching you, your device gets an urgent push that opens the call on
Live, and `handover.state` says `waiting`. Take the call within `handover.wait_seconds` (default 20, at
most 120) and it is yours (`taken`). Otherwise, with `app_then_phone`, the caller hears that they are being
put through and your phone rings (`phone`). With `app`, or when you took the call and let go of it, the
receptionist says the forward did not go through and takes a message (`message_taken`); the call ends as a
message taken after a failed forward, and no second push for that message is sent. Without a subscribed
device, VAPID keys or `push.handover`, the phone rings.

## Your line

At most 500 characters, one line every two seconds. Control characters and text-direction marks are removed. A line that holds one of the receptionist's own keys, or looks like a key, a token or a password, is refused and not spoken; the refusal does not repeat it.

## What each runtime and channel can do

| Runtime or channel | Speak your line outside a model turn | Controls |
| --- | --- | --- |
| `voice_runtime.carrier_speech` (phone calls) | yes: the relay takes a `text` message at any time, the same one a reply uses | all five |
| `voice_runtime.livekit_agents` | not yet: its link has a message for it, but nothing uses it, so `operatorSpeech` is `false` | `forward` and `end` |
| `channel.console` | yes: prints a line marked `[operator]` | all five; a forward is simulated and dials nobody |

A runtime states this in `capabilities.operatorSpeech`. Where it is `false`, `say`, `take` and `release` are missing from the call's `controls`, and `say` and `take` fail with `unsupported_by_runtime`.

The receptionist's phone calls in the running service are wired to these controls. The console and LiveKit rows describe what the parts can do: `cardea talk` and browser voice do not run inside the service, so no operation reaches them yet.

## Not on MCP

`say`, `take` and `forward` are written exclusions (`apps/receptionist/src/control/exclusions.ts`): a live call is steered by a person; an AI client can be misled by caller text. `release` and `end` are MCP tools, since they only give the call back or close it.

## Approval and audit

The approval-required class is unchanged (D41 lists settings and credentials). A control acts on one call that is live now, and an approval at a terminal would come too late; `take`, `forward` and `end` ask for a confirmation instead.

Each control that took effect writes one `takeover_action` row to the receptionist's `audit_log`: the session id, the action (`say`, `take`, `release`, `forward_now`, `end`, in the `reason` column), the surface and the token id, never the line. A conversation that went back by itself has a `release` row with the actor `system`. Like every changing operation, the call to it also writes an `operation_executed` row.
