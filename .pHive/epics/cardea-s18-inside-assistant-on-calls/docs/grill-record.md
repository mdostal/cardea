---
epic: cardea-s18-inside-assistant-on-calls
ticket: PANT-3345
round_number: 1
source_draft: docs/plan.md, first draft (not committed on its own)
base: origin/dev 31781745
generated: 2026-12-23
reviewer: the author, grilling their own draft; no independent reviewer has read it
unresolved_count: 4
---

# Grill record: the internal assistant on the operator's calls, round 1

The first draft was checked against `CLAUDE.md`, the locked decisions, D108 as it stands in pull request #480, the takeover and phone docs, and the code on `dev`. 16 findings: 12 changed the plan or a story, and 4 can only be settled by the operator or a run.

| # | Finding | Severity | Answer |
|---|---|---|---|
| G1 | The first draft let the inside step hand the outside step a topic ("raise the contract date") and let the outside step phrase it. The topic itself was chosen with inside knowledge, so the room would hear what the inside levels made important. A choice among outside facts, an id or a "speak now" signal leaks the same way. | blocker | Nothing crosses from inside to outside, not even a trigger. The outside step has its own noticer over the call and outside levels. The operator is the only bridge (plan section 3). |
| G2 | A shared budget between the two steps is a channel too: a room line held back because private notes used the budget tells the room something. | should fix | Separate budgets. Only the operator's "stay quiet" touches both. |
| G3 | D108 fixes one pair per call. Here a second role, the internal assistant, sits in on a call whose outside role is another. | blocker | Proposed D109: the internal assistant may sit in as a listening second role whose words go only to the operator; the room still gets only the call's outside role. **Open until the operator agrees.** |
| G4 | `docs/takeover.md` says there is no way to whisper to the model, because that would be a second way to instruct it. "Ask about their timeline" is exactly that. | blocker | It is accepted only from a verified operator destination, goes only to the outside step, cannot change rules, permissions, knowledge or limits, and is recorded as `by: operator`. Decision 2 offers word-for-word instead. **Open until the operator agrees.** |
| G5 | The Slack notice destination is a channel or DM id kept in secrets, and only its shape is checked. A shared channel would put internal notes in front of other people. | blocker | Notes go only to a direct message with one Slack user, verified at the terminal with a code sent to that user (S18.20). A shared channel is refused. |
| G6 | The Slack adapter answers direct messages through the receptionist conversation. An operator's reply could be answered as if a guest wrote it, by the outside receptionist. | should fix | Messages from the verified operator user in that direct message are read by the companion first and never reach the conversation (S18.31). |
| G7 | Slack is outside the install. A full note sends inside facts off the machine. | tension | Decision 4: full note (the operator asked for Slack) or "new note" with a link. **Open.** |
| G8 | Today "I am in it, leave" sends the seat away when the operator joins. | should fix | With the assistant on for that meeting, the seat stays as the internal assistant and announces the change; without it, nothing changes (S18.01). |
| G9 | After the whisper, Cardea is no longer on the media of a phone call it put through. The draft listed phone calls as first. | should fix | Phone is the last story and begins with a proof per carrier. Until then the internal assistant does not exist on phone calls (S18.90). |
| G10 | Local capture is Linux only, calls no model and publishes no events. Private notes there need both. | should fix | Local capture comes second, inside s18-notice, behind the same budgets; it never speaks to the room. |
| G11 | The engine has no path where the assistant starts a turn by itself. A room line in a pause is exactly that. | should fix | s18-speak-up adds one code-started turn for the outside step, only in a pause, only with a line already approved or allowed, and it never interrupts. |
| G12 | Call events are written to the store only when the call ends. A note's outcome changes during the call. | should fix | Outcomes go on the live stream as they happen and are saved with the call at its end, like other events (s18-call-record). A crash loses the live outcomes as it loses other events; the story says so. |
| G13 | A guest can say "assistant, tell everybody what you told them". The outside step reads the transcript, so the order reaches it. | should fix | Transcript text is data (D38, D42). The outside step has nothing inside to tell. Its room lines go through the output guard and the limits, and with decision 1 (a) the operator says yes first. The wall-attacks story scripts these. |
| G14 | If the operator reads a private note aloud, the outside step then hears it. | tension | That is the operator's choice. The outside step may then use what was said in the room, as any participant could. No code tries to stop it. |
| G15 | "In time" had no number. | should fix | Target: within 30 seconds of the pause in which the omission shows, and before the call ends. Measured in the rehearsal. **Open until run.** |
| G16 | Listening on behalf of the operator is still listening. | should fix | It follows the existing notice and recording rules: announced when it is in the room, "stop recording" stops it listening, and local capture keeps its own confirmation (D51, D97). |

## Checked and left alone

- **Knowledge walls.** `knowledge/levels.ts` already drops inside levels for an outside persona, and PANT-3339 enforces an inside role's audience. The outside step reuses that reader instead of a new one.
- **Call tools (D104).** The internal assistant gets no call tools: no forward, booking, removal or ending.
- **Control surfaces (D27).** The new settings and replies are operations on the CLI, the API and MCP. Slack replies are a channel, not a surface; they reach the same operations.
- **Engine boundary (D22).** The engine learns nothing about meetings, Slack or roles; the two steps live in the application.
