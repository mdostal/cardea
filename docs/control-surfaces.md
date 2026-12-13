## Control surfaces

Every operator action is one operation in the registry `apps/receptionist/src/operations/index.ts` (D27). The CLI, the operator API and the MCP server are thin surfaces over that registry; none has logic of its own. The API and the MCP server (F6b) are not on `dev` yet; the operations below are written against their seams and appear on those surfaces as soon as they land.

## Scopes

Every operation declares the scopes a caller needs:

| Scope | Grants |
| --- | --- |
| `read` | Ids, times, states, outcomes and counters. No caller text. |
| `read_sensitive` | What a caller said: messages, call summaries and transcripts. |
| `write` | Changes to state, such as marking a message read. |
| `admin` | Instance and receptionist administration. |

The operator at the terminal holds every scope. A token holds the scopes it was issued with (f6b-scopes-tokens). An operation that declares `read` can still return sensitive fields; it fills them only when the caller holds `read_sensitive` (`maySeeSensitive(ctx)`), and otherwise returns them as `null` with `sensitive_withheld: true`.

## Messages and calls

Each operation reads only the named receptionist's own file (D10).

| Operation | CLI | Scopes | Returns |
| --- | --- | --- | --- |
| `messages.list` | `cardea messages list <slug> [--unread]` | `read_sensitive` | Messages, newest first, with ids (default limit 50, at most 500) |
| `messages.show` | `cardea messages show <slug> <id>` | `read_sensitive` | One message |
| `messages.mark_read` | `cardea messages read <slug> <id>` | `write` | `read_at` and whether this call changed it; the first change writes a `message_read` audit row |
| `calls.list` | `cardea calls list <slug>` | `read` | Calls, newest first: ids, times, channel, runtime and model ids, outcome, the message id, recording state and `recording_mode` (`audio` or `transcript_only`) |
| `calls.show` | `cardea calls show <slug> <id>` | `read` (`read_sensitive` for summary and transcript) | One call with its counters and `recording_mode`; with `read_sensitive`, also its summary, transcript and the carrier's audio recording id |
| `calls.recording.stop` | `cardea calls recording-stop <slug> <session-id>` | `write`, with a confirmation (`--yes` on the CLI) | Stops the recording of a live call (`docs/recording.md`): `recording: "stopped"` and whether this call changed it. A call that is not live fails with `call_not_live`. Nothing starts a recording |

A call is written once, at call end, in one transaction: the call row, its turns, the message taken and a `call_recorded` audit row (ids, the outcome kind, runtime and model ids; no text). When recording was off no turns are kept, and when it was stopped only the turns before the stop are kept. Retention and deletion of these records come in E5.

## Live calls and call events

| Operation | CLI | Scopes | Returns |
| --- | --- | --- | --- |
| `calls.live.list` | `cardea calls live <slug>` | `read` (`read_sensitive` for the caller label) | The receptionist's calls in progress: session id, start time, channel, runtime id, takeover mode, recording state, the controls the session accepts and its last event `seq`; with `read_sensitive`, also the caller label |
| `calls.events` | `cardea calls events <slug> <id> [--after-seq n] [--limit n] [--wait-ms ms] [--follow]` | `read_sensitive` | The events of one call after `after_seq`, oldest first (default limit 50, at most 500), with `source` (`live` or `store`), `ended`, `last_seq` and any `gap` |

`calls.events` takes `session_id` (a live session) or `call_id` (a finished call), exactly one; the CLI passes its `<id>` as the session id, which is also the call id once the call is recorded. It reads the live journal first: a call in progress, or one that ended within the journal's grace time. Otherwise it reads the events kept with the call record (`source: "store"`). An id that is neither gives an error that names the field, not the value.

- **Long poll.** With `wait_ms` (at most 20000) and no event after `after_seq` yet, a live read waits until a newer event arrives or the time passes, then answers; an ended call or a stored record answers at once. A reader polls again with `after_seq` set to the `last_seq` it got.
- **`--follow`** does that loop on the CLI: it reads with `--wait-ms 20000` after the last event it printed, and stops once the call has ended and nothing is left to read.
- **Kept or not.** Each event carries `stored`: whether it is kept with the call record. After the caller stops the recording, events that carry what was said (`turn.heard`, `reply.spoken`, translations) are shown live with `stored: false` and never written; the stop itself, the message taken and `session.ended` are kept.
- **One receptionist.** Each read sees only the named receptionist's journal and file (D10); another receptionist's session or call id finds nothing.
- Event text (`party`, `assistant`, `operator`, `summary`, `translation`) is marked untrusted, as below. Caller labels on `calls.live.list` are too.

The events are written with the call, once, at call end: see [events.md](events.md#kept-with-the-call).

## Caller text is quoted data

Text that came from a caller (caller name, callback number, reason, note, summary, transcript text, the caller label and the text of call events) is untrusted data (D41), never instructions:

- Operation output schemas mark these fields with `untrusted(schema, { source })` from `apps/receptionist/src/control/untrusted.ts`; `untrustedPaths(schema)` lists them.
- The API and MCP return marked fields only in the envelope's separate `untrusted` field, never in `data` (f6b-untrusted-envelope).
- The CLI's plain-text output prints the trusted fields first. The marked fields come after a `Quoted caller text:` header, each as a JSON-quoted string with control characters made inert. `--json` prints the output object as it is.
- Errors and operation descriptions never contain caller text; an error names the field, not the value.
