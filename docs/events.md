# Conversation events

What a receptionist reports while it talks: one typed event for each thing that happens in a conversation, published in process on a per-receptionist bus. The operator console, the live log and later the operator API read these events; nothing on the public listener does. The code is in `apps/receptionist/src/events/`.

## The envelope

Every event has the same outer fields:

| Field | Meaning |
| --- | --- |
| `seq` | Position in this receptionist's series, starting at 1. Each receptionist has its own series, so a gap means a reader missed events. |
| `scopeId` | The receptionist the event belongs to. |
| `sessionId` | The conversation. |
| `at` | When it happened (ISO time from the receptionist's clock). |
| `channel` | `{ id, kind }` of the channel the conversation is on. |
| `type` | One of the types below. |
| `data` | Ids, enums, numbers and booleans only. |
| `untrusted` | Optional. Text that came from outside, marked (see below). |

The bus validates every event against its schema before it numbers it; an event that does not match is rejected and counted, never delivered.

## Event types

| Type | `data` | `untrusted` |
| --- | --- | --- |
| `session.started` | `contactId`, `assurance`, `mode`, optional `runtimeId`, `modelId`, `rulesHash`, `recording` (`audio` or `transcript_only`), and the `controls` the console may offer | `caller`: the caller's label, if the channel has one |
| `turn.heard` | `turn` (from 1), `modality` | `text`: what the other party said |
| `reply.spoken` | `turn`, `by` (`model` or `operator`) | `text`: the reply |
| `reply.translated` | `turn`, `language`, `spoken` (`translation` or `original`), optional `fallback` (`guard_refused`, `unsupported_language`, `translation_failed`). Only when reply translation is on ([translation](translation.md)) | `text`: the translation that was spoken |
| `action.decided` | `action`, optional `targetId`, `endReason`, `cause`, optional `downgraded` | none |
| `guard.verdict` | `verdict`, `reason` (a code), `turn`. Only verdicts other than allow, and only when the verdict changes | none |
| `runtime.signal` | `signal` (`first_audio`, `barge_in`, `silence`, `ended`), optional `ms`, `endedBy` | `heard`: words heard during a barge-in |
| `forward.attempted` | `targetId`, `mode` (`cold` or `warm`), `by` | none |
| `forward.result` | `targetId`, `mode`, `reached` (`yes`, `no`, `unknown`), `failed` (the channel threw) | none |
| `message.taken` | `messageId`, `why` | `callerName`, `callbackNumber`, `reason`, `note`, `summary` |
| `recording.state` | `from`, `to` (`recording`, `transcript_only` or `stopped`), `reason` (`caller_request`, `operator`, `carrier_failed`, or after a stop `carrier_unconfirmed`, `carrier_confirmed` and `carrier_never_confirmed`) | none |
| `takeover.state` | `mode`, `action`, `operatorSessionId` | none |
| `takeover.time_left` | `msLeft` (the time left before the call-length limit, once per take, a minute ahead) | none |
| `handover.state` | `state` (`waiting`: a paired device was pushed and the caller hears the fetching line; `taken`: a device took the conversation; `phone`: nobody took it in `handover.wait_seconds` and the operator's phone rings instead (`handover.ring` is `app_then_phone`); `message_taken`: nobody took it in `handover.wait_seconds`, or the operator let go, and a message was taken; `ended`: it ended before either) | none |
| `translation.ready` | `ofSeq` (the event translated), `language` | `text`: the translation |
| `channel.note` | `note` (`reply_cut`, `inbound_cut`, `edit_replaced`, `edited_after_answer`, `deleted_after_answer`), optional `parts` | none: a text channel cut a reply or a message, or an edit or deletion arrived ([channels](channels.md)) |
| `thought.changed` | `thoughtId` (`t1`, …), `change` (`asked`, `added`, `answered`, `failed`, `told`, `dropped`, `given_up`, `set_aside`), `kind` (`answer`: a question handed over, `prepare`: notes for the talk), `status` (`thinking`, `answered`, `failed`), optional `found`, `failure` (`timeout`, `model`), `ms` from the ask | `question`: what the receptionist asked the [brain](screening.md#thinking-in-the-background) (source `assistant`); `answer`: what it found (source `brain`) |
| `memory.skipped` | `reason` (`late`, `failed`) | none: a turn was answered without a search of the caller's [earlier conversations](memory.md#earlier-conversations) |
| `usage.recorded` | `items`: `{ capability, adapterId, unit, amount }` for each adapter's work (`carrier` and `stt` in `ms`, `tts` in `chars`, `model` in `input_tokens` and `output_tokens`). Only when the conversation finishes, ahead of `session.ended`; facts only, no prices ([usage](usage.md)) | none |
| `session.ended` | `outcome`, optional `why`, `targetId`, `reached`, `messageId`, then `endedBy`, `durationMs`, `turns`, optional `callId` | none |

While an operator holds a conversation ([takeover.md](takeover.md)), `turn.heard` goes on and the operator's lines are `reply.spoken` with `by: operator`. A forward or an end the operator asked for has `by: operator` on `forward.attempted` and `operator_ended` as the `why` and `endedBy` of `session.ended`.

A conversation that ends with a message gives, in order: `session.started`, then `turn.heard` and `reply.spoken` for each turn, then `action.decided`, `message.taken`, `usage.recorded` and `session.ended`. `test/fixtures/events/` holds two recorded conversations, one forwarded and one with a message taken.

Events name a forward target by its id only. No phone number, rules text, prompt or key is ever put in an event; `test/events/no-leak.test.ts` checks the recorded fixtures for all of these.

## The untrusted rule

Text from outside the receptionist (what the caller said, the caller's label, the fields of a message, the model's replies and summaries) is never put in `data`. It goes under `untrusted`, one field per piece of text:

```json
{ "text": "…", "source": "party", "truncated": false }
```

- `source` says where the text came from: `party` (the other side of the call), `assistant` (a reply), `operator` (a reply the operator typed), `summary`, `translation` or `brain` (what the background brain found).
- Control characters (except tab and newline) and bidirectional-override characters are removed, and the text is cut to 2000 characters, with `truncated` set when it was.
- A reader shows untrusted text as plain text, never as markup, and never acts on it. It is data, however much it looks like an instruction.

The `data` schemas are checked by a test (`test/events/untrusted.test.ts`): a string in `data` is allowed only when it is an id (`eventId()`, letters, digits and `_ . : -`). Adding a free-text field to `data` fails that test.

## Subscribing in process

Create one bus for the process, and one live journal on it if late readers need to catch up:

```ts
import { createEventBus, createLiveJournal } from './events/index.js';

const bus = createEventBus({ clock });
const journal = createLiveJournal(bus, { maxEventsPerSession: 500, graceMs: 60_000, clock });

// Every event of one receptionist, or of one of its sessions.
const stop = bus.subscribe({ scopeId: 'rc-front' }, (event) => console.log(event.seq, event.type));
const stopOne = bus.subscribe({ scopeId: 'rc-front', sessionId }, onEvent);
stop();
```

- A subscriber sees only its own receptionist's events. `subscribeAll` (every receptionist) is for process-wide sinks such as a log writer, not for anything a user reads.
- Delivery is synchronous and never awaited. A listener that throws, rejects or never settles does not delay a turn or reach the conversation; the error is counted in `bus.stats().listenerErrors`. Do slow work (writing, sending) after handing the event to your own queue.
- A reader that joins late or reconnects calls `journal.since(scopeId, sessionId, afterSeq)`. It returns the events after `afterSeq`; if some were dropped because the session went over `maxEventsPerSession`, it also returns a `gap` saying which `seq` numbers are gone. `journal.liveSessions(scopeId)` lists sessions in progress, and `journal.heldSessions(scopeId)` those and the ended ones still held. An ended session stays readable for `graceMs`, then is dropped.

In the running service (`cardea start`) there is one bus and one journal (`src/core/live-side.ts`). Every receptionist on the stored phone path publishes on them, with its slug as the `scopeId`, so `calls.live.list`, `calls.events` and the event stream show its calls, and its calls are stored with their events. When a forward failed, the message the caller then leaves is a conversation of its own in the live list; its events are live only, and the message is in the outcome of the first one.

## Where events come from

Events are emitted by decorators around the conversation parts, applied in one place by `composeEvents`:

```ts
const wired = composeEvents({
  bus,
  meta: { scopeId, channel, clock, runtimeId, modelId, rulesHash },
  host: ({ outcomeSink }) => createHost({ outcomeSink }), // or a host built already
  outcomeSink,
  channel: liveChannel,
  recording,
});
// wired.host, wired.channel, wired.recording are drop-in replacements;
// wired.runtimeSink(sessionId) is the voice runtime's onEvent.
```

| Decorator | Emits |
| --- | --- |
| `withEvents(host, bus, meta)` | `session.started`, `turn.heard`, `reply.spoken`, `guard.verdict`, `action.decided`, `usage.recorded`, `session.ended` |
| `withForwardEvents(channel, bus)` | `forward.attempted`, `forward.result` |
| `runtimeEventSink(bus, session)` | `runtime.signal` |
| `withRecordingEvents(control, bus)` | `recording.state` |
| `outcomeEvents(sink, bus)` | `message.taken` |

Each decorator passes the call through unchanged and publishes with `emitSafely`, so a failing publish never breaks a call. Channel, runtime, recording and message events are only emitted for sessions the bus saw start.

## Kept with the call

Events are not written while a call is live; the live journal holds them in memory. With `record` instead of `outcomeSink`, `composeEvents` writes the call at its end:

```ts
const wired = composeEvents({
  bus,
  meta,
  host,
  record: { store, journal, facts: (sessionId) => factsOf(sessionId), now },
  channel: liveChannel,
  recording,
});
```

When the host finishes the session, the recorder takes the session's events out of the journal (`journal.drain`) and writes them with `EventStore.writeAll` (`src/events/sqlite-event-store.ts`) inside the one end-of-call transaction of `recordCall`, with the call row, its turns and the message. The call and its events are written together or not at all; the table is `call_events` (receptionist migration 0005). `data` goes to `data_json`, the untrusted text to `untrusted_json`.

After a `recording.state` stop, `markStored` decides what is kept: text events (`turn.heard`, `reply.spoken`, `reply.translated`, `translation.ready`) are not written at all, other events are written without their text, and the stop, `message.taken` and `session.ended` are kept whole. Live readers see the same events with `stored: false` on the ones that will not be kept.

The operations `calls.live.list` and `calls.events` read the journal and the store; see [control-surfaces.md](control-surfaces.md#live-calls-and-call-events) for the commands, scopes and the quoted-text rule. Stored events are deleted with their call's transcript (see [data-handling.md](data-handling.md)). Incremental writes during a call are not built yet. `cardea talk` and the scripted channel still use a printing outcome sink, not `record`, so they keep no call record or events yet.

The public listener must not import `src/events`; `test/boundary/public-imports.test.ts` enforces it.
