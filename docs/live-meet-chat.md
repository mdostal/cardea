# Google Meet chat (PANT-2761)

Use one DOM reader for the admitted browser joiner and an operator-started bridge to an existing tab. Keep the browser session, meeting choice and credentials outside page control. The bridge must never join, click, launch or quit the operator's Chrome. Zoom and Teams web adapters can follow separately.

## Acceptance and boundary checks

- Replay a reduced panel fixture with grouped messages, a remount and hostile text. Ignore notices and keep chat out of the caption and speech paths.
- Bind capture to a receptionist and meeting. Reuse the import key and retention. Publish only committed inserts as meeting.chat to that receptionist's stream, with both labels and words under untrusted.
- Exercise the operator write on CLI, API and full MCP. Reject unknown meetings. Never echo message content in errors, logs or audit.
- A missing panel or failed write must leave conversation polling intact. Retry visible messages without publishing duplicates. Test offline with fakes and run scripts/verify before review.

## With the joiner

Use the normal signed-in Chrome attach mode described in [meetings](meetings.md). After admission the joiner opens the English chat panel when available and samples it once a second. It sends nothing to the chat, except the operator's own intro in a [networking meeting](networking-mode.md) when invited. Only rendered messages with a sender and timestamp are captured. For clock-only labels it uses the browser's local day and time, treating a future clock as yesterday. Missing, disabled, virtualized or changed panels can leave gaps. Check the saved messages and import a saved copy if necessary.

## From your own tab

Use this when attending a meeting yourself. Pick a Google Meet invitation for this receptionist from `cardea meetings list <slug>`. The service checks the room code against the stored link. When the scheduler has deleted that link after a missed, skipped or failed join, only your choice of meeting id identifies the destination. Double-check the id before starting. Get permission to keep chat before capturing it.

Build with `npm run build` and run Cardea on the default local operator port. Outside the repository, use a private directory for the operator's Chrome profile and header. Use a separate profile from the joiner. The debugging port gives local processes control of this Chrome. Use it only on a trusted machine and quit Chrome after capture.

```sh
dir="$CARDEA_HOME/meet-observer"
mkdir -m 700 -p "$dir"
cardea token show --header-file "$dir/operator.hdr"
google-chrome-stable --user-data-dir="$dir/chrome" --remote-debugging-address=127.0.0.1 --remote-debugging-port=0
```

Sign in yourself, join exactly one Meet room and keep its chat panel open. The bridge is a developer tool and is not part of a Cardea install: since 0.1.2 it is kept with the other operations tooling in the `cardea-ops` repository (D259). It reads the chat panel of your tab and sends what it sees to the `meetings.chat.live` operation of the running service, which any bridge of your own can call as well. In another terminal at the repository root, with `cardea-ops` checked out beside it, set the same directory and supply the receptionist slug and meeting id.

```sh
dir="$CARDEA_HOME/meet-observer"
node ../cardea-ops/scripts/observe-meet.mjs "$slug" "$id" "$dir" "$dir/operator.hdr"
```

The bridge prints counts. Stop with Ctrl+C, close Chrome and remove the temporary header file. If the bridge stops on an API failure, restart it with the panel still open. The bridge sends batches to the running service. Its receptionist-wide event stream emits `meeting.chat` with `data.sentAtMs` and marked `untrusted.author` and `untrusted.text`. The stream is live only. Read history with `cardea meetings chat list <slug> <id>`.

## Fixture provenance

The legacy selectors in the reduced panel test follow the saved HTML in `leiterenato/salesassist` at `629373b6989845623f80ec2bdc90f40e006b3bfd`, file `extension/fsr-assist/mod-testes.html`. The grouped rows are synthetic. Neither establishes compatibility with the current live Meet UI.
