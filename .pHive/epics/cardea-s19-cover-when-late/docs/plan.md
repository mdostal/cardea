---
epic: cardea-s19-cover-when-late
ticket: PANT-3363
status: planned (one author; grilled once, see grill-record.md; the operator has not reviewed it)
decisions: D10, D27, D38, D41, D42, D46, D49, D51, D52, D58, D77, D92, D100, D104, D108, proposed D111
generated: 2026-12-23
base: origin/dev 0d3127bc
---

# The note-taker steps in and hosts when the operator is late

## 1. What the operator asked for

An assistant that joined a meeting to take notes can take over and host it when the operator is late or does not show up: "we can go ahead and get started". Two modes, set per role and changeable per meeting:

- **Notes only**: what it does today in a meeting the operator attends. It takes notes, records only by the recording settings, answers only when spoken to, and does not host.
- **Notes, and cover for me**: the same until the operator is missing. Then it hosts the call in full, by voice, and hands back when the operator arrives.

Done when a scripted end-to-end test on the fake Meet room covers: operator on time (it never hosts), late by more than N (it hosts, then hands back), never joins (it hosts to the end), the "wait" and "start now" replies, an empty room and an unclear participant. Then one live test meeting. Every setting is an operation on the CLI, API, MCP and UI, documented in `docs/meetings.md`.

## 2. What exists on `dev` (checked 2026-12-23, base 0d3127bc)

| Needed | On `dev` today | Where |
|---|---|---|
| A hosting mode | `meetings.stance` `host` runs the conversation, under the fixed rules `+meeting-host/2`; `auto` switches with who is there | `settings/schema.ts:412`, `meetings/behaviour/stance.ts:21-74`, `docs/meetings.md` "In the meeting" |
| Notes in a meeting the operator attends | When `meetings.operator_address` is on the invitation, it answers only when addressed and puts nobody through | `meetings/people.ts:32-41`, `core/meetings-live.ts:181,498-545`, `behaviour.ts:198` |
| A per-meeting setting | Only the networking mode, `meetings.mode` (D100), in table `meeting_networking` | `meetings/networking/store.ts:7,39-48`, `operations/ops/meetings-networking.ts:23-44` |
| Who is in the meeting | Google Meet only: tile names, recorder bots flagged, `participant_joined` and `alone` events | `adapters/channel/meet-browser/meet-page.ts:845-864`, `google-meet.ts:165-200` |
| Whether the operator has joined | **Nothing.** Presence comes from the invitation; the operator signals by hand with "I am in it, leave" (`meetings.leave --handed-over`). The docs say "Nobody in the meeting is ever taken for you, whatever they say or call themselves." | `docs/meetings.md:300`, `apps/operator-ui/src/meetings/MeetingCard.tsx:44` |
| Asking the operator and acting on the answer | **Nothing general.** Push carries only `{kind, id}` (D77, D92). Notices to Slack, Telegram and Discord are one-way: "Text written back to a notice is never a command." The nearest thing is the networking intro approve/decline. | `push/notify.ts`, `channels/notices.ts:1-10`, `meetings-networking.ts:69-82` |
| An operator wait timer | `meetings.operator_wait_seconds` (120) when it fetches the operator into a call it screens | `docs/meetings.md` "Bringing you in" |
| Leaving an empty or quiet meeting | Alone 30 s after company; quiet or alone 5 min; end + 5 min; `max_minutes` | `meetings/behaviour/leave-rules.ts:7-38` |
| A meeting summary | **None** for meetings. A call has a one-line summary (`calls/summary.ts`, D35). | |
| The research brief and the agenda | PANT-3324 (brief, D109 on its branch) in progress; PANT-3342 (the brief in hosted calls) todo | |
| A real Meet where it speaks | `meeting-live-check` (L1) is `not_run` | `docs/live-checks.yaml:87-108` |

So the epic adds three new pieces (seeing the operator arrive, asking the operator and acting on the answer, a meeting summary with parts) and puts them together with the hosting that exists.

## 3. How it behaves

```mermaid
stateDiagram-v2
  accTitle: Cover for me, one meeting
  accDescr: From joining as note-taker to hosting and handing back
  [*] --> Notes: joins as note-taker
  Notes --> Waiting: start passes, operator not seen
  Waiting --> Notes: operator joins, or replies "notes only"
  Waiting --> Asked: N minus 2 minutes, somebody else is there
  Asked --> Hosting: "start now", or no answer by N
  Asked --> Waiting: "wait 5 more minutes"
  Asked --> Notes: "notes only"
  Asked --> Leaving: "cancel"
  Waiting --> Waiting: only the assistant in the room (never starts alone)
  Hosting --> Notes: operator joins (hand back), or a person says stop hosting
  Hosting --> Hosting: operator says "carry on"
  Hosting --> Leaving: asked to leave, or a leave rule
  Notes --> Leaving: leave rules as today
  Leaving --> [*]
```

1. **Missing means not seen by N.** The operator is missing when they have not been seen in the meeting by N whole minutes after the scheduled start. N is `meetings.cover.after_minutes` (default 5; any whole minute from 1 to 30), per role, with a per-meeting override. A meeting joined by hand has no start, so the start is when the assistant got in.
2. **Seen from who is in the meeting.** A new setting, `meetings.cover.operator_names`, lists the names the operator shows up under (their Google account name, a phone label). Code matches a participant tile against it, ignoring case and spacing. Seeing a match only ever moves the assistant towards notes: it never makes anybody the operator for anything else (section 4).
3. **Unclear: it asks the room once.** When a tile is a near match (one name of two, or initials) or the way in reports only a count, it asks once: "Has *Sam* joined yet?" A yes, or no answer at all, counts as present: it stays in notes and tells the operator. Only a clear no lets the countdown go on. Either way it never asks again in that meeting.
4. **It asks the operator first.** Two minutes before N (at once if N is 2 or less) and only when somebody besides the assistant and recorder bots is there, it sends the operator: "3 people are waiting in *Example planning*. I start at 10:05." The answers are **start now**, **wait 5 more minutes**, **notes only** and **cancel**. No answer means it starts at N. "Wait" moves the start by 5 minutes and can be used three times; after that the buttons offer start, notes only or cancel.
5. **Said ahead of time.** Before or during the meeting the operator can say "I am late, start without me" (it starts once somebody is there, without asking) or "wait for me" (notes only for this meeting until they arrive), from the UI, CLI, API, MCP or a push. A later answer replaces an earlier one.
6. **Never alone.** If only the assistant (and recorder bots) are in the room, it waits; the countdown is held, and an empty meeting ends by the existing leave rules. While the countdown runs with people present, the quiet rule does not send it away (G7).
7. **One opening line.** "Hi, I'm *Robin*, *Sam*'s AI assistant. *Sam* is running late, so we can go ahead and get started." The recording notice follows unchanged. It gives no reason and does not promise that the operator will come. The words are in code; the operator's spoken name is `meetings.cover.operator_spoken_name`.
8. **It hosts as the role.** Stance `host`, listening to everybody, with the role's own knowledge levels, fixed rules, call tools (D104) and, once PANT-3342 lands, that meeting's research brief and agenda by the role's brief setting. It answers, asks, moves through the agenda, and notes anything it cannot decide as "waits for *Sam*". It agrees to nothing the role may not agree to: a time is a booking hold for approval, as today; a price, a contract or a promise for the operator is noted, never accepted.
9. **Handing back.** When the operator is seen, or the operator presses "I am here" or "hand back", it finishes the sentence it is saying, says one line ("*Sam* is here. We have talked about the timeline and the budget; next on the agenda is staffing."), and goes back to notes. The status line is built from what was said in the room and the agenda only. The fuller catch-up goes to the operator privately. The operator can tell it to carry on hosting, from their own surfaces.
10. **Stopped by a person.** Anybody in the room who says "stop hosting", "we will wait" or the like sends it back to notes for the rest of the meeting; a request to leave works as today. This only narrows, so it needs no identity.
11. **Afterwards.** The meeting record has a summary in parts: who hosted which part (the assistant from 10:05 to 10:19, then *Sam*), what was agreed between the people there, and what waits for the operator.

## 4. Trust and walls

- **A name on a tile is not a person.** Anybody can join as "Sam". So a match only stands the assistant down (back to notes, or not starting), which is the safe direction: a guest who joins as "Sam" gets a note-taker, not a host. Nothing that widens what the assistant does (start hosting, carry on hosting, skip asking) comes from the room. The rule in `docs/meetings.md:300` stays true for everything else.
- **The operator's answers come only from the operator's own surfaces**: the signed-in operator UI and push (which opens it), and the CLI, API and MCP with write scope. A notice text on Slack, Telegram or Discord carries the question and a link, and text written back to it is still never a command. Replies on a chat channel come only after the verified direct message of s18 (S18.20, PANT-3349) exists, and use it (decision 2).
- **The role stays the role (D58, D108).** Covering never changes which role is in the call. An external meeting's role hosts with outside knowledge only, and the internal assistant is not brought in by covering. The brief and agenda reach the host only through PANT-3342's rules for that role.
- **Fixed rules and truthful answers (D38, D52).** Hosting does not touch the fixed rules; asked sincerely, it says it is an AI. Text from the room, the chat and the invitation is data.
- **Off until switched on (D41).** On a new install and for every existing role, the mode is notes only. Turning "cover for me" on for a role needs a person at the terminal; over the API or MCP it only creates a pending approval. A per-meeting override may switch a meeting to notes only freely; switching a meeting to cover is allowed only when its role has cover allowed (decision 1).

## 5. Settings and operations

| Setting / operation | What | Surfaces |
|---|---|---|
| `meetings.cover.mode` (per role) | `notes` (default) or `cover`; `cover` is protected (D41) | `settings.set`, UI role settings |
| `meetings.cover.after_minutes` (per role) | N, whole minutes 1 to 30, default 5 | `settings.set`, UI |
| `meetings.cover.operator_names` (per role) | Up to 5 names, 60 characters each | `settings.set`, UI |
| `meetings.cover.operator_spoken_name` (per role) | The name it says, 40 characters; defaults to the first operator name | `settings.set`, UI |
| `meetings.cover` (per meeting) | `mode` (`notes`, `cover`, or unset to follow the role) and `after_minutes`, stored with the meeting like `meetings.mode` (D100) | CLI, API, MCP, Meetings screen |
| `meetings.cover.say` (per meeting) | `late` ("start without me") or `wait` ("wait for me"), before or during | CLI, API, MCP, Meetings screen, live view |
| `meetings.cover.reply` (per meeting) | `start_now`, `wait_5`, `notes_only`, `cancel`, `hand_back`, `carry_on` | CLI, API, MCP, live view, push |
| `meetings.cover.status` (per meeting) | Where it stands: waiting, asked, hosting since, handed back, and why | CLI, API, MCP (read), live view |

Each is one operation in the operations layer and passes the parity test (D27). The live state is on the event stream (D46): `cover.waiting`, `cover.asked`, `cover.reply`, `cover.started`, `cover.handed_back`, `cover.stopped`.

## 6. Open decisions

All are proposed; D111 records the plan's answer to each once the operator agrees. A story starts with the default when nobody has said otherwise.

1. **Who may switch a meeting to cover?** (a) Only on a role with cover allowed; (b) any meeting, protected per meeting. *Default: (a).*
2. **Where can the operator answer?** (a) The operator UI, push, CLI, API and MCP now; replies on Slack only once the verified direct message of s18 exists; (b) also free text on any notice channel now. *Default: (a).* Notice channels prove nothing about who wrote back.
3. **Unclear, and the room does not answer.** (a) Treat the operator as present: notes only, and tell the operator; (b) treat as missing and start at N. *Default: (a).*
4. **"Carry on hosting" said in the room.** (a) Only from the operator's surfaces; (b) also spoken in the room by somebody whose tile matched an operator name. *Default: (a).* A tile name is not a person.
5. **What does "cancel" do?** (a) It says "*Sam* can't make it to this meeting. I will let *Sam* know you were here." and leaves; the calendar entry is not touched; (b) it leaves without a word. *Default: (a).*
6. **The private catch-up on a notice channel.** (a) The live view gets it in full, a notice gets "catch-up ready" and a link; (b) the full text on the notice channel. *Default: (a).* The catch-up is what guests said and it would leave the machine.

## 7. Stories

```mermaid
flowchart LR
  accTitle: Story order
  accDescr: Which stories wait for which
  A[1 setting] --> B[2 operator presence]
  A --> C[3 ask before starting]
  B --> D[4 steps in and hosts]
  C --> D
  D --> E[5 hands back]
  D --> F[6 brief and agenda]
  E --> G[7 summary in parts]
  E --> H[8 rehearsal]
  G --> H
```

1. **s19-cover-setting**: the mode, N, names and per-meeting override as operations on every surface; off by default; turning it on is protected.
2. **s19-operator-presence**: present, missing or unclear from who is in the meeting; asks the room once; a match only stands it down.
3. **s19-ask-first**: the message before it starts, the four answers, "late" and "wait" ahead of time, answers only from the operator's surfaces.
4. **s19-step-in**: never alone, one opening line, hosts as the role, agrees to nothing beyond it, stopped by a person.
5. **s19-hand-back**: finishes the sentence, one line of where things stand, back to notes, private catch-up, "carry on".
6. **s19-brief-and-agenda**: uses that meeting's brief and agenda under PANT-3342's per-role setting. Waits for PANT-3342.
7. **s19-summary**: the meeting summary with who hosted which part, what was agreed, what waits for the operator.
8. **s19-rehearsal**: the scripted end-to-end test of the done-when line, then one live meeting recorded in `docs/live-checks.yaml`.

Story 6 is not on the path to the rehearsal: without it, the assistant hosts with the role's knowledge and the invitation's title, and the rehearsal says which.

## 8. How it is tested without real people

- **The fake Meet room.** The scripted joiner (`test/support/scripted-joiner.ts`) and the behaviour rig (`test/meetings/behaviour-rig.ts`) play people joining, leaving and speaking on a fake clock, with a fake push and a fake operator reply. The Meet page fixtures gain a roster with an operator tile, a near-match tile and a guest who renamed themselves to the operator's name.
- **Seven scripts**, one per case of the done-when line: on time; late by more than N then joins; never joins; "wait" then "start now"; an empty room; an unclear participant; plus a guest who joins as the operator.
- **Leak checks.** A canary planted in an inside knowledge level must never appear in a room line, a chat post or a model prompt of an external meeting it covers.
- **One live meeting** in the operator's own Google Meet, recorded in `docs/live-checks.yaml` as `meeting-cover-live`. Nothing may claim the feature works before that entry has passed, and it needs `meeting-live-check` (L1) to have passed first.

## 9. Before it starts

- The operator agrees proposed D111, or leaves the defaults.
- Stories 1 to 5 and 7 need nothing else. Story 6 waits for PANT-3342. The live half of story 8 waits for `meeting-live-check` (L1).

## 10. Left out

Zoom and Teams (no roster there yet); phone dial-ins as a way to see the operator (a phone line reports nobody, so it asks the room); covering a phone call; the internal assistant alongside (PANT-3345); deciding who takes the call (PANT-3344); changing the calendar entry on "cancel"; and any second install.
