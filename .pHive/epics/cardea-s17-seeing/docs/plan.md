---
epic: cardea-s17-seeing
status: backlog (single author; grilled once, see grill-record.md; the operator has not reviewed it)
starts_after: cardea-s10-live-meetings and cardea-s16-conversation-and-intake
decisions: D16, D17, D22, D27, D29, D38, D41, D42, D45, D47, D51, D58
generated: 2026-12-22
base: origin/dev b3e91cd4
---

# The receptionist sees

## 1. What the operator asked for

A backlog plan, for after the rest works, in which the receptionist can use the live video of people in a meeting. Today it hears and speaks, and shows its own character, but takes in no picture.

## 2. What it is for

| # | Use | Example | When |
|---|---|---|---|
| 1 | **Read the shared screen when asked** | "Can you see the quote I'm sharing? Is the total right?" | First |
| 2 | **Look at something held up to the camera** | A letter, a serial plate, a broken part | Second |
| 3 | **Notice that the shared page changed** | Notes say which slide was up when something was said | Third |
| 4 | **Know that nobody's camera is on** | It stops offering to look. No picture is needed for this | Third |
| 5 | Notice somebody waving or walking off | The receptionist pauses | Not planned: it means watching people all the time, for little gain |

The shared screen comes first because it is the most useful to a front desk, holds text rather than people, and is shared on purpose.

## 3. How it works

```mermaid
flowchart LR
  accTitle: One look
  accDescr: From a guest's question to a spoken answer about the shared screen
  Q[Guest asks] --> F[Speaking model asks for a look]
  F --> C{Code: allowed, announced, within limits?}
  C -- no --> N[Says it cannot look]
  C -- yes --> S[One still from the Meet page]
  S --> B[Faces covered on this machine]
  B --> R[Reading model: picture and question only]
  R --> T[Short text, marked as seen]
  T --> G[Speaking model answers, output guard checks]
```

1. **A look is a decision, not a tool.** The speaking model may ask for one and names only the source, `shared_screen` or `camera`. Code decides whether it happens. The receptionist says a holding line and the talk goes on.
2. **Code pulls one still.** Cardea asks the page for one picture at that moment; the page never pushes pictures. Limits therefore sit outside the page and the model.
3. **A separate model reads it.** It gets the picture and the guest's question. It has no tools, memory, rules text, history or names. It answers in a fixed form: was the answer visible, and at most 600 characters.
4. **The text enters the conversation as `seen`**, a new origin beside `party` and `brain`: data, never an instruction. On the turn it is offered, code withholds every action (forward, book, select, end), so words on a page cannot cause one directly.
5. **The answer is spoken without waiting for another question.** A background thought waits for the guest to speak again. A look cannot: when it is ready and nobody is speaking, one turn runs by itself.

This is the two-speed idea (PANT-2904) with a reading model in the back seat. It works without a brain model set.

**A new capability, `vision`.** Its adapters sit behind one contract in the application, like `translation`. The engine gets only a hook and the `seen` origin. The model providers Cardea already has (Anthropic, Google, OpenAI and any OpenAI-compatible server, including one on the operator's own machine) are the first adapters, through the same SDK (D29).

**Taking the picture.** Three ways, tried in this order in the first story and settled by one real check: draw the shown video element to a canvas; read the incoming video track; have the browser driver take a picture of that one tile. Our own tile is never taken.

### Stills or live video

| | One still when asked (chosen) | Live video into the speaking model |
|---|---|---|
| Cost of a 30-minute call | $0.001 to $0.02 for 6 looks | $0.06 to $0.60 |
| What leaves the machine | One picture somebody asked for | A picture of the room every second |
| Pictures that give orders | Read by a model with no powers | Read by the model that speaks and acts |
| Works with | Every runtime and provider | Speech-to-speech models with video only |
| Other limits | An answer takes some seconds | Google: 2 minutes a session without compression |

Money does not decide this; the second and third rows do. Live video stays out until a use from section 2 cannot be met by stills.

**Reply time.** Ordinary turns must not change. Targets, to be measured in the first story: a look answered within 4 seconds in the middle case and given up at 8. Nothing has been measured yet.

## 4. Privacy

- **Off by default.** Turning it on, for one call or for a receptionist, needs a person at the terminal (D41).
- **Announced.** The opening adds: "I can look at the shared screen when somebody asks me to. I do not keep the picture. Say 'stop looking' at any time and I stop." People who arrive later are told.
- **"Stop looking" is handled by code**, from anybody, for the rest of that meeting. Nobody can turn it back on there. "Stop recording" also stops looking.
- **Never built:** face recognition, naming somebody by how they look, and guessing emotion, health, age, ethnicity or anything like them. The reader is told not to, its fixed form has no field for it, and a code check drops the answers it recognises. That check is a net, not a proof: covering faces is the real protection.
- **Faces are covered on the operator's machine** before a picture leaves it. If that step fails, no picture is sent.
- **The camera is stricter than the screen.** Only the tile of the person who asked, only when that is certain, never somebody else's.
- **Pictures are not stored.** They live in memory and are gone within 60 seconds. The short text about a picture is kept with the transcript, under the same retention and erasure. It is not written to memory cards or contacts.
- **Paid keys only.** Google's unpaid service may have people read what is sent. The wizard says so and asks.

## 5. Limits in code

| Limit | Proposed start |
|---|---|
| Looks at once | 1; another request is refused, never queued |
| Looks when asked | 4 a minute, 20 a meeting |
| Looks on a change (last story) | 2 a minute, 30 a meeting |
| Picture | 1,600 pixels on the long side, 500 KB, JPEG |
| Time for one look | 8 seconds |
| Spend | $0.10 a call, from dated prices; for a model with no known price the count alone applies |
| Automatic stop | "Stop looking", any limit for the meeting, three failures in a row, leaving, a move to a breakout room until announced there |

## 6. What the operator sees

The live view shows whether looking is off, on or stopped, how many looks were used, and for each look its source, question, answer and time. The picture itself is shown for up to 60 seconds, to signed-in operator browsers only. AI clients on the API or MCP never get the picture. A "Stop looking" button works at once. The character's badge says "Looking" while a look runs, so the people in the meeting see it too.

## 7. Open decisions

All are proposed; none has a D-number.

1. **What may it look at first?** (a) The shared screen only; (b) screen and cameras together. *Default: (a).* The camera follows once the screen has passed a real rehearsal.
2. **May it look at people's cameras at all?** (a) Yes, only the camera of the person who asked, with faces covered, after a lawyer has answered the questions in the research brief; (b) never. *Default: (a), and the camera story does not start before that answer.*
3. **What about a shared page that shows faces**, such as a team slide? (a) Cover them on this machine; (b) send the page as it is. *Default: (a).* Covering costs some machine time and may hide something useful.
4. **Is the spoken notice enough?** (a) Notice, and anybody can stop it; (b) wait for a spoken yes from everybody. *Default: (a) for the screen, (b) from the person asking for the camera: their request is that yes.* A lawyer should confirm this for each place it is used.
5. **May it look by itself when the shared page changes?** (a) Off, as its own setting; (b) on with looking. *Default: (a).*

## 8. Stories

```mermaid
flowchart LR
  accTitle: Story order
  accDescr: Which stories wait for which
  A[1 look at the shared screen] --> B[2 orders in pictures]
  A --> C[3 cover faces]
  A --> D[4 live view]
  B --> E[5 speech-to-speech]
  B --> G[6 standing switch and rehearsal]
  C --> G
  D --> G
  E --> G
  G --> H[7 held up to the camera]
  G --> I[8 page changed]
```

After story 1 it works, but only for one meeting at a time that the operator approves at the terminal, for trying it out. **No receptionist can have it switched on as a standing setting before stories 2 to 5 are done.** Story 6 adds that switch and ends with a real rehearsal.

## 9. How it is tested without real people

- **Drawn scenes.** Pages drawn by code (a quote, a slide, a form, a parts label) shown as a video track in the fake Meet page. The expected answer is known.
- **Faces** are simple drawings, or a head rendered from the test model already used for the live face. No photograph or recording of a real person is ever a fixture.
- **Pictures that give orders** join the standing safety catalogue and run against every reading model offered.
- **One real rehearsal** in the operator's own meeting, with the drawn pages shared from a second window. It is recorded in `docs/live-checks.yaml`; nothing may claim the feature works before that entry has passed.

## 10. Before it starts

- s10: joining by real browser and separate voices per speaker are merged and proven in a real meeting.
- s16: the call tools list is merged, and one real call has scored 70 or more.
- The operator picks this epic up from the backlog and answers decisions 1 and 3.

s9 (the character) is not needed. Without a character there is simply no "Looking" badge.

## 11. Left out

Phone calls (they have no video, and nothing here may be needed by them), Zoom and Teams, live video into the speaking model, waving and walking off, recording video, looking at pictures sent in chat or mail, and opening links or QR codes seen in a picture.
