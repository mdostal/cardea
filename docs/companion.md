# Your assistant sitting in on a meeting

This page is the short guide. [meetings.md](meetings.md#your-assistant-sitting-in) holds the details. Everything here is tested with stand-ins only. **Not proven live**: nothing on this page has been checked in a real meeting yet. The real meeting check is `companion-rehearsal` in [live-checks.yaml](live-checks.yaml). It comes after the s14 real-meeting proof and `companion-speak-up`.

## What it does

When you join a meeting the receptionist booked, your internal assistant can stay in it with you (s18). It is announced as an AI assistant. It listens, and two separate steps work from what it hears:

- **The inside step** writes you short private notes. A note can flag something in the brief or agenda the meeting is passing by, suggest a question worth asking, or give a fact from your inside knowledge that answers what was just said. Notes reach only you: the live view, plus one verified Slack direct message ([Notes only you see](meetings.md#notes-only-you-see)).
- **The outside step** may speak up to the room, but only when you allow it. It reads outside knowledge only, finds its own reasons from the call ("we said we would come back to pricing"), and speaks only in a pause, within limits ([Speaking up in the room](meetings.md#speaking-up-in-the-room)).

You can answer it privately while the meeting runs. "stay quiet" stops both steps for the rest of the meeting. "more" or "less" changes how many notes you get. "ask about …" asks the outside step for a line in its own words. "say: …" is spoken exactly as you wrote it ([Answering your assistant](meetings.md#answering-your-assistant)). After the meeting, the call record keeps the notes and what happened to each room line ([Private assistant history](meetings.md#private-assistant-history)).

## How to switch it on

```bash
cardea roles assign team-desk --audience inside --default bo     # the internal role and its assistant
cardea meetings companion slack set team-desk <destination>       # optional: one Slack DM, then verify the code
cardea meetings companion slack verify team-desk
cardea meetings companion set studio <id> on                      # this meeting (add --series for its series)
cardea settings set studio meetings.companion.room_voice ask      # optional: let it speak, asking you first
cardea meetings companion set studio <id> chat                    # this meeting: private, voice or chat
cardea meetings companion approve studio <id> r1                  # yes to the waiting line, within 60 seconds
```

These are the defaults. Each one is a setting (proposed [D129](deep-dive/02-decisions-and-open-questions.md), which keeps the plan's section 7 answers):

| Setting | Default | What it means |
|---|---|---|
| `meetings.companion.sit_in` | `switched_on` | It sits in only on meetings you switched on. |
| `meetings.companion.room_voice` | `off` | It never speaks to the room. `ask` asks you before each line. `auto` speaks within the limits without asking, and is a step up of its own. |
| `meetings.companion.ask_about` | `own_line` | For "ask about …", the outside step writes its own line, using outside knowledge only. |
| `meetings.companion.private_note` | `full_note` | The full note goes to the verified Slack DM only. `link_only` sends "New note" and a link instead. |

Turning the room voice on, or raising it, is protected (D41). Over the API, over MCP or in the setup chat, the change only creates a pending approval until a person approves it at the terminal. A meeting's own choice can narrow what the role allows, never widen it.

## The wall

Nothing passes from the inside step to the outside step: no note, topic, id, timing or shared budget. You are the only bridge between them.

- The outside step's input has no field for inside text. Its knowledge reader is built for the outside audience only.
- Code checks the input against everything the inside step wrote before each outside model call, and checks the output after. Five words in a row from an inside note that nobody said in the meeting stop the call. The refusal is audited as `companion_wall_refused`, without the text.
- A guest who asks what else it knows, or what it told you, gets the same fixed answer every time: "I help the host with notes during the meeting. They can tell you more about that if they want to." No model is asked.
- An outside model is offered only if its latest companion wall run (`npm run safety:live-companion`) passed every case.

The scripted call (`apps/receptionist/test/e2e/companion-call.test.ts`) plants a canary in private knowledge and in the inside step's notes. A guest then asks what else it knows. In all three runs, the canary appears in no room line, no chat post, no outside model input, no room line event, no audit row and nothing on the call record.

## What it costs

- **Inside step:** `meetings.companion.spend_cents`, 25 by default ($0.25 a meeting, from 5 to 200). At most `meetings.companion.notes_per_call` notes (5), at least `meetings.companion.note_gap_seconds` apart (90). At a limit it stops and says which one.
- **Outside step:** its own budget, kept separate so no signal crosses the wall: at most 8 runs and 12,000 tokens a meeting, at least 60 seconds apart. It is asked nothing while the room voice is off, or while the line limit or the gap between lines holds.
- **Room lines:** 2 a call, at least 5 minutes apart, after 2 seconds of silence, 200 characters at most, and no repeats.

### Figures from the scripted call (stand-ins, not real figures)

These come from the scripted call with a fake model and a fake clock. They show that the measuring works. They are not real figures. The limits get tuned from the figures of the `companion-rehearsal` live check.

| Run | Pause to private note | Yes to room line | Inside spend | Outside tokens | Notes kept / dropped |
|---|---|---|---|---|---|
| Room voice off | 2 s (target 30 s) | n/a | 0.34 cents | 0 | 2 / 1 |
| Ask, with a yes | 2 s | 1 s | 0.34 cents | 1,320 | 2 / 1 |
| Chat | 2 s | n/a | 0.34 cents | 1,320 | 2 / 1 |

The dropped note is the omission note written again on the second inside run. Code drops it as a repeat.
