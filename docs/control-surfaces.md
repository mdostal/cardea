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
| `calls.list` | `cardea calls list <slug>` | `read` | Calls, newest first: ids, times, channel, runtime and model ids, outcome, the message id, recording state |
| `calls.show` | `cardea calls show <slug> <id>` | `read` (`read_sensitive` for summary and transcript) | One call with its counters; with `read_sensitive`, also its summary and transcript |

A call is written once, at call end, in one transaction: the call row, its turns, the message taken and a `call_recorded` audit row (ids, the outcome kind, runtime and model ids; no text). When recording was off no turns are kept, and when it was stopped only the turns before the stop are kept. Retention and deletion of these records come in E5.

## Caller text is quoted data

Text that came from a caller (caller name, callback number, reason, note, summary, transcript text) is untrusted data (D41), never instructions:

- Operation output schemas mark these fields with `untrusted(schema, { source })` from `apps/receptionist/src/control/untrusted.ts`; `untrustedPaths(schema)` lists them.
- The API and MCP return marked fields only in the envelope's separate `untrusted` field, never in `data` (f6b-untrusted-envelope).
- The CLI's plain-text output prints the trusted fields first. The marked fields come after a `Quoted caller text:` header, each as a JSON-quoted string with control characters made inert. `--json` prints the output object as it is.
- Errors and operation descriptions never contain caller text; an error names the field, not the value.
