# Handoff of epic 3: joining meetings

The epic `cardea-s2-meetings` gives a receptionist a calendar, three ways into a meeting and rules for what it does there. This page says what is done, how each part was checked, and what nobody has checked yet. To use it, start with [first-meeting.md](first-meeting.md); [meetings.md](meetings.md) and [calendar.md](calendar.md) are the reference.

**Every check listed here ran against fakes.** The fakes were written from the providers' own documentation, and for the browser bot from its running image. No real meeting has been joined.

## What was promised, and the evidence

The left column is the epic's `done_when`, sentence by sentence. Test files are under `apps/`.

| Promise | Evidence |
|---|---|
| A receptionist with a calendar adapter reads an invitation sent to it and joins the meeting at its start with no operator step, whoever sent it (D50; the daily and length limits stay, and `meetings.auto_join: listed` holds every invitation whose organiser is not on the trusted list for the operator's approval). | `receptionist/test/e2e/meeting-matrix.test.ts` (three calendars by three ways in), `receptionist/test/e2e/meeting-headline.test.ts`, `receptionist/test/meetings/sync.held.test.ts`, `receptionist/test/meetings/defaults.test.ts` (D50: unknown organisers join by default; `listed` holds them), `receptionist/test/meetings/policy.test.ts`, `receptionist/test/e2e/first-meeting-doc.test.ts` |
| It joins by dial-in first, then through a local browser bot, then through a hosted bot service, all three behind one meeting-join contract that is frozen after they pass one conformance suite. | `receptionist/test/e2e/meeting-matrix.test.ts` (order and fallback), `receptionist/test/conformance/meeting-join.test.ts`, `receptionist/test/conformance/meeting-contracts.freeze.test.ts`, `receptionist/test/e2e/meeting-swap.test.ts` |
| On joining it says the opening line and joins under the name the operator wrote (D52; by default it says it is an AI assistant and why it is there, and asked sincerely whether it is a person it always says it is not), screens as on a call, forwards or takes a message, follows the recording rules, and leaves by fixed rules. | `receptionist/test/meetings/behaviour.opening.test.ts`, `receptionist/test/meetings/opening-line.test.ts` (D52: the operator's opening line and name; the truthful-disclosure rule stays), `receptionist/test/meetings/behaviour.screening.test.ts`, `receptionist/test/meetings/behaviour.handover.test.ts`, `receptionist/test/meetings/behaviour.recording.test.ts`, `receptionist/test/meetings/behaviour.leave-rules.test.ts`, `receptionist/test/safety/meeting-cases.test.ts` |
| Three calendar adapters (feed address, CalDAV, Google) pass one read-only suite (this epic wrote to no calendar; later work does: booking.create with Google invites, PANT-2718, and per-receptionist secondary calendars, PANT-2686). | `receptionist/test/conformance/calendar.test.ts`, `receptionist/test/adapters/calendar/swap.test.ts`; the later writes: `receptionist/test/conformance/booking.test.ts`, `receptionist/test/adapters/calendar/google-secondary-booking.test.ts` |
| No invitation text reaches the model, no private calendar event is stored, and no meeting link or dial-in digits are logged. | `receptionist/test/e2e/meeting-leak-scan.test.ts`, `receptionist/test/meetings/sync.model-input.test.ts`, `receptionist/test/meetings/sync.private.test.ts` |
| Every operation is on the CLI and the API, and on MCP except the three that could be turned against the operator, and the operator UI shows meetings and can approve, join and leave. | `receptionist/test/control/parity.test.ts`, `receptionist/test/conformance/meeting-contracts.freeze.test.ts`, `operator-ui/test/screens/Meetings.actions.test.tsx`, `operator-ui/test/screens/Meetings.join.test.tsx` |
| The acceptance story is green with scripts/verify ending VERIFY OK. | The pull request of PANT-2502 carries the last line of `scripts/verify`. |
| Then dev -> main. | Not done: the release follows the operator's first real call ([first-receptionist.md](first-receptionist.md#the-acceptance-run)). |

## What the acceptance run found

- **A stopped service left the databases' write-ahead logs behind.** The link of a meeting that was over had been deleted from the database and could still be read in its log file. The service now closes every database as it stops, which empties the logs (`receptionist/test/core/stop.test.ts`). While it runs, a deleted link can stay in the log until later writes take its place; [meetings.md](meetings.md#what-is-stored-and-for-how-long) says so.
- **Adding the hosted bot before the first `cardea start`** was refused with advice to choose a public address that had been chosen already. The text now says to start Cardea once, because a quick tunnel gets its address then.

## Not verified against a live platform

None of these can be part of a local, repeatable run. [The live check](first-meeting.md#the-live-check) is written for the operator. Results so far: none.

| Part | What is not known |
|---|---|
| Dial-in | That the carrier's speech relay behaves on a call Cardea places as it does on one it answers. Whether the tones arrive at the pace the bridges expect. Whether the bridges say the phrases on the English list. |
| Browser bot | The bot image was started and asked about its tools. It has been in no real Zoom, Google Meet or Teams meeting under Cardea's control. Version 0.5.4 cannot tell a sign-in page, a locked meeting or a host who says no from other failures. |
| Hosted bot | No request has reached the real service. Its documentation shows two forms of the `Authorization` header; Cardea sends the one of its API reference. The signature check, the states of a bot and playing a sound file follow the documentation only. |
| Calendar feed | How late a provider's published feed is. |
| CalDAV | No real server has been read. A server that takes only digest authentication or OAuth cannot be used. |
| Google | The permission page and the refresh of a token have not been run with a real client. |
| The voice of the hosted bot | Speech made by the real `tts.openai`, and how long an answer takes to be heard. |
| Operator UI | The Meetings screen on a real phone, and its notifications there. |

## What the next epics can rely on

- `MeetingJoiner`, `CalendarReader` and the schemas of the ten `meetings.*` operations are frozen: `receptionist/test/conformance/frozen/` holds them, and a change of one is a change of that folder in a pull request.
- A new joiner or calendar passes the conformance suite with one subject file ([how](meetings.md#conformance-suite-and-adding-a-joiner)), and becomes one more row of the matrix.
- The adversarial cases 69 to 74 run on the text loop and on a voice runtime of its own, and a shorter set of the same attacks through each real joiner. The model in them obeys the attacker. Running the whole catalogue against every pair of voice runtime and real model is still the later story `adversarial-suite` of epic 2.

## Deferred

- Replying to an invitation, and any write to a calendar.
- Microsoft Graph as a calendar; invitations that arrive by email.
- Meeting chat, screen sharing, video and reactions.
- Recognising who speaks by voice; treating a participant as a known contact.
- A second carrier for dial-in; LiveKit SIP for the outbound leg.
- Two meetings at once on one receptionist.
- Joining because somebody outside asks by text or voice.
- A live meeting as a merge gate.
- Pantheon mode (approvals in Consus, people in Rolodex) behind the same interfaces.
- Accounts, billing and metering of meeting minutes.
