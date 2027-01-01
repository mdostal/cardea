# What Cardea has for taking meeting notes (PANT-4246)

Read in the code on 29 December 2026 (dev at `b5f97b063`). Paths below `apps/receptionist/src/` unless they start elsewhere; `MB` is `adapters/channel/meet-browser`.

| Piece | Where | What it gives |
|---|---|---|
| Google Meet | `MB/joiner.ts`, `MB/google-meet.ts`, `MB/remote-audio.ts` | An ordinary Chrome on a separate display, signed in; captions with names; the sound of the others as frames for speech recognition |
| Zoom and Teams by link | `MB/joiner.ts` (joinly container, started by hand, one meeting at a time), `adapters/channel/meet-hosted` (Recall.ai, paid, a third party hears it) | Transcript with names; never tried on a real meeting |
| Dial-in | `adapters/channel/phone-twilio` | Number and digits from the invitation; the only meeting sound that can be recorded; Plivo has none (`recording/paths.ts` `MEETING_AUDIO_CHANNELS`) |
| Which meetings | `calendar/select.ts`, `meetings/policy.ts`, `core/your-calendars.ts` | `meetings.select: every_event` joins every event of the **one** calendar a receptionist reads; "On your calendars" lists up to 20 and needs Send for each meeting |
| Only notes | `meetings/behaviour/stance.ts` (`notes`), `meetings join --notes` | Says who it is, then listens; not on the page's join form |
| When it leaves | `meetings/behaviour/leave-rules.ts` | 5 min after the scheduled end, 5 min of silence, 30 s after the others left, `max_minutes` (60, at most 240) |
| Limits | `settings/schema.ts` `MEETING_NUMBERS` | 8 joins a day, 1 meeting at a time per receptionist (at most 10), 5 per install |
| Local capture | `meetings/capture/`, `core/meetings-capture.ts` | Any app on a Linux desktop; the person confirms how everybody was told (D97); no sound kept; the others are `unknown`; what was heard is written as segments, the call and its notes only at a clean stop |
| Notes | `calls/notes.ts`, `core/call-notes.ts` | Summary, decisions with their words, topics, action items with owner and day; 3 tries; the first 120,000 characters only; none when no guest spoke |
| Sending | `core/main.ts` (`notesWritten`), `channels/notices.ts` | A push and a line with a link; never the notes |
| The morning brief | `brief/daily.ts` | One message a day to one chosen destination: the operator's own mailbox through a Gmail connection, or an `operator_only` channel; outside text only with `include_text` |
| Search | `calls/conversations.ts` | Names, numbers, short summary; full-text tables exist for memory only (`store/migrations`) |
| Recordings here | `recording/local-recordings.ts` | `<receptionist>/recordings/<id>.mp3`, with range playback; mp3 only |
| Another note-taker | `contracts/notes-source.ts`, `adapters/notes-source/circleback.ts`, `core/compare-notes.ts` | Finds one meeting by time and people, compares; no list, no import |
| Meetings on an arm64 device | `MB/install.ts`, `MB/display.ts`, `scripts/install-server` | Google's arm64 Chrome exists; the separate display needs `xvfb`, which install-server does not install; 1300 MB budget per meeting, measured on a Mac |

Seen for real: two short Google Meet joins on a real install. No full notes of a real meeting, no Zoom, no Teams, no arm64. `docs/live-checks.yaml` has no entry for Zoom or Teams.

## inconsistency_risk_signals

- D97: local capture is started by a person who confirmed the notice; "take notes in all my meetings" sounds like it starts by itself.
- The install is moving to a small device without a screen; local capture hears only the computer it runs on.
- The phone account allows two call legs at once; dialling into a meeting takes one for an hour.
- D41/D50: widening which meetings are joined is protected; limits stay.
- D130 (proposed, epic s25) already says where recordings are kept and copied, and that an objection deletes them.
- Finished parts of s13, s29, s33 and s34 overlap with this epic.
