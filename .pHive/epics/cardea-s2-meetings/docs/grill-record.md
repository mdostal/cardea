# Grill record: joining meetings (epic 3)

- **Source draft:** `docs/meetings-plan.md`, `epic.yaml` and `stories/j3-*.yaml` at commit `f97ee15` (ticket PANT-2194)
- **round_number:** 1
- **unresolved_count:** 0. All 32 findings (9 blocking) are answered in the revision; section 4 says where. The planner wrote the answers; the pull request's reviewer is the first independent check of them.
- **Generated:** 2026-12-13
- **Reviewer:** an independent read-only review of the draft against the code on `dev` at `a33cd08`. Each finding is scored 0 to 100; 80 or higher blocks.

Paths: `A` = `apps/receptionist/src`, `E` = `packages/conversation/src`. "Plan" = `docs/meetings-plan.md`.

## 1. Findings

| Id | Score | Finding |
|---|---|---|
| F1 | 95 | The join contract cannot speak, hear turns or attach a conversation, and "announce, then begin" cannot be built |
| F2 | 90 | Engine limits end every meeting at 5 minutes, 30 turns or 15 s of silence |
| F3 | 86 | J3.90 needs cross-meeting memory that a `claimed` contact is refused |
| F4 | 84 | `meetings.join`, `leave` and `sync` run in the CLI process and cannot reach the service's runner |
| F5 | 82 | Held and "operator asked" notices have no event, and `meeting.state` does not fit the event envelope |
| F6 | 82 | Occurrences of a recurring meeting collide, because the key is the event uid alone |
| F7 | 82 | Dial-in reports `joined` after a timer, whatever the bridge says |
| F8 | 80 | Hand-over on link joins cannot work as written |
| F9 | 80 | Nothing asks for `invite_address`, so the default selection picks nothing; W0 also uses settings that W1 builds |
| F10 | 78 | The plan and the stories define different contracts and enums |
| F11 | 76 | An AI client on MCP can approve a planted invitation and place a paid call |
| F12 | 76 | Path `meeting`, the meeting id and the leave reason have no storage on the call record |
| F13 | 74 | Dial-in forwarding relies on a conference mechanism that does not exist |
| F14 | 74 | `invite_address`, `max_minutes` and `order` widen behaviour but are unprotected |
| F15 | 72 | By default the receptionist answers everyone in a group meeting and may phone an operator who is already there |
| F16 | 72 | Same-wave stories depend on each other with no `depends_on` |
| F17 | 70 | `meetings.record_audio` has no mechanism, and "stop recording" also stops the notes |
| F18 | 68 | `can_join_meeting` cannot be declared on a descriptor |
| F19 | 66 | People who join late never hear the announcement |
| F20 | 66 | The outbound call needs an Account SID and a status route the phone adapter lacks |
| F21 | 64 | "Encrypted or in the secret store" does not exist for the link and digits |
| F22 | 64 | Service start and receptionist removal have no owner |
| F23 | 62 | The Meetings screen's operations would be refused to the browser |
| F24 | 62 | A partial calendar read cancels meetings |
| F25 | 60 | J3.09 fails on day one |
| F26 | 60 | "Exact host" refuses vanity and regional meeting links |
| F27 | 58 | A settings change mid-meeting strands the running call |
| F28 | 55 | The "fixed purpose line" has no place to go |
| F29 | 52 | `meetings.join` puts the link and digits in argv and in the confirmation text |
| F30 | 50 | J3.57 (old secret deleted) contradicts `settings.adapter` |
| F31 | 45 | Q1 does not say it departs from D33 |
| F32 | 35 | The file list for the protected block is incomplete |

## 2. Detail

### Blocking (80 and above)

**F1 (95). No speech or turn seam**
- **Draft:** plan 4.1, 4.2 step 3, 4.4, "An adapter never calls the conversation host"; J3.05.
- **Code:**
  - The phone adapter calls `host.begin` itself (`A/adapters/channel/phone-twilio/handlers.ts:527`), then `bindSocket` and `attach` (549-550).
  - Speaking needs that session.
  - The queue and `tick` loop live only in `A/adapters/voice-runtime/carrier-speech/session.ts:133,229,281`.
- **Why:**
  - `MeetingJoiner` has only `canJoin`, `join` and `leave`. The "one callback" is not in the interface.
  - `begin` can also refuse (`RecordingNotChosenError`, `A/recording/host.ts:79`) after the meeting was already told notes are being kept.
  - For link joins, nobody owns the turn loop, silence tick, closing line, runtime id or the takeover output.
- **Fix (`j3-meeting-join-contract`):**
  - `joined` returns `media: MeetingMedia { onUtterance, onState, speak, interrupt, close }`.
  - Add a shared `A/meetings/text-session.ts`, used by the browser and hosted joiners.
  - The phone's outbound leg holds its relay socket until the runner supplies a conversation.
  - Reword J3.05: "begin runs first and calls no model; the announcement is the opening line; no utterance is accepted and no model is called before it has been spoken; if begin refuses, the joiner leaves without speaking."

**F2 (90). Call limits apply to meetings**
- **Draft:** plan 4.6 (`max_minutes` 60), 4.9; J3.81, J3.84; the 120 s operator wait.
- **Code:** `E/safety/defaults.ts:29-35`; applied at `A/phone/stored.ts:133`; breaches at `E/loop/limit-counter.ts:71,80`.
- **Why:** no story mentions `ConversationLimits`. `addressed` mode and the operator wait both exceed 15 s of silence.
- **Fix (`j3-meeting-screening`):**
  - Build finite meeting limits from `max_minutes` (D42).
  - Use a silence limit suited to meetings.
  - Call `noteActivity` on speech not addressed to the receptionist.
  - Count only addressed turns.
  - Add: "Given a scripted 45-minute meeting with a 3-minute silence and 100 unaddressed utterances, the conversation is still live at the end."

**F3 (86). Memory contradiction**
- **Draft:** plan 4.8 ("no private memory is written") against J3.90.
- **Code:** `A/calls/memory-writer.ts:34`; `docs/adapters.md:297`.
- **Why:** the second meeting can never see the first one's notes. Raising assurance is not an option, because the uid comes from the sender.
- **Fix (`j3-meeting-screening`):** replace that part of J3.90 with "nothing is remembered, and the record says `not remembered: assurance`". Anything else is a new operator question.

**F4 (84). CLI commands cannot reach the runner**
- **Draft:** plan goal, 4.10; J3.36, J3.39, J3.77.
- **Code:** `A/operations/ops/calls-live.ts:3,29` refuses in a process with no live calls. Only `A/lifecycle/service-drain.ts:42` reaches the running service.
- **Fix (`j3-meetings-store-policy-ops`):**
  - Write a request row that the service's scheduler picks up, or forward through `runningService`.
  - Add: "from a separate CLI process with the service running the meeting is joined and left; with no service running the command says so and stores nothing."

**F5 (82). Notices and `meeting.state`**
- **Draft:** plan 4.2, 4.11; J3.07, J3.68, J3.73, J3.85, J3.97, J3.116.
- **Code:**
  - Any first event creates a live journal entry that ends only on `session.ended` (`A/events/journal.ts:84-109`).
  - The envelope needs a `sessionId`, which does not exist before begin.
  - Browser alerts fire only from a stream in an open page (`apps/operator-ui/src/notify/call-start.ts:33`).
- **Why:** meetings would show as live sessions that never end, and "the operator is notified" is asserted a wave before notices exist.
- **Fix:**
  - The contract story adds the states `held`, `missed` and `operator_asked`, defines the envelope id, and keeps `meeting.state` out of the journal and live list.
  - W2 criteria say "one event is published"; the UI story maps events to alerts.
  - State that with no page open nothing is delivered, and that epic 4's `notices` is the later route.

**F6 (82). Recurring meetings**
- **Draft:** plan 4.5 has `recurrenceId`; the calendar story's contract omits it. The store and sync key on uid; J3.71.
- **Why:** a daily series overwrites or cancels its own occurrences, and an approval could leak to the next one.
- **Fix (`j3-calendar-contract-ics`, store story, `j3-invite-auto-join`):**
  - Key and unique index on `(uid, recurrenceId or original start)`. The contact stays derived from uid.
  - Add: "a daily series with one moved and one cancelled occurrence gives one correct row each, and approving one approves no other."

**F7 (82). The settle timer always says `joined`**
- **Draft:** plan 4.3 "Settle gate"; J3.41, J3.45; the dial-in story's risk line.
- **Why:**
  - After a wrong passcode, or while waiting for the host, the receptionist announces itself to a robot and the prompt is screened as a person.
  - The risk line that this ends as `not_admitted` is false.
  - The phone can never return `waiting`, so J3.41 ("every case passes") cannot hold.
- **Fix (`j3-dial-in-join`):**
  - Add a fixed-phrase matcher in code, whose matches are never turns: host not started or lobby gives `waiting`; invalid id gives a failure reason.
  - The suite lets each joiner declare its abilities.
  - Store no message or outcome before one human utterance after the announcement.

**F8 (80). Hand-over on link joins**
- **Draft:** plan 4.4 "Bringing the operator in", 4.10; J3.85.
- **Code:** takeover refuses a conversation that is over (`A/takeover/service.ts:168-172`), and a forward decision ends it. The phone reopens as `message_only` (`handlers.ts:484,708`).
- **Why:**
  - "A way to open the meeting" conflicts with the link being shown only masked.
  - `meetings.leave` takes no reason in 4.10.
  - "Then take a message" needs a second conversation.
- **Fix:**
  - The UI and store stories add `meetings.open` (`read_sensitive`), the only operation that returns the link.
  - Add `meetings.leave --handed-over`.
  - `j3-meeting-screening` states the second `message_only` begin and the recorded `reached` value.

**F9 (80). `invite_address` is never asked for**
- **Draft:** plan 4.5 line 174, 4.6; `j3-calendar-contract-ics.yaml:26` and J3.19 (W0). The settings key is built in `j3-meetings-store-policy-ops.yaml:32` (W1).
- **Why:** after a wizard-only setup nothing is selected, so the headline feature never runs.
- **Fix (`j3-calendar-contract-ics`):**
  - It owns `meetings.select` and `meetings.invite_address`, and its wizard step asks for the address.
  - Add: "with `attendee` and no address, doctor fails and names the fix."

### High (70 to 79)

**F10 (78). Two contracts**
- **Draft:** plan 4.1, 4.5, 4.7 and 4.8 against the stories:
  - `join({meetingId,target,signal})` against `join(target,signal)`.
  - `not_admitted` and `removed` are refusals in one and failures in the other.
  - `lost`, `number_not_allowed` and `sign_in_required` are each missing from one enum (J3.44, J3.95, J3.97).
  - `CalendarEvent` has different fields.
  - Wrapped links are unwrapped in 4.8 but not in J3.11.
  - `skip` has no stored state.
  - The daily cap is "hold" in J3.78 but "skip or hold" in J3.32.
- **Fix (contract story):** one interface and one enum table in plan 4.1, quoted verbatim by every story.

**F11 (76). MCP can approve and join**
- **Draft:** plan 4.10, Q3, "exclusion list unchanged".
- **Code:**
  - The server returns the exact confirmation text to the client (`A/control/mcp/tools.ts:99`).
  - D41 says a typed confirmation does not stop a misled client (decisions line 74).
  - Live steering is already excluded for this reason (`A/control/exclusions.ts:10,69-93`).
- **Fix (store story):**
  - Exclude `meetings.approve` and `meetings.join` from MCP, updating `EXPECTED_EXCLUSIONS` in `test/control/parity.test.ts`, or make them approval-required there.
  - Reword Q3: "An MCP client can supply the confirmation itself. May it approve or place a join?"

**F12 (76). Record fields have no storage**
- **Draft:** J3.67, J3.80, J3.91, J3.119.
- **Code:** the `calls` table (`A/store/migrations/receptionist/0004_calls_messages.sql:9`) has no such column. `RecordingPath` is wizard text (`A/recording/paths.ts:6`).
- **Fix (store story):** a migration adding `meeting_id` and `leave_reason`, plus the new fields in the `calls.list` and `calls.show` outputs.

**F13 (74). There is no conference**
- **Draft:** `j3-dial-in-join.yaml:32`, J3.49; plan 4.3.
- **Code:** the forward is `<Dial>` on the same leg (`A/adapters/channel/phone-twilio/twiml.ts:82`), with a 25 s ring (`handlers.ts:90`).
- **Why:**
  - The meeting hears ringing.
  - Ending the receptionist's leg drops the operator.
  - Leave rules and the carrier time limit would cut off a bridged operator.
  - `WHISPER_LINE` (`handlers.ts:81`) and `forwardFailedLine` (`A/phone/wiring.ts:39`) are worded for calls.
- **Fix (`j3-dial-in-join`):** rewrite J3.49:
  - a fixed line is spoken first;
  - `<Dial>` bridges on the same leg, with a build-time check of what the meeting hears;
  - leave rules pause while bridged;
  - meeting wording is used.

**F14 (74). Unprotected widening keys**
- **Draft:** plan 4.6, lines 187 and 196; J3.33.
- **Why:**
  - Setting `invite_address` to the operator's own address pulls private events into the store.
  - `max_minutes` raises cost.
  - `order` can send audio to the hosted third party first.
- **Fix (store story):** add all three to the protected block and to J3.33.

**F15 (72). Behaviour in a group**
- **Draft:** plan 4.9 "Listening" (default `conversation`); J3.80.
- **Why:** it answers people talking to each other, uses up its turns, and can screen or phone an operator who is in the room.
- **Fix (`j3-meeting-screening`):**
  - Code switches to `addressed` when the invitation has more than two other attendees, a second speaker is heard, or the operator is an attendee.
  - It never forwards while the operator is expected in the meeting.
  - One criterion for each.

**F16 (72). Hidden dependencies**
- **Draft:** `epic.yaml` waves.
  - Dial-in (W1) reads `max_minutes`, `allowed_countries` and `settle_seconds` from a same-wave story.
  - `j3-invite-auto-join` J3.67 and J3.78 assert the leaving line and leave rules that same-wave `j3-meeting-screening` builds.
  - Both of those stories edit `runner.ts`.
- **Fix:** the contract story owns the settings schema, a minimal leave and the leaving line. Screening then depends on auto-join, or the reverse.

**F17 (70). Recording**
- **Draft:** plan 4.9, Q6.
- **Code:**
  - `decideRecording` reads only the receptionist default and channel id (`A/recording/host.ts:78-84`), so a dial-in meeting is recorded whenever calls are.
  - After a stop, the transcript stops too, against "notes are always kept".
  - After a caller's stop, the operator's start is refused (`A/recording/control.ts:206`), so 4.9's claim that start works needs that exception.
- **Fix (`j3-meeting-screening`):**
  - Pass a per-session policy into `HostRecording.begin`.
  - Check the recording question before joining.
  - Say that a stop ends the notes.
  - Use the existing `caller_request` reason and meeting wording.

### Medium (50 to 69)

**F18 (68). Trait on the descriptor**
- **Draft:** J3.01, J3.41. **Code:** `docs/adapters.md:62,355` says the descriptor has no such field, and the plan says the engine gains nothing.
- **Fix (contract story):** an application-side list of joiner ids; J3.01 checks the created instance.

**F19 (66). Late joiners**
- **Draft:** plan 4.9 "Announcement". **Reference:** D26.
- **Why:** consent covers only those present at the join, and a dial-in shows no display name.
- **Fix (`j3-meeting-screening`):** repeat the announcement when the joiner reports a new participant. On dial-in, repeat it when first addressed and at a documented interval.

**F20 (66). Outbound call**
- **Draft:** J3.46; the dial-in story's `join`.
- **Code:**
  - The adapter's only secret is `AUTH_TOKEN` (`descriptor.ts:25`). `ACCOUNT_SID` belongs to `numbers.twilio`.
  - `STEP_WINDOW_MS` is 30 s (`handlers.ts:95,306`) and sweeps a call still sending digits.
- **Fix (`j3-dial-in-join`):**
  - Pass credentials through the wiring, as the recorder does; `canJoin` is false without them.
  - Name a status-callback suffix.
  - Use a separate window for outbound calls.

**F21 (64). Storing the link and digits**
- **Draft:** store story. **Code:** "Nothing is encrypted at rest" (`A/adapters/secrets-local.ts:250`); scoped secrets accept declared names only.
- **Fix (store story):** a separate table read only by the runner, deleted when the meeting ends rather than after `keep_days`, and either left out of backups or documented.

**F22 (64). Wiring**
- **Code:** `A/core/start-hooks.ts:13-14,29`: `runtime` is absent while the public listener is off, so browser-only joins never run. Removal sees only held channels and sessions (`A/core/live-removal.ts:59-70`).
- **Fix (`j3-invite-auto-join`):**
  - Own the hook, the `core/main.ts` change and `live.hold`.
  - Add: "with the public listener off a browser join still runs", and "removing a receptionist while a meeting is `waiting` leaves the meeting and stops the scheduler."

**F23 (62). Browser access**
- **Code:** `A/control/ui/browser-operations.ts:21,60`, checked by `apps/operator-ui/test/contract/browser-access.test.ts`.
- **Fix (`j3-meetings-ui`):** add each `meetings.*` line and the contract test to its files and criteria.

**F24 (62). Cancelled by absence**
- **Draft:** J3.23 with J3.69; the Google story's change token.
- **Why:** a delta read, a skipped malformed event or a capped feed looks like a cancellation.
- **Fix:** `list` always returns the whole window. A read marked incomplete cancels nothing. Owned by the calendar contract story and asserted in J3.69.

**F25 (60). J3.09**
- **Code:** `E/turn.ts:5` already has `can_join_meeting`, and `E/capabilities/ids.ts:2` names `calendar`.
- **Fix (contract story):** "this story changes no file under `packages/conversation`, and its exports are unchanged."

**F26 (60). Link hosts**
- **Draft:** plan 4.8; J3.10.
- **Why:** organisation and regional subdomains are refused, and the wording is ambiguous.
- **Fix (`j3-invite-parser`):** a label-boundary suffix rule kept as data, with a build-time check, a passing subdomain fixture and a failing look-alike (`notzoom.us`).

**F27 (58). Settings change mid-meeting**
- **Code:** a new revision builds a new instance (`E/capabilities/resolver.ts:83`), the mount resolves it (`A/public/mount.ts:201`), and its call table is empty (`handlers.ts:276`), so the carrier gets `hangup` (720, 809).
- **Why:** exposure grows from 5 minutes to 60.
- **Fix (`j3-dial-in-join`):** callbacks go to the instance that placed the call. Add: "a settings change mid-meeting followed by a forward still connects."

**F28 (55). Purpose line**
- **Draft:** plan 4.9 "Purpose"; J3.80 ("runs unchanged").
- **Code:** the rules are fixed and versioned, and say "answering calls" (`A/screening/rules-text.ts:10,16`). `HostMode` has no hook (`A/channels/host.ts:28,86`).
- **Fix (`j3-meeting-screening`):** a meeting rules variant with its own version, never a context part.

**F29 (52). Link and digits exposed**
- **Draft:** plan 4.10 `meetings.join`. **Code:** `A/control/mcp/tools.ts:99` returns the confirmation text.
- **Fix (store story):** the description names only the platform or number. The CLI prompts for the link and digits or reads them from a file.

**F30 (50). J3.57**
- **Code:** `A/operations/ops/settings.ts:133,145` promises the old adapter's data stays at rest.
- **Fix (`j3-calendar-caldav`):** drop the clause, or add an explicit purge it owns.

### Low

**F31 (45). Q1 and D33**
- D33 (decisions line 58) names Cal.com, Google, Microsoft and CalDAV.
- **Fix:** add to Q1: "This departs from D33: a feed address is added; Microsoft and Cal.com come later."

**F32 (35). Protected block files**
- **Fix (store story):** also list `A/settings/schema.ts`, `SETTABLE` (`A/settings/service.ts:267`), and `PROTECTED` with its label (`A/operations/ops/settings.ts:72,94`).

## 3. Checked and found sound

**Claims about the code**
- The calendar capability is reserved with no adapter, and the new adapter ids fit the grammar.
- The `meeting-voice` suffix is legal.
- The route-lookup problem is real and correctly stated. The shared seam is named in both this plan and epic 4's.
- Protected settings and `settings.adapter` behave as plan 4.6 describes.
- The takeover operations, stop-recording detector, parity test path and conformance directory are as claimed.
- `no-dial-in-calls.test.ts` scans only `src/calls`, so it stays green.
- Migrations 0001-0009 are taken; epic 4 names 0010 and 0011.

**Number policy:** I ran `libphonenumber-js` with its default metadata. Premium-rate types and countries are told apart as the policy needs.

**Design**
- Selection happens before storage, and unknown organisers are held by default.
- Nothing is written to the calendar, and no invitation text reaches the model.
- The sidecar is loopback-only.
- Organiser comparison is exact, and there is no rejoin after a crash.
- The dial-in, browser and hosted stories each have a build-time check.

**Structure**
- There are no dependency cycles, and `epic.yaml` matches the stories' `depends_on`.
- `meetings.joiners.remove` as "confirmed" matches epic 4's precedent.

**Not checked:** web facts about carriers, joinly, Recall.ai and the meeting platforms, and any live behaviour. I skimmed, rather than read in full, the shared rules paragraphs repeated in the stories and most stories' step lists.

## 4. Answers

Sections 1 to 3 are the review as it was written, against the draft. "Plan" is the section of `docs/meetings-plan.md`.

| Finding | Plan | Criteria | Answer |
|---|---|---|---|
| F1 | 4.1, 4.2 | J3.05, J3.127, J3.128 | `joined` carries `MeetingMedia`: text, or a runtime that takes the conversation. One shared text session. `begin` runs first and its opening line is the announcement. |
| F2 | 4.9 | J3.84, J3.139 | Meetings get their own finite limits, built from `max_minutes`. |
| F3 | 4.8 | J3.90 | Nothing is remembered between meetings of a series, and the record says so. |
| F4 | 4.10 | J3.132 | The command is sent to the running service; with none running it says so and stores nothing. |
| F5 | 4.2, 4.11 | J3.07, J3.68, J3.73, J3.116 | New event states, the envelope carries the meeting id, and the event stays out of the journal and live list. Alerts only with a page open. |
| F6 | 4.5, 4.7 | J3.20, J3.71, J3.133, J3.138 | One row per uid and original start; approving one occurrence approves no other. |
| F7 | 4.3 | J3.45, J3.135 | A fixed phrase list decides what the bridge said. Nothing is kept until a person has spoken. |
| F8 | 4.4, 4.10 | J3.85 | `meetings.open`, `meetings.leave --handed-over`, and a second `message_only` conversation. |
| F9 | 4.5, 4.6 | J3.33, J3.131 | The wizard's calendar step asks for the address and doctor fails without it. `j3-meeting-settings` adds the block in the first wave. |
| F10 | 4.1, 4.5, 4.7 | J3.01, J3.18, J3.32, J3.122 | Plan 4.1 and 4.5 are the only definitions; the stories use their names. `skipped` is a stored state; the daily cap is always a hold. |
| F11 | 4.10, Q3 | J3.38, J3.122 | Approve, join and open are off MCP. Q3 asks the operator to confirm. |
| F12 | 4.9 | J3.28, J3.91 | Two new columns on the call record. |
| F13 | 4.3 | J3.49 | A bridge on the same leg, a fixed line first, leave rules paused while bridged. |
| F14 | 4.6, section 5 | J3.33 | All three keys are protected. |
| F15 | 4.9 | J3.81, J3.140 | Code switches to `addressed`, and never phones an operator who is expected in the meeting. |
| F16 | 6 | none (structure) | The settings story comes first; screening depends on auto-join. `epic.yaml` matches. |
| F17 | 4.9 | J3.82 | A per-meeting recording choice; a participant's stop ends audio and notes for good. |
| F18 | 4.1 | J3.01 | The application keeps the list of joiner ids and checks the instance. |
| F19 | 4.9 | J3.141 | The announcement is repeated. A dial-in cannot see a late arrival, and the guide says so. |
| F20 | 4.3 | J3.42, J3.46, J3.47 | The account id comes through the wiring; a status route is named. |
| F21 | 4.10 | J3.40, J3.134 | A table of their own, deleted when the meeting ends, left out of backups. |
| F22 | 4.7 | J3.78, J3.137 | `j3-invite-auto-join` owns the start hook and removal. |
| F23 | 4.11 | J3.142 | Each operation is added to the browser's list and tested against the real listener. |
| F24 | 4.5 | J3.23, J3.62, J3.69 | Whole window every time; an incomplete read cancels nothing. |
| F25 | 4.1 | J3.09 | Reworded to what this epic's diff may touch. |
| F26 | 4.8 | J3.10 | A suffix rule at a label boundary, with a look-alike that must fail. |
| F27 | 4.3 | J3.136 | Callbacks go to the instance that placed the call. |
| F28 | 4.9 | J3.80 | A meeting variant of the fixed rules with its own version. |
| F29 | 4.10 | J3.36 | Asked for at the prompt or read from a file; the confirmation names platform or number only. |
| F30 | none | J3.57 | The clause is dropped; the old adapter's data stays at rest, as the settings operation promises. |
| F31 | Q1 | none (wording) | Q1 says it departs from D33. |
| F32 | 4.6 | J3.33 | `j3-meeting-settings` lists the files. |
