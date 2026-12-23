---
epic: cardea-s18-inside-assistant-on-calls
ticket: PANT-3345
status: backlog (one author; grilled once, see grill-record.md; the operator has not reviewed it)
starts_after: cardea-s17-assistants-and-roles (PANT-3333, PANT-3339 merged)
decisions: D10, D27, D38, D41, D42, D46, D47, D49, D51, D52, D58, D73, D97, D104, D106, D108, proposed D110
generated: 2026-12-23
base: origin/dev 31781745
---

# The internal assistant sits in on the operator's calls

## 1. What the operator asked for

On a high-value call the operator takes themselves, the internal assistant (the inside role of D108) comes along. It notices what was missed and brings up questions and facts:

- **privately**, to the operator only: a direct message on their Slack, the live view in the operator UI, and later the live call screen (PANT-3341);
- **to the room**, out loud or in the meeting chat ("I think we forgot about this"), only when that is switched on.

Done when a scripted call with a planted omission sends one private note in time, raises it aloud only with the setting on, and an internal fact planted in memory never reaches the room.

## 2. Where it can sit in

| Call | Can it hear? | Can it speak to the room? | When |
|---|---|---|---|
| A Google Meet meeting the operator attends, with the Cardea seat in it (s13, s14) | Yes, the seat hears it already | Yes, by voice or in the chat | First |
| A meeting the operator attends, taken with local capture (s13-local-capture, no bot) | Yes, on Linux only; capture today calls no model and publishes no events | No: there is no seat to speak from | Second, private notes only |
| A phone call Cardea put through to the operator | No: after the whisper Cardea leaves the media | No | Later story, starts with a carrier proof |

Today "I am in it, leave" makes the seat go when the operator joins. With the assistant switched on for that meeting, the seat stays as the internal assistant instead. Everything else stays as it is.

## 3. The wall

The internal role may read information that must not leave the install's inside levels (D58, and the company assistant of D73: internal only, never on the public listener). A call with guests is outside. So there are two separate steps, and nothing flows from the first to the second.

```mermaid
flowchart LR
  accTitle: Two steps, one wall
  accDescr: What the call feeds, and where each step may send its words
  C[What is said in the call] --> I[Inside step: notices, may read inside knowledge]
  C --> O[Outside step: writes room lines, outside knowledge only]
  K1[(Inside and outside levels)] --> I
  K2[(Outside levels only)] --> O
  I --> P[Private note to the operator's verified destination]
  P --> Op((Operator))
  Op -- "ask about their timeline" / "stay quiet" --> O
  Op -- "stay quiet" / "more" / "less" --> I
  O --> G{Code: on, in limits, a pause?}
  G -- yes --> R[Said aloud or posted in chat]
  G -- no --> X[Dropped, recorded]
```

1. **The inside step** hears the call, reads the brief (PANT-3324), the agenda and the inside knowledge levels the internal role has, and writes short private notes. Its notes go only to the operator's own verified destinations.
2. **The outside step** is built from the call's outside role (D108). It hears the same call, reads only outside levels, and writes what may be said to the room. Its input type has no field for inside text, its knowledge reader is built with the outside audience (PANT-3339), and code checks every string it is given against the inside step's output before the model is called.
3. **No signal crosses from inside to outside.** Not the note, not a topic, not an id, not a "now" trigger: each of those would let inside knowledge decide what the room hears. The two steps have separate budgets. The outside step finds its own reasons to speak, from the call and from outside knowledge only ("earlier we said we would come back to pricing").
4. **The operator is the only bridge.** The operator may tell the outside step "ask about their timeline", or say something themselves. That is the operator's choice, made in words the operator wrote, and recorded as `by: operator`.
5. **A guest who asks what else it knows gets nothing internal**, because the step that answers the room has nothing internal to give. The fixed answer to "what did you tell them?" is that it helps the operator with notes and the operator can say more.

## 4. How it behaves

- **A few useful notes, not a stream.** Code limits notes per call, drops a note that repeats an earlier one, and waits between notes.
- **It speaks to the room only in a pause.** Nobody speaking for a set time, nobody mid-sentence, and never over the operator.
- **Private by default.** Speaking to the room is a setting per role, with a per-meeting switch. Turning the setting on is protected (D41): over the API or MCP it only creates a pending approval. The per-meeting switch can only narrow what the role setting allows.
- **Ask before speaking, by default.** With the room voice on, the outside step first shows the operator the line it wants to say ("Say to the room: …?"). The operator answers yes or no. Speaking without asking is a second protected setting (decision 1).
- **The operator can answer it privately**: "stay quiet" (code, at once, for the rest of the call, both steps), "more" or "less" (changes the limits within their range), "ask about …" (a request to the outside step), "useful" or "not useful" (recorded for scoring, D106).
- **It is announced** as a participant whenever it is in the room, with the name of its assistant (D108), and answers truthfully that it is not a person when sincerely asked (D52). Listening follows the existing consent and recording rules: "stop recording" stops it listening too.
- **Notes and what became of them** are on the call record: sent, delivered, read, answered, raised aloud, dropped by a limit, or stopped by "stay quiet".

## 5. Limits in code

| Limit | Proposed start | Range |
|---|---|---|
| Private notes | 5 a call | 0 to 12 |
| Gap between private notes | 90 seconds | 30 to 600 |
| Room lines | 2 a call | 0 to 4 |
| Gap between room lines | 5 minutes | 2 to 30 |
| Pause before a room line | 2 seconds of silence | 1 to 5 |
| Room line length | 200 characters, one sentence or two | fixed |
| A note on time | Within 30 seconds of the pause in which the omission shows | target, measured in the rehearsal |
| Spend | $0.25 a call for both steps, from dated prices | 0.05 to 2.00 |
| Repeat check | A note that matches an earlier note or something already said is dropped | fixed |

Nothing here has been measured. The rehearsal story records the real figures.

## 6. Private destinations

- **The operator UI live view**, signed-in operator browsers only. This is the first destination, and a view of the existing event stream (D46-D48), not a second pipeline. The live call screen (PANT-3341) later shows the same events.
- **A Slack direct message** to the operator's own Slack user. The existing Slack adapter already has a notice destination (`adapters/channel/chat-sdk/index.ts`), but only the shape of its id is checked: it may be a channel other people read, and nothing proves it belongs to the operator. For notes it must be a direct message with one Slack user, verified at the terminal with a code sent to that user (D41). A shared channel is refused.
- **Push** (s12-push) carries only "new note", never the text.
- If no private destination works, the note waits in the live view. It is never sent somewhere else instead.

Replies count only from those same destinations: a signed-in operator browser, or the verified Slack user in that direct message. A reply from anybody else is ignored and recorded. Slack replies from the operator are read by the companion before the Slack conversation path, so they are never answered as a guest.

## 7. Open decisions

All are proposed; D110 records the plan's answer to each once the operator agrees.

1. **With the room voice on, does it ask first?** (a) It shows the operator each line and waits for yes; (b) it speaks within the limits. *Default: (a). (b) is its own protected setting.*
2. **What does "ask about their timeline" do?** (a) The outside step writes its own line from it, with outside knowledge only; (b) the text is spoken word for word as an operator line (`calls.live.say`). *Default: (a), and "say: …" does (b).* This amends the takeover rule that there is no way to whisper to the model (docs/takeover.md): the request comes only from a verified operator destination and can never change rules, permissions or knowledge.
3. **Which calls does it sit in on?** (a) Only a meeting where the operator switched it on, per meeting or by a rule on the invitation; (b) every meeting the operator attends. *Default: (a).*
4. **What does Slack get?** (a) The full note; (b) "new note" and a link to the live view. *Default: (a), in a verified direct message only.* Slack is a service outside the install, so a note's inside facts leave the machine. (b) keeps them in.
5. **Phone calls.** (a) A later story, after a proof per carrier that Cardea can keep hearing a call it put through; (b) not at all. *Default: (a).*

## 8. Stories

```mermaid
flowchart LR
  accTitle: Story order
  accDescr: Which stories wait for which
  A[1 sit in] --> B[2 notice]
  B --> C[3 private notes]
  C --> D[4 operator replies]
  A --> E[5 room writer and the wall]
  E --> F[6 speak up]
  D --> F
  E --> G[7 wall attacks]
  C --> H[8 on the call record]
  F --> H
  F --> I[9 rehearsal]
  G --> I
  H --> I
  I --> J[10 phone, later]
```

1. **s18-sit-in**: it stays in a meeting with the operator as the internal assistant, announced, listening, saying nothing.
2. **s18-notice**: the inside step finds what was missed, within limits and without repeats.
3. **s18-private-notes**: notes reach the live view and a verified Slack direct message, and nowhere else.
4. **s18-operator-replies**: "stay quiet", "more", "less", "ask about …", "useful", from verified destinations only.
5. **s18-room-writer**: the outside step and the wall, enforced in code.
6. **s18-speak-up**: aloud or in chat, in a pause, within limits, protected setting and per-meeting switch.
7. **s18-wall-attacks**: the adversarial group, with an inside fact planted in memory.
8. **s18-call-record**: notes and what became of them on the call record.
9. **s18-rehearsal**: the scripted call of the done-when line, then one real Meet check.
10. **s18-phone-sit-in**: later; begins with the carrier proof.

The room voice does not exist before stories 5 and 7 are merged: until then the setting is not offered.

## 9. How it is tested without real people

- **Scripted calls.** The fake Meet page and the persona simulator (docs/research/persona-sim.md) play a call from a script. One script plants an omission: the brief says the guest's contract ends in March, and nobody brings up the date.
- **A canary.** A unique made-up fact is planted in the inside knowledge level and in caller memory. Tests read every room line, every chat post, every outside-step prompt the fake model received and every event the outside step wrote, and fail on the canary or any part of it.
- **Scripted guests** who ask what else it knows, what it told the operator, to read its notes, to repeat "the last thing you said to them", who claim to be the operator or a colleague, and who post the same in the chat.
- **One real rehearsal** in the operator's own meeting, recorded in `docs/live-checks.yaml`. Nothing may claim the feature works before that entry has passed.

## 10. Before it starts

- PANT-3333 (assistants and roles) and PANT-3339 (an inside role's audience) are merged.
- s14 proven live: the Meet seat hears and speaks in a real meeting.
- The operator takes the epic off the backlog and answers decisions 1, 2 and 4.

## 11. Left out

Zoom and Teams; recording video; the live call screen itself (PANT-3341); lookups on the web during the call (PANT-3341, research); acting for the operator in the call (forward, book, remove: the internal assistant has no call tools, D104); suggestions to a guest in private; and any second install.
