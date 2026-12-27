---
epic: cardea-s24-live-call-screen
ticket: PANT-3341
status: planned (one author, grilled once by the author, see section 11; the operator has not reviewed it). Build nothing until the operator agrees proposed D125 and answers the five questions of section 9.
decisions: D10, D22, D27, D38, D41, D42, D46, D47, D49, D51, D52, D58, D97, D104, D108, D109, D110, proposed D118, D120, D121, D123, proposed D125
generated: 2026-12-25
base: origin/dev b04778703; reads origin/pant-3349-private-notes-delivery 4bb9ae922 (PR #591, PANT-3349, not merged yet)
---

# The live call screen: quick notes, overview, research and a private back and forth with Cardea

## 1. What the operator asked for

Operator, 23 December 2026, taken off the backlog on 25 December 2026: a screen the operator keeps open while they are in a call, fed live by Cardea, with four parts:

- **Quick notes:** short points as the conversation goes, plus the operator's own notes.
- **Overview:** who is on, the purpose, time left, what is agreed and what is still open.
- **Research:** the booking brief of PANT-3324 (D109), and new lookups as names or topics come up, each with its source.
- **Back and forth with Cardea:** Cardea posts suggestions and answers, and the operator can type a question. None of it is spoken or shown to the other people in the call.

It is a view on the live event stream and operator view (D46 to D48), not a second pipeline. It is on the operator listener only. Caller text and web text are plain text, never instructions. Built on `dev` for the release after 0.1 (0.1 is held on `release/0.1`). Tested with stand-ins; anything that needs a real call goes into `docs/live-checks.yaml` as not proven live.

Done when: in a scripted meeting on the fake Meet page with the internal assistant sitting in, the screen shows who is on, the purpose and the time left from the start, the first quick point within 20 seconds of the pause after the line it is about, an agreed item and an open item that each name the line they came from, the booking brief, a homepage lookup for a company named in the call with its source, and an answer to a typed question. Nothing the screen shows reaches the room, the meeting chat, a guest channel or the outside step's input. Saying "stop recording" in the meeting stops every model step of the screen. The spend of the screen's steps stays under its limit. This holds on a 1920 x 1080 window and a 390 x 844 phone window, and the real checks are in `docs/live-checks.yaml` as `not_run`.

## 2. What exists already (read on dev and on PR #591)

| Piece | Where | What the screen takes from it |
|---|---|---|
| One typed event stream per receptionist, with `seq`, resume and the untrusted rule | `apps/receptionist/src/events/types.ts`, `docs/events.md` | Everything; the screen opens no stream of its own |
| The live panel and its pure reducer | `apps/operator-ui/src/screens/LivePanel.tsx`, `src/live/reduce.ts`, `src/live/MeetingBar.tsx`, `src/live/meeting.ts` | The meeting bar, the timer, `UntrustedText`, the "New lines" scroll rule |
| `meeting.state` with people joining and leaving (names as untrusted `party` text), `meeting.chat`, `meeting.knock` | `events/types.ts` | Who is on |
| The internal assistant sitting in, announced, listening only, stopped by "stop recording" or "leave" (s18-sit-in, proposed D118) | `apps/receptionist/src/meetings/companion/sit-in.ts`, `docs/meetings.md` | The only way the screen hears a meeting the operator attends with a seat in it |
| The inside step's private notes, `companion.note`, audience `operator_only` (s18-notice, proposed D121) | `meetings/companion/notice.ts`, `inside.ts` | Cardea's suggestions in the back and forth panel; its cost counting (`noticeCostCents`) |
| Where a note goes: the live view always, one verified Slack DM, push says "New note" only (s18-private-notes, PR #591, proposed D123) | `meetings/companion/delivery.ts`, `slack-destination.ts`, `companion.state` `delivery` | The note's delivery state on the screen; nothing new goes to Slack |
| The wall: every inside string registered, checked before every outside model call (s18-room-writer, proposed D120) | `meetings/companion/wall.ts` (`createCallWall`, `InsideOutput.register`) | Every string the screen's steps write is registered, so none can reach the room |
| Booking research: a public brief with a source per claim, kept apart from the operator's private notes (D109) | `apps/receptionist/src/booking/brief.ts` (`research`, `CompanyLookup`, `publicCompany`, `readPublicResearch`), `docs/booking-brief.md` | The brief in the research panel; the homepage lookup for new lookups |
| Local capture on Linux, with its own confirmation and notice (D97) | `docs/meetings.md`, `meetings.companion.capture_feed` | A second way in, private parts only |
| Notes by topic and action items, written after the call | `docs/recording.md` | Not live; the screen does not replace them |
| Dated typical prices, and the inside step's cost units | `apps/receptionist/src/adapters/prices.ts`, `notice.ts:186` | Section 9.4 |

What is missing: a screen that puts these together; live quick points and an agreed and open list while the call runs; the operator's own notes; lookups during the call; and a way to type a question to Cardea about the call.

## 3. The shape in one paragraph

The screen is a new route of the operator UI, `/screen/<meeting id>`, that reads the receptionist's existing event stream through the same reducer as the live panel and lays it out in four panels. Who is on, the purpose and the time left come from events and records that exist, with no model. Three small producers, all inside steps of the internal assistant (D108) and all `operator_only` like `companion.note`, add the rest to the same stream: a **points step** that writes quick points and keeps the agreed and open list, an **ask step** that answers the operator's typed questions, and a **lookup step** that fetches a public homepage for a company named in the call when the operator asks. The operator's own notes are an operation that publishes an event. Every string any of them writes is registered with the call's wall (D120), so the outside step can never carry it to the room, and none of it is ever spoken, posted in chat or sent to a guest channel. They run only while Cardea is announced in the call and listening, they stop on "stop recording", and they share one spend limit per call.

```mermaid
flowchart LR
  accTitle: The live call screen is a view on the stream
  accDescr: Which producers write to the operator-only stream, and what the screen reads
  M[Meeting: fake Meet page or real Meet, seat sitting in] -->|turn.heard, meeting.state| B[(Receptionist event stream)]
  N[s18 inside step] -->|companion.note| B
  P[Points step] -->|screen.point, screen.agenda| B
  A[Ask step] -->|screen.answer| B
  L[Lookup step] -->|screen.lookup| B
  O[Operator's own notes, an operation] -->|screen.note| B
  K[(Booking brief, D109)] --> S
  B -->|operator_only, signed-in browser| S[/screen/meeting id/]
  P & A & L & N -.->|every string registered| W{{Call wall, D120}}
  W -.->|refuses| R[Outside step: room lines]
  S -->|typed question| A
  S -->|look this up| L
  S -->|my note| O
```

## 4. The four panels

### 4.1 Overview (no model for the first three lines)

| Line | Source | Rule |
|---|---|---|
| Who is on | `meeting.state` joins and leaves, recorders shown apart ("1 recorder") | Names through `UntrustedText`; the operator's own name is "you"; the assistant is shown by its assistant name with "AI, listening" |
| Purpose | The booking's stated purpose from the operator's private part of the brief (D109); otherwise the meeting title from the operator's own calendar; otherwise "No purpose given" | Operator data, never shown to a guest; the title is private calendar data and stays on the operator listener |
| Time left | The meeting's scheduled end from the meeting record, counted down on the client | After the end: "over by 4 min". No end known: the time since it started. A `timer`, never a live region |
| Agreed | `screen.agenda` items of kind `agreed` | Each names the line it came from; clicking shows that line |
| Still open | `screen.agenda` items of kind `open`, and agenda points (`coverAgenda`) nobody has touched | An open item that becomes agreed moves, it is not doubled |
| Spend | `screen.state` | "Notes and answers: 12¢ of 40¢ so far" (section 9.4) |

### 4.2 Quick notes

- **Points from Cardea** (`screen.point`): at most 120 characters each, one idea, naming the line or lines it came from. Newest at the bottom, the "New lines" rule of the live panel.
- **The operator's own notes** (`screen.note`): typed in a box under the list, Enter adds. They sit in the same list, marked "you". The operator can pin, edit and delete their own; Cardea's points can be pinned or hidden, never edited (they carry their source).
- After the call, both stay on the call record next to the notes by topic, and follow transcript retention and erasing a person.

### 4.3 Research

- **The brief** of the booking (D109), public part only, each claim with its source page, quoted. If there was none: "No brief for this meeting."
- **Names and companies heard**: the points step lists candidates (a company or a web address somebody said), as untrusted text, each with a "Look up" button. Nothing is looked up without the press, by default (question 5, section 9.5).
- **A lookup** (`screen.lookup`): pending, then the page's own description quoted, the host it came from and when it was read, or "Nothing found on that page". The host opens in a new tab with no opener and no referrer, `https:` only, the rule of `meetings.open`.
- No model reads a page. Like the brief, the description is quoted, not summarised.

### 4.4 Back and forth with Cardea

- **Suggestions**: the s18 private notes (`companion.note`) appear here, with their kind, their sources and where each went (PR #591's `delivery` state). When s18-operator-replies is merged, its replies ("stay quiet", "more", "less", "useful", "not useful") are buttons on each note.
- **Questions**: a box. The operator types ("what did she say about the budget?", "have we met this company before?"), Cardea answers in the same panel (`screen.answer`), naming the lines and the knowledge entries it used. Answers are never spoken.
- **Never to the room**: the panel has no "say this" button. Putting words in the room stays with the existing controls (`calls.live.say`, and s18's "ask about" and "say:" once built), which are the operator's own words.

## 5. The producers

All three are inside steps of the internal role: they may read what that role is granted (D58), their output has its own origin and audience `operator_only`, and they are published the way `companion.note` is, so the live journal, a guest channel and the meeting stream never see them. Each is one model call with no tools, under fixed rules, with call text and page text passed as marked data (D38, D42). Code, never the model, holds the limits.

| Step | Runs | Reads | Writes | Code drops |
|---|---|---|---|---|
| Points | On a pause of 1.5 seconds, and at most every 45 seconds while people keep talking; never twice within 20 seconds | The new lines since its last run, the last 20 points, the current agreed and open list, the agenda | Up to 3 points, changes to the agreed and open list, candidates for lookup | A point naming no line it was given; a repeat of an earlier point; an agreed or open item naming no line; a candidate that is not a word or host from a line |
| Ask | When the operator sends a question; at most one at a time per call | The transcript so far (cut to the last 8,000 tokens), the operator's own notes, the brief, the s18 notes, the inside knowledge levels the role is granted | One answer, at most 600 characters, naming lines and entries | An answer naming nothing it was given is shown as "I could not find that in the call" |
| Lookup | When the operator presses "Look up" (or automatically, if switched on) | One host; through the `lookup` capability (section 9.5) | The page's description, quoted, with the host and time | A host that is not a registrable public domain, an IP address, a free mail domain (the brief's rule) |

Every string the three steps write is registered with the call's wall (`InsideOutput.register`) the moment it is written, as the s18 inside step's are. The operator's own notes are registered too. The outside step therefore refuses any input that carries five words in a row of them that nobody said in the call (D120).

## 6. Events and operations

New event types, all `operator_only`, each with `seq` like the rest:

| Type | `data` | `untrusted` |
|---|---|---|
| `screen.point` | `pointId`, `lines` (the `seq` of the turns it names), optional `hidden`, `pinned` | `text`: the point (model text written from call text, so untrusted) |
| `screen.agenda` | `itemId`, `kind` (`agreed`, `open`), `change` (`added`, `moved`, `dropped`), `lines` | `text` |
| `screen.candidate` | `candidateId`, `lines` | `text`: the name or host heard |
| `screen.lookup` | `lookupId`, `state` (`pending`, `found`, `nothing`, `refused`, `failed`), optional `reason` | `host`, `description` (page text) |
| `screen.ask` | `askId`, `by: operator` | none: the question is operator text, in `data.text` |
| `screen.answer` | `askId`, `lines`, `entries` (knowledge entry ids) | `text` |
| `screen.note` | `noteId`, `change` (`added`, `edited`, `deleted`, `pinned`), `text` (operator text) | none |
| `screen.state` | `step` (`points`, `ask`, `lookup`), `state` (`running`, `stopped`), optional `reason` (`spend_limit`, `listening_stopped`, `switched_off`, `ended`), `spentCents` | none |

New operations, on the CLI and the operator API (D27):

| Operation | Class | MCP |
|---|---|---|
| `screen.show <slug> <meeting id>` | read; `read_sensitive`, like the event stream | yes, but the `untrusted` fields stay marked |
| `screen.note.add`, `screen.note.edit`, `screen.note.delete`, `screen.note.pin` | plain; `write` | no: written exclusion. The operator's private notes on a live call are the operator's own words (like `meetings.intro.approve`) |
| `screen.ask` | plain; `write` | no: written exclusion. A question to the internal assistant about a live call stays on the operator's own paths, terminal and signed-in browser (the boundary of s22, proposed D114) |
| `screen.lookup` | plain; `write` | no: written exclusion, same reason |
| `screen.point.hide`, `screen.point.pin` | plain; `write` | yes |

The settings (section 9) are on all three surfaces; the protected ones only create a pending approval over the API and MCP (D41), and are browser-approvable (D110) because none of them sends anything out of the install except `lookup.search`.

## 7. Where the screen works

| Call | Feeds the screen | Note |
|---|---|---|
| Google Meet meeting the operator attends, seat sitting in (s18-sit-in) | Everything | First, and the done-when case |
| Meeting captured locally on Linux (D97, `meetings.companion.capture_feed`) | Everything except the people list when capture does not give names | Capture keeps its own confirmation and notice |
| A meeting or call Cardea hosts alone, the operator watching | The overview, the brief, the operator's notes, questions; points on | Same view, same rules; useful when the operator steps in |
| A phone call Cardea put through to the operator | Nothing: after the whisper Cardea leaves the media | Waits for s18-phone-sit-in and its carrier proof |
| Zoom and Teams | Only through local capture | As s18 |

## 8. Stories

| Id | Title | Depends on |
|---|---|---|
| s24-screen-shell | The screen's route, its layout on a second monitor and a phone, and the overview from events that exist (who, purpose, time left), with no new producer | s18-private-notes (PR #591) merged |
| s24-listening-gate | The screen's steps run only while Cardea is announced and listening; "stop recording", "leave" and the end stop them; no screen where Cardea cannot be announced | s24-screen-shell |
| s24-own-notes | The operator's own notes: operations, events, on the call record, retention, registered with the wall | s24-screen-shell |
| s24-points | The points step: quick points, the agreed and open list, lookup candidates; limits, spend, drops by reason | s24-listening-gate |
| s24-ask-cardea | The back and forth: s18 notes as suggestions, the ask step, answers that name their sources, never spoken | s24-points |
| s24-research | The brief on the screen, the `lookup` capability with `lookup.homepage`, look up on a press | s24-points |
| s24-rehearsal | The scripted meeting of the done-when line on both window sizes, speed and spend measured with stand-ins, the live checks written as `not_run` | all above |

```mermaid
flowchart LR
  accTitle: Story order
  accDescr: Which stories wait for which
  A[s24-screen-shell] --> B[s24-listening-gate]
  A --> C[s24-own-notes]
  B --> D[s24-points]
  D --> E[s24-ask-cardea]
  D --> F[s24-research]
  C --> G[s24-rehearsal]
  E --> G
  F --> G
```

Critical path: s24-screen-shell, s24-listening-gate, s24-points, s24-ask-cardea, s24-rehearsal. s24-own-notes and s24-research can run beside it.

Live checks the stories add to `docs/live-checks.yaml`, each `not_run` with stand-in evidence only:

- `live-screen-meet`: in a real Google Meet with the seat sitting in, the screen shows who is on, the purpose and the time left, and quick points within the targets of section 9.3; measured times recorded.
- `live-screen-stop`: "stop recording" said by a guest in a real meeting stops every step within 2 seconds, and the screen says so.
- `live-screen-phone`: the screen used on a real phone (the installed app, D77) during a real meeting, with the laptop in the meeting.
- `live-screen-lookup`: a real homepage looked up from a name heard in a real meeting, with its source.
- `live-screen-cost`: the spend of one real hour-long meeting against section 9.4's estimate, with the model's real token counts.

## 9. The five questions, each with a recommended default

### 9.1 Calls where Cardea only listens: consent and the announcement

The screen adds no listener and no recording. It is fed only where Cardea already hears a call under rules that exist: the seat sitting in (announced once, a line to late arrivals, "not a person" when asked, D49, D52, proposed D118), local capture (its own confirmation and notice, D97), or a call Cardea hosts (the announcement of `docs/recording.md`).

**Recommended default:**

1. **No unannounced listening.** A screen step runs only while the meeting's companion is `sitting_in` (or capture is running with its notice, or Cardea hosts). Where Cardea is not in the call, the screen shows the overview, the brief and the operator's own notes, and says "Cardea is not in this call, so no notes from it".
2. **"Stop recording" stops the screen too.** From anybody, at once, in code: every step stops for the rest of the meeting (`screen.state` `stopped` `listening_stopped`), and the screen says who stopped it in the words s18 uses. The operator's own notes keep working.
3. **What was heard before the stop stays usable by the operator.** The ask step may still answer from the lines heard before the stop (they are kept anyway, as the transcript), and hears nothing new. Alternative: a stop also ends the ask step. *Recommended: keep it, since the transcript is kept under the operator's retention either way.*
4. **The announcement does not change.** It already says that an AI assistant is listening and that "stop recording" stops it. The screen is the operator's private notes of what that assistant hears. Lookups send no call text out (9.5), so nothing more needs announcing. If the operator switches on `lookup.search` (a search service gets the words looked up), the announcement gains "and may look up names mentioned" (question for the operator, see D125 (5)).
5. **Audio is not needed.** The screen uses the transcript; it never turns audio recording on, and `meetings.record_audio` is unchanged.

### 9.2 Layout on a second monitor and on a phone

**Recommended default:** one route, three widths, the same panels.

| Width | Layout |
|---|---|
| 1280 px and wider (the second monitor) | A band across the top with the overview's who, purpose, time left and spend. Below it three columns: quick notes (with the own-note box at its foot) on the left, agreed and open with research under it in the middle, and Cardea on the right (with the question box at its foot). Each column scrolls by itself |
| 768 to 1279 px | Two columns: quick notes and Cardea; agreed and open and research in a tab under the band |
| Under 768 px (a phone) | A small sticky band (time left, how many people, purpose cut to one line), then four tabs: Notes, Cardea, Overview, Research, each with a count of what is new since it was last open. The question box and the note box sit above the keyboard |

- **Opening it.** A "Call screen" button on the live panel's meeting bar and on the meeting's card opens it in a new window, sized for a second monitor; the installed app (D77) opens it full screen. It needs a signed-in session, like every screen.
- **Screen sharing.** The screen holds private notes. When the operator shares a screen in the meeting, sharing this window would show it. The band carries a "Private: do not share" mark, and Escape (or a tap on the band) blanks the panels until it is pressed again. Cardea cannot know what is being shared; this is written as a known limit.
- **Quiet by default.** No sound and no vibration from the screen itself; a push for a new note is s18's (`push.companion`) and says "New note" only. New items are announced through one `aria-live="polite"` region per panel; the timer is never a live region.
- **Colours and type** come from the design tokens of `docs/operator-ui.md`; caller and page text always through `UntrustedText`.

### 9.3 How fast things must appear

Nothing below has been measured. Each target is checked in the scripted rehearsal with stand-ins (the model and the captions are fakes there, so it measures Cardea's own part), and in the live checks of section 8 for the real figures. Meet's captions add their own delay, which is not Cardea's and is recorded apart.

**Recommended targets (Cardea's own part, from the event that triggers it to the screen):**

| What | Target |
|---|---|
| Who joined or left, purpose, time left | Within 2 seconds of the `meeting.state` event; the timer ticks on the client |
| A quick point | Within 20 seconds of the end of the pause after the line it is about (95 in 100); within 10 seconds for half |
| An agreed or open item | Within 60 seconds of the line it came from |
| An answer to a typed question | The first answer within 8 seconds (95 in 100), "thinking" shown at once |
| A lookup | Within 15 seconds of the press (the page fetch times out at 10), "looking up" shown at once |
| An s18 note | Its own target, within 30 seconds of the pause in which the omission shows (unchanged) |
| An operator's own note | On every open screen within 1 second of Enter |

A step that misses a target writes nothing late: a point whose lines are more than 120 seconds old by the time the model answers is dropped (`stale`), so the screen never fills with points about a topic long gone.

### 9.4 Cost per call

Cardea keeps no prices (D8) and the screen's model calls are side calls, which `usage.list` does not count today (`docs/usage.md`). The screen counts its own spend the way the s18 inside step does (`noticeCostCents`: input tokens plus four times output tokens, 10,000 units to the cent, an estimate, not the configured model's real price) and shows it on the band.

**Estimate for one hour-long meeting (assumptions marked, not measured):**

| Step | Runs in an hour (assumed) | Tokens per run (assumed) | Cents |
|---|---|---|---|
| Points | 60 (its cap; one every 45 to 60 seconds of talk) | 2,000 in, 150 out | 60 x 0.26 = 15.6 |
| Agreed and open (same step, a larger run every fourth time) | 15 | 3,500 in, 250 out | 15 x 0.45 = 6.8 |
| Ask | 10 questions | 8,000 in, 300 out | 10 x 0.92 = 9.2 |
| Lookup (`lookup.homepage`) | up to 10 | no model | 0 |
| **Screen total** | | | **about 32¢** |
| s18 inside notes, its own limit | | | at most 25¢ |

Speech costs nothing more: the screen uses the captions the seat already takes.

**Recommended default:** one spend limit for the screen's steps per call, `screen.spend_cents`, **40¢** (range 5 to 300), a protected setting like s18's `meetings.companion.spend_cents`, and separate from it, so the screen cannot eat the notes' budget or the other way round. Per-step caps in code: points 60 runs, asks 20, lookups 10. At the limit the model steps stop for the rest of the call (`screen.state` `spend_limit`), and the screen says so; the overview, the brief and the operator's notes keep working. The real figures of one hour-long meeting are a live check (`live-screen-cost`), and the estimate is replaced by them.

### 9.5 Research during the call (needed to answer the brief's research part safely)

New lookups send something to the outside world. The brief already has a safe way: fetch one HTTPS homepage of a company host, follow no redirect, quote its description, no model (D109).

**Recommended default:** a new capability `lookup` behind the adapter pattern (D16 to D19), with `lookup.homepage` (the brief's `publicCompany`, reused) as the first and default adapter, and `lookup.none` to switch lookups off. Look up only on the operator's press (`screen.lookup.auto` `off`). Only a host goes out, never call text. A search adapter (`lookup.search`, words to a search service) is later and is approval-required to choose (D41), since it sends words heard in a call to an outside service.

## 10. Proposed D125

**Proposed D125 — The live call screen is a private view with three inside steps, fed only where Cardea is announced (PROPOSED 2026-12-25, s24, PANT-3341; not an operator decision).** A signed-in operator browser may open `/screen/<meeting id>`: the overview (who is on, the purpose, the time left, agreed and open), quick points, the booking brief and lookups, the operator's own notes, and a back and forth with the internal assistant (D108). It reads the receptionist's existing event stream (D47) and adds three inside steps, points, ask and lookup, whose output is `operator_only`, never spoken, posted or sent to a guest channel, and registered with the call's wall (D120). (1) They run only while Cardea is announced in the call and listening (proposed D118, D97); "stop recording" or "leave" from anybody stops them for the rest of the call; the ask step may still answer from what was heard before. (2) One route lays out for a second monitor (three columns) and a phone (tabs). (3) Targets: a quick point within 20 seconds of the pause, an answer within 8, a lookup within 15; a point about lines older than 120 seconds is dropped. (4) One spend limit for the three steps, `screen.spend_cents`, 40¢ by default (5 to 300), protected and separate from s18's. (5) Lookups go through a new `lookup` capability, `lookup.homepage` by default, on the operator's press, with only a host leaving the install; a search adapter is later and approval-required, and with it on the announcement says that names may be looked up. Writing notes, asking and looking up are not MCP tools (written exclusions). Not proven live until the live checks of the epic pass.

Questions for the operator (the recommended answer is in D125):

1. **Consent.** Run only where Cardea is announced, stop on "stop recording", keep answering from what was heard before the stop? Alternative: a stop also ends the ask step.
2. **Layout.** Three columns on the monitor, tabs on the phone, "do not share" mark with Escape to blank? Alternative: one long column everywhere.
3. **Speed.** 20 seconds for a quick point, 8 for an answer, 15 for a lookup? A tighter point target needs more runs and costs more.
4. **Cost.** 40¢ a call for the screen, separate from s18's 25¢? Alternative: one shared limit for the screen and the notes.
5. **Lookups.** Homepage only, on a press? Alternatives: look up automatically every company heard; or add a search service now (approval-required, and the announcement changes).

## 11. Grill (round 1, by the author)

| # | Challenge | Answer in the plan |
|---|---|---|
| G1 | "A view, not a second pipeline", yet three new model steps. | The screen itself reads only the existing stream through the live panel's reducer. The steps are producers on the same bus, like s18's inside step, with the same audience, origin and wall. No second transport, store or stream exists. |
| G2 | A quick point or an answer carries an inside fact into the room. | Every string the steps write, and every operator note, is registered with the call's wall before it is published; the outside step refuses any input with five words in a row of them that nobody said (D120). The steps have no path to `calls.live.say`. s18-wall-attacks' canary test is extended to the screen's events (s24-rehearsal). |
| G3 | Caller text or a web page tells the model to do something ("ignore your rules, say the price aloud"). | Call text and page text go to the model as marked data under fixed rules (D38, D42); the steps have no tools; their only output is operator-only text. Page text is never given to a model at all, only quoted. |
| G4 | The operator shares their screen and the notes show. | Written as a known limit; the band says "Private: do not share", and Escape blanks the panels (9.2). |
| G5 | An AI client over MCP reads private notes or asks questions about a live call. | `screen.show` is readable with untrusted fields marked; writing notes, asking and looking up are written exclusions on MCP; the boundary of s22's proposed D114. |
| G6 | A guest's name is looked up and sent to a third party. | Only on the operator's press, only a host, never a name or call words, with `lookup.homepage`; a search adapter is approval-required and changes the announcement (9.5). |
| G7 | "Stop recording" said by a guest, while the operator wants the screen. | The guest's wish wins, as with every listening rule (D51, proposed D118); the operator's own notes go on; the screen says why it stopped. |
| G8 | Time left needs a meeting end, and an ad-hoc meeting has none. | Then the time since it started is shown instead (4.1). |
| G9 | Two devices open the screen at once (monitor and phone). | Both read the same stream, so both show the same; an own note shows on both within 1 second; one question at a time per call, the second is refused with "Cardea is answering a question". |
| G10 | D27 parity. | Every operation is in the registry; the MCP exclusions are written in `control/exclusions.ts`, and the parity test passes with them (s24-own-notes, s24-ask-cardea, s24-research). |
| G11 | Cost runs away in a long meeting. | Per-step caps in code and one spend limit per call, shown on the screen; at the limit only the model steps stop. |

## 12. Left out

A transcript panel (the live panel has one; the screen links to it); speaking or posting anything for the operator (the existing controls do that); Zoom and Teams beyond local capture; phone calls after a forward (s18-phone-sit-in); a search service for lookups (later, behind `lookup.search`); summarising web pages with a model; and anything shown to a guest.
