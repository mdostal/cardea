# Grill Record — cardea-s38-ring-a-team

**Source draft:** `.pHive/epics/cardea-s38-ring-a-team/docs/design-discussion.md`
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass)
**round_number:** 1
**unresolved_count:** 14
**Generated:** 2026-12-29T16:15:00-06:00

Code read at `ca2cb4ac5` (worktree `plans`), paths below `apps/receptionist/src/` unless they start elsewhere. `ring.ts` and `adapter.ts` are those of `adapters/channel/phone-plivo/`; "decisions" is `docs/deep-dive/02-decisions-and-open-questions.md`. Nothing was run. The categories are fixed by the template; the order over all of them, most serious first: H1, H2, C1, U1, H3, H4, H5, H6, U2, U3, H7, C2, H8, H9.

## Summary

- Vocabulary mismatches: clean
- Hidden assumptions: 9 findings
- Unresolved tensions: 3 findings
- Convention violations: 2 findings
- Posture mismatches: clean

## Vocabulary mismatches

Clean.

## Hidden assumptions

- **H1** — Draft assumes that "the first change wins" carries over from one phone at a time to several.
  - Draft location: line 15 ("A second one hears ..."), line 49, line 88 ("The first change wins, tested")
  - Evidence: a 1 is refused only when the whole attempt is over or this one phone's state is `over` (`ring.ts:310-315`). Another phone that is already `joining` is not looked at. So a second 1 also becomes `joining` and is sent into the same room, which takes two members (`ring.ts:227`): two people of the team can meet there and the caller finds it full. When one phone is taken nothing ends the others: one that rings goes on to the end of its ring time (`ring.ts:198-202`), one that was answered until `finish` (`ring.ts:146-157`), after the talk. The person who comes too late today hears "This call is not waiting any more" (`ring.ts:235`), and only once the attempt is over. Other parts also know one phone only: the loop waits for one attempt's end (`ring.ts:212-222`), a post that overtakes the answer to the request to ring is matched against the last attempt alone (`ring.ts:274-279`), and `call.target` holds one id (`adapter.ts:422-425`).
  - Why this matters: this is the worst failure of the feature, a caller left outside while two colleagues talk to each other.
  - Question for planner: what are the states of the whole attempt when several phones ring, what happens to each other phone at the moment of the first 1, and what if the winner hangs up before the caller is in the room?

- **H2** — Draft assumes that a sign-in which reaches one question only is a small addition.
  - Draft location: lines 43-44
  - Evidence: every browser session has the same scopes, `read`, `read_sensitive` and `write`, and is limited only by receptionist (`home/token.ts:258`, `:326`, `:343`). A notification goes to every session that reaches the receptionist (`push/notify.ts:76`), so a member's session needs that reach to be asked at all, and with it comes every call, transcript, caller number and live takeover. A session with `write` also counts as the person who approves (D110; `control/ui/person-route.ts:380-386`, `:408-416`): a team member could approve their own new phone, or a change of settings. The notification carries only `{kind, id}` (`push/notify.ts:18`, D77, D92), so name and reason are read with the session's token. The page itself is on the operator listener, reachable on the operator's own devices and network only and never on the internet (D27, D92 (1)); a team member's phone is not one of those.
  - Why this matters: as the code stands a colleague's sign-in is the operator's sign-in.
  - Question for planner: what enforces "no other page" on every route, socket and approval, how does a colleague's phone reach the listener at all, and who ends the sign-in of a person who leaves?

- **H3** — Draft assumes that a group fits into a minute.
  - Draft location: lines 7, 12 (three phones a person), 48-51
  - Evidence: one phone rings 25 seconds by default, up to 60 (`screening/through-choice.ts:17`). No new phone is rung with less than 15 seconds left (`ring.ts:15-16`, `:215`), so two unanswered phones at the default use up the minute: one person with three phones is not even tried whole, and the second person of the group is never reached. The example in line 17 (25 s, a pass, an answer at 31 s) works because the second one passes quickly. The offer alone lasts at least 20 seconds (`ring.ts:29-30`), so one voicemail costs most of the rest. Asking in the browser first waits 20 seconds, up to 120 (`settings/schema.ts:335`), before any phone rings, and it is not said whether the 60 seconds hold that. A setting of 90 seconds meets a fixed stop at 90 (`ring.ts:18`).
  - Question for planner: what is the order between a person's phones and the group's people, whose time is the wait for the app, and how many people can be reached in turn, in numbers the page can show?

- **H4** — The limits "today" are not what the draft says they are.
  - Draft location: lines 73-74
  - Evidence: `mayRing` is asked once for a whole put-through, before the first phone (`adapter.ts:393`, `:488-497`). So today's 60 a day are 60 tries, which with three phones is up to 180 rings already. "The day rises to 200 rings" is then hardly a rise, and may be a cut. The count is in memory, for one line, and empty after a restart (`adapter.ts:111`); a person who is in the groups of several receptionists or lines has no limit of their own. A caller who withholds the number gets a new contact id for every call (`adapters/channel/phone-twilio/handlers.ts:158`, `:177`), so the 6 an hour never apply to them.
  - Why this matters: the harm of a group is one person's phones ringing all day, and no limit counts that.
  - Question for planner: what is counted (tries, rings, rings of one person), over which lines and across restarts, and what holds a caller without a number?

- **H5** — Draft assumes that the phone company tells the kinds of refusal and the results apart.
  - Draft location: lines 56-58, 61-62
  - Evidence: today everything but one refusal is `refused` (`phone/ring-target.ts:23`, `:43`). In the Plivo adapter 401 and any 403 without the word "concurren" are both `auth`, 429 is `quota` like a full account, and there is no kind for no credit (`adapters/numbers/plivo/adapter.ts:144-156`). A 403 for one country or one number would so read as "wrong keys, stop at once". A request to ring that was accepted can still fail later, and that arrives as a hang-up whose cause is not read (`ring.ts:302-305`). `passed`, `busy`, `no answer` and a voicemail all end as `no` (`ring.ts:140-145`, `:318-322`), and the event has only `yes`, `no`, `unknown` (`events/types.ts:295-302`).
  - Why this matters: a wrong guess stops a whole group for one bad number, or rings five phones into a dead account.
  - Question for planner: which codes and causes of the phone company stand behind each word of the record, which of them were seen on a real call, and what is shown when it is not known?

- **H6** — "Other lines ring a group in turn through their own dial, as today" is not what they do today.
  - Draft location: lines 78-79
  - Evidence: `after`, the next phone, is asked for in the Plivo adapter only (`adapter.ts:403`, `:817`). On Twilio one target is rung and then a message is taken (`adapters/channel/phone-twilio/handlers.ts:906-932`), the same on Sinch (`adapters/channel/phone-sinch/adapter.ts:149-175`); `docs/phone.md:224` says so ("the others go back to the caller"). Even on Plivo a second phone is tried only with `handover.unanswered` on `next`, and the default is `message` (`settings/schema.ts:1016`). Live voices use Plivo's own dial, where the caller stays off the conversation (`docs/phone.md:206`), and cannot ask the app first (`docs/phone.md:235`).
  - Why this matters: on those lines a group is its first phone, and neither the goal in lines 7-8 nor the record holds there.
  - Question for planner: what does a group do on each kind of line, what does the page say before somebody relies on it, and does choosing a group override `handover.unanswered`?

- **H7** — "On a call that Cardea put through: not rung" has nothing to stand on.
  - Draft location: line 35, line 34
  - Evidence: who is talking is known only inside the one put-through (`ring.ts:103`) of one line's desk in memory. No other receptionist or line can ask it. When the service stops, two people who talk go on without it (`ring.ts:368-372`), so after a restart they count as free. On lines that use the company's own dial the end of the talk is not followed in the same way. A person with several phones can be on one while another rings. The hours name no time zone, and nobody is named who turns the switch, or whether that needs an approval each time.
  - Question for planner: where is "on a call" kept so that all receptionists see it, how does it end after a restart or a lost post, and who may turn "free" on and off?

- **H8** — The voice clip rests on sound, consent and a playing address that do not exist.
  - Draft location: lines 66-69, question 3
  - Evidence: inbound sound goes straight to the listener and is not kept (`adapters/channel/phone-plivo/media.ts:389-394`); nothing ties a stretch of it to "the last answer". The offer is spoken text in XML (`ring.ts:228-232`). To play a sound the company must fetch it from an address on the public listener, so a caller's voice would be served there, and the company may keep a copy that Cardea cannot take back. "Thrown away at the end of the ringing" covers Cardea's copy only. A voicemail that answers hears the whole offer twice (`ring.ts:231-232`) and would record the caller's voice for good. The recording that was announced is another one: made by the company, ended at once when the caller asks, and ended before the two are joined (D153 (1); `adapter.ts:376`, `:417`). An announcement that the call is recorded does not say that the voice is played to other people. The quoted "a caller whose name I could not make out" is not in the code; the person hears "a caller" (`phone/connect-whisper.ts:51`).
  - Question for planner: which consent covers playing the voice to a third person, what happens after "stop recording", who can open the address and for how long, and what keeps the clip off a voicemail?

- **H9** — Draft builds on ringing that no real call has proven yet.
  - Draft location: line 90 ("Nothing of this can be tried live ... except ringing in turn"), line 78
  - Evidence: `plivo-put-through` is `not_run`, and its text says "Two calls meeting in one room was not probed" (`docs/live-checks.yaml:305-319`). That is the step every way of ringing ends in. The all-at-once order is in the plan although the draft says that it cannot be tried with today's account.
  - Question for planner: which live check must pass before a group is built on this, and does all at once ship unproven, wait for the larger account, or stay hidden until then?

## Unresolved tensions

- **U1** — Ringing a team and answering callers use the same places on the account, and the draft treats "no room" in two ways.
  - Draft location: lines 49-50 ("the others follow when a place is free") against lines 56-57 ("no room (stop at once ...)"); line 89
  - Tension: every phone that rings is a call at the company beside the caller's own. With two at once, a second caller on the line already means that nobody of the team can be rung, and a phone that rings can keep the next caller out, refused by the company before Cardea sees them. On a larger account "as many as the phone account carries" would take all places for one caller. The account's number of places is not known to Cardea: it learns of it by a refusal (`adapters/numbers/plivo/adapter.ts:147-149`), and its own limit counts callers of one line only, three by default (`adapter.ts:65`, `:284`), while lines of one account share the places. Today a full account is also tried again for 3 seconds, not stopped at once (`ring.ts:20`, `:175-187`).
  - Question for planner: how many places are kept for callers, how does Cardea know what the account carries, and is "no room" a reason to wait or to stop?

- **U2** — The team belongs to the install, while rights and approvals go by receptionist.
  - Draft location: line 21, line 25
  - Tension: `settings.forward.set` is bound to one receptionist (`operations/ops/forward.ts:206`), and a session limited to some receptionists decides only what is about those. A change to a person or group has no receptionist, or many. An approval without one can be decided only by a session that reaches all of them (`control/ui/person-route.ts:415-416`), yet it is listed for everybody with its summary (`operations/ops/approvals.ts:38-39`). After the yes, a new phone or member of "Sales" changes where callers of every receptionist with that group go, without a yes for each. The check of a new number uses the country of one receptionist's own line (`operations/ops/forward.ts:147-162`), which an install-wide person does not have.
  - Question for planner: who may see, change and approve people and groups, does an approval name every receptionist it changes, and whose country and numbers is a phone checked against?

- **U3** — Names are to stay hidden from callers, and are to be spoken, recorded and shown.
  - Draft location: lines 23-24 against lines 17, 61-62
  - Tension: a person can be put in place of a phone (line 13), and what the model gets of a target is id and label, both in its prompt (`channels/host.ts:869`; `packages/conversation/src/loop/conversation.ts:511-513`). For a person the label is the name. An id made from a name would do the same, and ids go into events (`events/types.ts:291-302`). "Never lists others" is a rule for the model, not a wall in code, and a caller can try names one by one: another answer for a known name tells who works there. On the other side the record says who did not answer, who passed and how long each took, for weeks. It is "kept and erased with the call", which means the caller's erasure and the transcript's period (`data-handling/erase.ts:93-146`); nothing is said for the team member who asks to be forgotten or leaves. Who may see it (`read`, `read_sensitive`, the other members) is open.
  - Question for planner: what exactly reaches the model for a person and for a group, what does a caller hear who tries names, and what are the rights and the keeping time for the data about the team?

## Convention violations

- **C1** — The draft changes decisions without naming one.
  - Draft location: lines 25, 49, 51, 74; no decision number anywhere but D152
  - Convention: D161 (1) "one at a time, only to a stored target" and (5) "at most a minute in all, 6 rings an hour for one caller and 60 a day for one line" (decisions:241) against all at once, 90 seconds and 200 a day. D74 "one phone the operator chooses" (decisions:140) and D141 "Cardea may ring one number by itself: the operator's own" (decisions:234) against a team's phones. D152 says that a new number "needs no test call: it proves itself on its first call" (decisions:240).
  - Evidence: D152 was written for the operator's own list. Here a third person's private phone is entered by the operator, and the first the owner hears of it is a stranger's name and reason. "Agrees for real by pressing 1" (line 25) is what D152 uses to join a call; it records no agreement, a 2 or silence takes nothing back, and the phone rings again for the next caller. `apps/receptionist/test/boundary/operator-dial.test.ts` holds the places that ring.
  - Question for planner: which new decision replaces which points of D74, D141, D152 and D161, and how does the owner of a phone agree and later say no?

- **C2** — No operations, no place in storage and no migration are named.
  - Draft location: lines 12-13, 21-26, 61-62 ("Nobody has to move anything")
  - Convention: D27 (every setting is an operation on CLI, API and MCP, with a failing parity test), D41 (protected settings), D16
  - Evidence: phones live in one receptionist's screening setup, at most three, each with a number or `own` (`screening/config.ts:31`, `:39-46`); a reference to a person or group has no form there, and every reader expects a number behind an id (`phone/forward-targets.ts`, `phone/ring-target.ts:34`, `takeover/live-handover.ts:63`). People and groups need a table of the install, the tries need one of the receptionist, and an older program refuses a database with a newer migration (`store/migrate.ts:68`), so going back means the copy. The way back from a removed person or group that a receptionist still names is not described. If the tries are kept as call events they go with the transcript, and are not kept when recording was off (`docs/data-handling.md`, "Transcripts and events"). The live view's **Put through** offers single phones (`operations/ops/call-events.ts:38-40`) and rings only the one picked (`adapter.ts:401-403`).
  - Question for planner: what are the operations with scope and approval class, where does each piece live, what happens to a receptionist whose group is gone, and what does the live view offer?

## Posture mismatches

Clean.

## Notes

- Checked and correct: at most three phones per receptionist; the model and callers see the label only; ringing one after another on calls of Cardea's own; a refused ring is only in the service log; no phone's do-not-disturb can be read; two calls at once does mean one phone beside the caller, as long as no other call is up.
- A handover notification is urgent and is not held back by the delivery rule (`push/delivery.ts:17`), so "asks everybody in the same second" fits what is there. What it asks is different: taking there means speaking or typing through the page, not having one's phone rung.
- The caller's own phone is never rung (`phone/ring-target.ts:35`). A team member who calls in from one phone can still have their other phones rung.

## Out of scope (this pass)

No solutions, no scoring, no gate. Each finding ends with a question for the planner.
