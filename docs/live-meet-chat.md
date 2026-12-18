# Google Meet chat (PANT-2761)

Use one DOM reader for the admitted browser joiner and an operator-started bridge to an existing tab. Keep the browser session, meeting choice and credentials outside page control. The bridge must never join, click, launch or quit the operator's Chrome. Zoom and Teams web adapters can follow separately.

## Acceptance and boundary checks

- Replay a reduced panel fixture with grouped messages, a remount and hostile text. Ignore notices and keep chat out of the caption and speech paths.
- Bind capture to a receptionist and meeting. Reuse the import key and retention. Publish only committed inserts as meeting.chat to that receptionist's stream, with both labels and words under untrusted.
- Exercise the operator write on CLI, API and full MCP. Reject unknown meetings. Never echo message content in errors, logs or audit.
- A missing panel or failed write must leave conversation polling intact. Retry visible messages without publishing duplicates. Test offline with fakes and run scripts/verify before review.
