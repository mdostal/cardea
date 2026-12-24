---
epic: cardea-s19-cover-when-late
ticket: PANT-3363
round_number: 1
source_draft: docs/plan.md, first draft (not committed on its own)
base: origin/dev 0d3127bc
generated: 2026-12-23
reviewer: the author, grilling their own draft; no independent reviewer has read it
unresolved_count: 5
---

# Grill record: cover for me, round 1

The first draft was checked against `CLAUDE.md`, the locked decisions, `docs/meetings.md`, `docs/takeover.md` and the meeting code on `dev`. 18 findings: 13 changed the plan or a story, and 5 can only be settled by the operator or a run.

| # | Finding | Severity | Answer |
|---|---|---|---|
| G1 | The ticket judges the operator's joining "from who is in the meeting". A participant name is chosen by whoever joins, and `docs/meetings.md:300` says nobody in the meeting is ever taken for the operator. | blocker | A name match only stands the assistant down (not starting, or handing back). Nothing that widens what it does comes from a name. A guest who joins as the operator gets a note-taker (plan section 4, S19.12). |
| G2 | The draft let the operator answer "start now" by replying to the Slack notice. `channels/notices.ts` reads nothing written back, and a channel id proves nothing about who wrote. | blocker | Answers come only from the operator UI, push (which opens it), CLI, API and MCP. Slack replies wait for s18's verified direct message (S18.20). Decision 2. |
| G3 | "Carry on hosting" spoken in the room by the operator is natural, but the speaker is known only by a tile name. | tension | Default: only from the operator's surfaces. Decision 4. **Open.** |
| G4 | "When it cannot tell, it asks the room once" leaves out what happens when the room says nothing, or a guest says yes. | should fix | A yes or silence counts as present: notes only, and the operator is told. Only a clear no lets the countdown run. Decision 3. **Open.** |
| G5 | With `stance: auto`, `createStanceKeeper` turns host into guest when a third person joins a meeting somebody else organises. Covering would stop at the third arrival. | should fix | While covering, the stance is held at `host` by the cover state, not by `auto`. Back in notes, the earlier stance returns (S19.31). |
| G6 | A meeting that lists `meetings.operator_address` answers only when addressed and forwards nobody. Hosting needs answering everyone. | should fix | Covering lifts addressed-only for its time and keeps `mayForward` false: there is nobody to put through to (S19.31). |
| G7 | The quiet rule (`leave-rules.ts`: quiet or alone for 5 minutes) would send the assistant away while people sit and wait for N, before it ever starts. | blocker | While the countdown or the operator's "wait" runs and somebody besides the assistant is there, the quiet rule is held. "Alone" still applies (S19.30). |
| G8 | "Never starts alone" must not count recorder bots or another AI note-taker as people. | should fix | Only people count, by the existing recorder flag (`meet-page.ts:845-864`); an unknown bot counts as a person, so it may start with one bot and one person but never with bots only (S19.30). |
| G9 | The research brief (PANT-3324) may hold inside facts, and an external meeting's role must not gain them. | blocker | The brief reaches the host only through PANT-3342's per-role setting, which decides what an outside role may read. Covering adds no path of its own. A canary test checks it (S19.50). |
| G10 | The one-line status at hand-back could repeat the brief or a private note to the room. | should fix | The line is built from what was said in the room and the agenda items only, and goes through the same output guard as any room line (S19.41). |
| G11 | "Finishes its sentence" needs the hand-back to wait for the end of the current utterance, not cut it, and to start no new turn. | should fix | Hand-back marks the turn as last; the current reply plays out, no new turn starts, then the status line is said (S19.40). |
| G12 | A per-meeting override to cover on a role that has it off would get around D41. | should fix | A meeting may switch to cover only when its role allows cover; notes only is always free. Decision 1. |
| G13 | Push carries only `{kind, id}` (D77, D92); the question text cannot go in it. | should fix | A new push kind `cover`; the text is in the live view it opens. Notice channels get the question and a link (S19.20). |
| G14 | The ticket says "wait 5 more minutes" with no limit; repeated waits keep a room waiting forever. | should fix | Three waits at most; then only start, notes only or cancel are offered (S19.21). |
| G15 | "Cancel" is not defined. | tension | Default: a fixed line that promises nothing, then it leaves; the calendar is not touched. Decision 5. **Open.** |
| G16 | The private catch-up is what guests said. On Slack it leaves the machine. | tension | Default: in full in the live view, "catch-up ready" plus a link on a notice channel. Decision 6. **Open.** |
| G17 | It joins late (`late_join_minutes`) after N has already passed. | should fix | It asks the operator at once and starts after 2 minutes unless told otherwise; the opening line is the same (S19.22). |
| G18 | Nobody has heard the Meet seat speak in a real meeting (`meeting-live-check` L1 `not_run`). | tension | The scripted half of the rehearsal needs nothing live; the live half waits for L1 to pass. **Open until run.** |

## Checked and left alone

- **Fixed rules (D38).** Covering uses the existing host rules (`+meeting-host/2`) and changes none.
- **Call tools (D104).** Hosting uses the role's own host tools; covering grants none.
- **Recording (D51).** The notice is said as today; covering changes nothing about what is kept.
- **Control surfaces (D27).** Every new setting and reply is one operation on the CLI, API and MCP, plus the UI.
- **Engine boundary (D22).** The engine learns nothing about covering; the state lives in `meetings/`.
