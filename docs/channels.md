# Text channels: the message contract

A `channel` adapter is of one of two kinds: `live` (two-way audio, such as a phone call) or `message` (threaded text). This document covers the `message` kind: what platform code writes, what the text session runner adds, and what a text channel never does. The contract is in `apps/receptionist/src/contracts/channel.ts` and is marked unstable until the acceptance story of the channels epic freezes it. The plan is `.pHive/epics/cardea-s3-channels/docs/channels-plan.md`, section 4.1.

## What an adapter writes

Platform code writes `MessageChannelParts` and nothing else. An adapter only translates: it drops its own messages and automated ones, reports everything else, and delivers what it is given. It never sees the conversation host.

| Member | What it is |
|---|---|
| `traits` | `{ kind: 'message', features }`. Features are `text` plus any of `threads`, `edits` and `progress`. |
| `identity` | `{ kind, assurance, selfPairing }`: how the platform identifies an author. It is constant for the adapter and is never read from a message. |
| `limits.maxTextLength` | The platform's own cap on one message. |
| `listen(sink, signal)` | Reports `InboundEvent`s to `sink` until `signal` aborts or the adapter is disposed. |
| `deliver(thread, text)` | Posts one message to a thread. The text has already passed the output guard. |
| `send?(sessionId, text)` | The operator's takeover line, shown now and outside a model turn. |
| `progress?(thread, on)` | Shows or clears "is writing". It carries no text, and exists only with the `progress` feature. |
| `notify?({ text })` | A notice to the operator's chosen destination. |
| `dispose()` | Stops listening and lets go of the platform. It can be called more than once. |

There are three kinds of `InboundEvent`:

- `message`: carries thread, author, text, message reference, `direct`, optional `mention` and the attachment count.
- `edited`: carries thread and message reference only. The edit's new text arrives as a `message` with the same reference.
- `deleted`: carries thread and message reference only.

The author's `displayName` is untrusted data. It is never identity and never goes in the rules.

`MessageChannelAdapter` is the parts plus `run(host, signal)`. Platform code never writes `run`: `runTextChannel` (`apps/receptionist/src/channels/text/runner.ts`) adds it.

The engine gained two feature names for text, `edits` and `progress`, and nothing else. Platforms, the audience setting and thread sessions are application concerns. `test/boundary/engine-text.test.ts` keeps them out of `packages/conversation/src`.

## Session rules (kept by the runner)

- **One session per thread and author.** The contact id is derived from the receptionist's salt, the adapter's identity kind and the author's platform id. A second author, or another thread, gets a separate session.
- **One message per turn, in order.** Messages that arrive during a turn are queued.
- **Message-only.** A text session runs in the host's `message_only` mode, so no forward is ever attempted. The outcome is `message_taken` or `ended`.
- **Direct messages only.** In a shared channel, an unaddressed message is ignored. A mention gets one fixed line per thread, asking the person to write directly.
- **Audience.** On an `operator_only` channel, a guest gets one fixed line a day and no session.
- **Edits and deletes.** While a message is unanswered, an edit replaces it and a delete removes it. Once a message has been answered, an edit or delete changes nothing. It is noted as a `channel.note` event, with ids only.
- **Attachments are never opened.** The turn says how many there were. The thread gets one fixed line asking for text.
- **Idle end.** After `idle_minutes` with no message, the session ends as `ended` with `caller_hung_up`. A later message begins a new session.
- **Drain.** When the channel stops, open sessions are finished and recorded before `run` resolves.
- **Recording.** Text is transcript only, and no audio recorder is ever started. While the receptionist's recording question is unanswered, the person gets one fixed line and there is no session and no model call.
- **Records, events and takeover.** Each session is a calls record with the channel's id. Every event carries the channel kind `message`. The operator can take over a thread and write in it.

## Limits

Inbound text is capped at 4000 characters. Control characters (other than line feed and tab) and bidirectional marks are stripped before the engine sees the text. A cut message is marked as cut in the turn.

A long reply is split at sentence ends to fit `maxTextLength`, into at most 3 messages.

| Limit | Default | Bound |
|---|---|---|
| `idle_minutes` | 30 | 1 to 240 |
| Messages per contact per minute | 20 | at most 20 |
| Sessions per contact per day | 10 | at most 10 |
| New sessions per connection per day | 200 | at most 200 |

A setting may lower the flood limits but never raise them above the defaults. A value out of bounds is refused. Over a limit, the person gets one fixed line per window, and after that nothing.

## What a text channel never does

- It never sends anything that did not come out of a turn the output guard passed, or that is not a fixed line from `apps/receptionist/src/channels/text/lines.ts`. Fixed lines carry nothing the other party wrote.
- It never forwards, dials, opens a file or fetches a link.
- It never records audio.
- It never answers its own messages or automated ones.
- It never takes identity from a display name or from message text.
- It never puts what the other party wrote (message, display name) in the rules. That text reaches the model only as a `party` part, and reaches API and MCP clients only in the `untrusted` field.
- It never keys memory or identity on a channel session: memory is keyed on contact and receptionist (D32).

## Conformance

Every message adapter runs `test/conformance/message-channel.suite.ts` through a harness file in `test/conformance/message-harnesses/`. The suite checks:

- identity is constant;
- the adapter's own and automated messages are dropped;
- the platform cap holds;
- attachments are reported as a count;
- delivery reaches the thread;
- edits carry no text;
- progress carries no text;
- the adapter stops cleanly when disposed.

`test/conformance/message-broken.ts` holds adapters that each break exactly one case, to show the suite names the fault.

## The console channel

The console (`cardea talk`) runs one conversation in the operator's terminal. It implements the parts of the message contract: `listen` reports each typed line as a direct message in the one thread `console`, and `deliver` prints a line. It passes the same conformance suite. It keeps its own session loop (`apps/receptionist/src/channels/console/session.ts`) rather than running under `runTextChannel`, because `talk` shows the opening line, polls the limits each second and simulates a forward, none of which a text channel does.
