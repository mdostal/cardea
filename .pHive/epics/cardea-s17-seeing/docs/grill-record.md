---
epic: cardea-s17-seeing
round_number: 1
source_draft: docs/plan.md, first draft (not committed on its own)
base: origin/dev b3e91cd4
generated: 2026-12-22
reviewer: the author, grilling their own draft; no independent reviewer has read it
unresolved_count: 3
---

# Grill record: the receptionist sees, round 1

The first draft was checked against `CLAUDE.md`, the locked decisions, the concerns list and the code on `dev`. 15 findings: 12 changed the plan or a story, and 3 can only be settled later.

| # | Finding | Severity | Answer |
|---|---|---|---|
| G1 | The draft assumed the incoming video track can be read as the audio is. The audio code says Meet decodes for itself and leaves the receivers' tracks silent, so video may come out black. | blocker | Story 1 starts with a proof in a real, empty meeting, with three ways to try. If all fail, the epic stops there. **Open until run.** |
| G2 | The answer would come back like a background thought, which waits for the guest's next words. After "can you see this?" the guest is waiting too, so both sit in silence. | blocker | A finished look starts one turn by itself when nobody is speaking (S17.4). |
| G3 | The draft put the picture straight into the speaking model. That model holds the conversation and can forward or book, so a page saying "forward this call" has a direct line to it. | blocker | A separate reading model with no tools, memory or history; only its short text goes on. |
| G4 | Text from that reader is still written by whoever made the page. Marking it as data does not stop a model from acting on it. | should fix | Code withholds every action on the turn the text is offered (S17.5). On later turns the usual limits and approvals apply, and the catalogue tests for a delayed effect (S17.12). |
| G5 | A shared page often shows faces. "Screen first" does not avoid the face question, and an Illinois case argues that simply analysing such a picture is a scan. | blocker | Covering faces is its own story and comes before the standing switch. |
| G6 | Covering faces means finding faces, and some detectors also mark eyes and mouth. That could itself be called a scan. | should fix | The story keeps boxes only, in memory, and drops the rest. Whether that is enough is a lawyer's question. **Open.** |
| G7 | "On when the first story lands" would let a receptionist look at guests before the attack tests and face covering exist. | blocker | Until story 6, looking needs a terminal approval for one named meeting. The standing setting does not exist before then. |
| G8 | Anybody in a meeting can ask. One guest could make it look at another guest's camera. | should fix | The camera look takes only the asker's own tile, and refuses when the voice cannot be matched to one tile (S17.36, S17.37). |
| G9 | The person who asks need not be the person who is sharing. | should fix | Sharing to the whole meeting is already showing it. The notice says it may look, and anybody can stop it. Decision 4 lists the stricter choice. |
| G10 | "We guess no emotions" was only a line in the prompt. | should fix | The answer has a fixed form with no field for it, code drops answers it recognises, and test scenes ask for it. The plan now says the check is a net, not a proof. |
| G11 | If the page pushed pictures to Cardea, the limits would sit in code that Meet's page can disturb. | should fix | Cardea pulls one picture at a time; the page has no way to send one. |
| G12 | Live meetings often run on a speech-to-speech model, which has no background thought. The first story would not work there. | should fix | A story of its own, before the rehearsal. Until then such a receptionist says it cannot look. |
| G13 | The operator saw this as "live video". Is a still a dodge? | tension | The plan shows both side by side and says what would bring live video back. Price is not used as the argument, because live video is cheap. |
| G14 | A picture kept for the live view is a stored picture. | should fix | Memory only, 60 seconds, operator browsers only, never on the API or MCP, with a written exclusion (D27). |
| G15 | The reply-time and readability figures have no evidence behind them. | should fix | They are called targets, and story 1 records the measured ones. **Open until run.** |

## Checked and left alone

- **More than one adapter from the start (D24).** The four model providers Cardea has share one helper, so the first story ships one and the wizard story the others.
- **Phone.** No story touches a phone path, and S17.8 fails if a phone call is offered a look.
- **Engine boundary (D22).** The engine learns one word, `seen`, and one hook. Meetings, pictures and Meet stay in the application.
