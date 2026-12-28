# Grill Record — cardea-s2-meetings

**Source draft:** `.pHive/epics/cardea-s2-meetings/docs/meetings-plan.md`, `epic.yaml` and `stories/j3-*.yaml`, grilled against the code on `dev` at `658cd354` and the 16 Dec live Google Meet test (scratch run, read only)
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass, focused by the 16 Dec live-test evidence)
**round_number:** 1
**unresolved_count:** 18
**Generated:** 2026-12-16T00:00:00Z

This record replaces the 13 Dec record. That record closed 32 findings on the planner's own answers, before any code ran. This pass asks one question of every story, whether done or not: **is there a scripted, automated test that proves the behaviour end to end?** That means recorded or fixture Meet pages run in `scripts/verify`, plus a scripted second participant in a live run on a real browser. A headless or test browser must never carry the real Google session. Where no such test exists, the finding stays open, even when the ticket is done.

Paths: `A` = `apps/receptionist/src`, `T` = `apps/receptionist/test`, `plan` = `.pHive/epics/cardea-s2-meetings/docs/meetings-plan.md`.

**What the live test showed.** On 16 Dec the receptionist went into a real Meet call, but not through this epic's code. It went through scratch page scripts injected into an already-open browser tab, plus a websocket bridge that called the `talk.start` and `talk.say` operations and did its own speech. These things went wrong:

- The join screen did not match.
- Nobody was admitted correctly.
- A second account that joined without knocking was never greeted.
- Nothing heard after the greeting reached the engine, and nothing told the operator that it was deaf.
- A request to remove a duplicate participant was met with silence.
- There was no picture.
- There was no way to send a meeting link.

## Summary

- Vocabulary mismatches: 2 findings
- Hidden assumptions: 6 findings
- Unresolved tensions: 5 findings
- Convention violations: 3 findings
- Posture mismatches: 2 findings

## Vocabulary mismatches

- **V1** — `channel.meet-browser` / "Tier B, browser join" now means two different things.
  - In the plan it is "a thin client of a browser-join sidecar… joinly… a headless browser in a container".
  - In the code it is a Playwright-launched `google-chrome-stable` for Google Meet, and joinly for Zoom and Teams (`A/adapters/channel/meet-browser/joiner.ts:253-256`).
  - Draft location: plan line 169; `epic.yaml:66` ("no browser automation is written here").
  - Stale text that still describes the old meaning:
    - `A/adapters/channel/meet-browser/joiner.ts:1-11` (the header describes joinly for every platform).
    - `A/adapters/channel/meet-browser/settings.ts:99` ("joins as a guest… signs in to no account of yours"). This contradicts the kept signed-in profile in `A/adapters/channel/meet-browser/chrome.ts:20-55` and `docs/meetings.md:251-256`.
  - Reference: `.pHive/epics/cardea-s10-live-meetings/stories/s10-meet-browser-join.yaml:12-13`.
  - Question for planner: should Google Meet get its own adapter id and wizard text, so the operator is not told it "signs in to no account" when it uses a signed-in Google profile?
- **V2** — The plan and the epic's done-when still say the display name "always ends '(AI assistant)'" and that it "says it is an AI assistant" on joining. D52 and D69 replaced this: the operator writes the opening line, and the name is the persona name with the concierge title.
  - Draft location:
    - plan line 255
    - `epic.yaml:15`, `epic.yaml:82` (Q7)
    - still-live wording at `A/meetings/ways.ts:40` ("It says it is an AI assistant.")
  - The code follows D52 (`A/meetings/runner.ts:160`).
  - Reference: `docs/deep-dive/02-decisions-and-open-questions.md` D52, D69.
  - Question for planner: should the plan, the done-when and the ways text say what is still fixed (an honest answer when sincerely asked, and the D51 recording notice), and drop the claims D52 removed?

## Hidden assumptions

- **H1** — The epic assumes that proof "against fakes" is enough for the headline capability (D35).
  - What the record shows:
    - The acceptance story makes the live check non-gating (`stories/j3-meeting-acceptance.yaml:40,117`; `epic.yaml:68`).
    - `docs/handoff-epic-3.md:29` records "Results so far: none".
    - On 16 Dec the repo path was not run at all. Everything that reached Meet was scratch code.
  - Draft location: `epic.yaml:10-19` (done_when), `epic.yaml:68`.
  - Why this matters: no part of "joins the meeting by itself, then holds the conversation there" has ever been observed working through repo code. Every failure seen live sits outside what the fakes model.
  - Question for planner: what are the epic's end-to-end proofs?
    - One option is a recorded Meet page suite in `scripts/verify`, covering join variants, admitted, captions from two speakers, removed and ended.
    - The other is an operator-run scripted live check: a real browser, a scripted second participant, and the result recorded. Should either be made a gate for `dev` to `main`?
- **H2** — The frozen meeting-join conformance suite (D24) and the end-to-end matrix never exercise the Google Meet path, which is the operator's main platform.
  - `T/conformance/meeting-joiners/meet-browser.ts:30` uses a Zoom target.
  - `T/e2e/acceptance-rig.ts:43,46` drives the browser way with a Zoom link.
  - So the Chrome Meet code (`A/adapters/channel/meet-browser/google-meet.ts`, `meet-page.ts`) is outside the contract freeze.
  - Draft location: plan §4.1, the conformance paragraph ("Three adapters satisfy D24…").
  - Question for planner: should the Chrome Meet subject join the conformance suite, driven by recorded Meet pages, before the contract counts as frozen?
- **H3** — The plan treats "nothing has been said" and "the receptionist cannot hear" as the same state.
  - The only reaction is the silence leave rule: 5 minutes, reason `silent` (plan line 258, 261; `A/meetings/runner.ts:360-362`; `A/meetings/behaviour/leave-rules.ts`).
  - Live, the receptionist greeted the room and then logged zero heard turns for about six minutes, while the operator spoke.
  - Draft location: plan lines 258, 261.
  - Why this matters: a deaf receptionist sits silently in front of a guest and then leaves. The operator learns this only afterwards, as "nothing was said for too long" (`apps/operator-ui/src/meetings/text.ts:47`).
  - Question for planner: which joiner signal says "I am receiving no speech from anyone but myself"? Which event tells the operator live, and what does the receptionist say in the room?
- **H4** — The plan assumes a joiner reliably reports "somebody joined", so the announcement can be repeated for late arrivals.
  - The Chrome Meet path infers this from a participant count read from an obfuscated class, `.uGOf1d` (`A/adapters/channel/meet-browser/meet-page.ts:344`, `google-meet.ts:46-50`).
  - If that element is missing nothing fires. The test fixes the count at 2 (`T/adapters/meet-browser-chrome-join.test.ts:66-73`).
  - The repeat is a generic re-announcement, rate-limited to one per 10 s (`A/meetings/behaviour/behaviour.ts:156-162`), not a greeting to the newcomer.
  - Live, a second account that joined without knocking was never greeted or engaged.
  - Draft location: plan line 255.
  - Question for planner: what is the scripted proof that every newcomer hears the announcement and is greeted? That includes one who joins without knocking, and one leaving while another joins in the same poll.
- **H5** — The plan says "Only `failed` with `unreachable` or `provider_error` lets the next joiner try" (plan §4.1, around line 130). It assumes such failures happen before the receptionist is inside.
  - In the Chrome Meet path, if the captions toggle is not found within 10 s **after admission** (`meet-page.ts:412-416`), the join becomes `failed/provider_error` (`google-meet.ts:167-168`).
  - The receptionist then leaves a meeting it was let into, and the runner tries the next configured joiner (`A/meetings/runner.ts:310-338`), for example the hosted bot service. That joiner knocks a second time.
  - Question for planner: should a failure after admission be a different result, one that never triggers fallback and is reported as "in, but deaf"?
- **H6** — The plan lists "the platform removed it" as a leave reason (plan line 261), and the contract has a `removed` signal (`A/contracts/meeting.ts:77`). The Chrome Meet path cannot produce it.
  - It emits `ended` whenever the "Leave call" button is not visible on one 200 ms poll (`google-meet.ts:41-45`).
  - It emits `lost` on any read error (`google-meet.ts:55-56`).
  - Why this matters: removal by the host, the call ending, an overlay covering the controls and a network drop all look alike. Kick recovery (PANT-2764) depends on telling them apart.
  - Question for planner: which recorded page states define removed, ended and lost, and what debounce applies?

## Unresolved tensions

- **U1** — The plan's join policy and Q2 say "joins by itself only for organisers you have listed" (plan lines 212, 237; `epic.yaml:64,77`). D50 says it joins every invitation it selects, whoever sent it. The code follows D50 (`A/settings/schema.ts:671`, default `anyone`), and the plan was never revised.
  - Draft location: plan §4.6–4.7; `epic.yaml:64`.
  - Tension: the plan's threat model, under which the organiser is only a claim, still argues for the old default.
  - Question for planner: amend the plan to D50 and record which safeguards replace the organiser allow-list: the daily cap, the link allow-list and the dial-in number policy.
- **U2** — `epic.yaml:17` and the deferred list (`epic.yaml:86`) say "Cardea never writes to a calendar". On `dev` it does:
  - PANT-2718 `booking.create` sends Google invites with Meet links (`A/adapters/calendar/google/secondary-calendar.ts:49,98-123`).
  - PANT-2686 books on per-receptionist secondary calendars.
  - Question for planner: rewrite the done-when and deferred list to what ships, and say which calendar writes are approval-required.
- **U3** — J3.87 says meeting chat is dropped (`stories/j3-meeting-screening.yaml:36,82-83`; plan line 260), and a test enforces it (`T/meetings/behaviour.chat.test.ts`; `T/adapters/meet-browser/untrusted.test.ts`). Planned D82 (PANT-2757) says chat is read as data.
  - Tension: whichever lands first breaks the other's test. The plan also never says whether chat from a guest who types instead of speaking becomes a turn.
  - Question for planner: does D82 replace J3.87 in this epic's record, and are chat lines turns, notes only, or both?
- **U4** — "Leaves when the conversation reached its outcome" (plan line 261) is phone screening behaviour.
  - Live, the receptionist said "Goodbye" in the middle of a meeting that went on, and kept asking the same name question.
  - Open PR #242 (PANT-2716, meeting stance) changes this, but only with a scripted model and fake media. There is no live run.
  - Question for planner: what does "outcome" mean in a meeting with several people, and which scripted live run proves that it neither says goodbye early nor repeats itself?
- **U5** — D38 says the other party cannot command the receptionist. D47 gives the operator takeover from the live view.
  - In a meeting the operator's own voice in the room is just another claimed participant.
  - Live, the operator asked it aloud to remove a duplicate participant. It has no such capability, did not say so, and went silent.
  - The plan has no host role and no participant list with actions. `apps/operator-ui/src/live/MeetingBar.tsx:186-218` offers only Open, "I am in it, leave" and Leave.
  - The plan also lets any participant make it leave (plan line 261), but gives it no fixed line for requests it cannot or must not carry out.
  - Question for planner: should host actions (admit, remove, mute) be confirmed live-view operations, as D47 allows? And what does the receptionist say, every time, to a spoken request it will not act on?

## Convention violations

- **C1** — Status drift. `epic.yaml:3` says `status: planned`, and all 14 `stories/j3-*.yaml` say `status: pending`. Yet the code has merged and `docs/handoff-epic-3.md` exists.
  - Convention: `.claude/rules/pantheon-ways-of-working.md` §1 (keep `.pHive/` updated as you go).
  - Question for planner: bring the statuses in line with what merged, and mark which acceptance criteria have only fake-based evidence.
- **C2** — The 13 Dec grill record reported `unresolved_count: 0` because the planner wrote its own answers ("The planner wrote the answers"). The 16 Dec live test then failed on behaviours that record called answered.
  - Convention: pantheon-ways-of-working §1 step 5 ("Absent evidence never counts as a pass").
  - Question for planner: from this round on, is a finding closed only by a test that runs, never by a written answer?
- **C3** — The only live run of the receptionist in Meet bypassed this epic.
  - The bridge called `talk.start` and `talk.say` directly, did its own speech, and hard-coded one pronunciation (scratch `bridge.mjs:14,61-77`).
  - So the meeting runner, `meeting.state` events, the meeting limits, the D51 recording notice and the operator's pronunciation setting were never exercised.
  - Convention: KICKOFF / CLAUDE.md "Recording is asked in the wizard and always announced" (D51); Hive loop step 5 (verify what actually runs).
  - Question for planner: should a rule say that live checks run `cardea meetings join` (repo code) only, with scratch bridges allowed only to script the *other* participant?

## Posture mismatches

- **P1** — D29 and the plan say: wrap an existing bot, write no browser automation (`epic.yaml:66`; plan line 169).
  - `dev` now carries about 430 lines of hand-written Meet DOM automation (`A/adapters/channel/meet-browser/meet-page.ts`). It keys on obfuscated class names (`.nMcdL`, `.NWpY1d`, `.ygicle`, `.uGOf1d`, `meet-page.ts:333-344`) and English-only button labels (`meet-page.ts:370-379`), and none of it has run against a recorded page.
  - It also launches Chrome through Playwright. The operator's standing rule lists Playwright among the drivers never to use with the real Google session.
  - Posture reference: D29; the S10 grill (`.pHive/epics/cardea-s10-live-meetings/epic.yaml:43-44`).
  - Question for planner: record the build-versus-reuse change in this plan, and name the proof that the Playwright launch passes Google's check. If it does not, the joiner must attach to the operator's real browser instead.
- **P2** — The contract is "frozen after the three pass one conformance suite" (D24; `epic.yaml:14`). The joiner abilities are only `can_wait`, `labels_speakers` and `reports_participants` (`A/adapters/channel/meet-browser/joiner.ts:297`).
  - Hosting, admitting, a named participant list, chat, breakout rooms and hearing health (PANT-2776, 2761, 2765, 2764) all need new abilities and signals.
  - Posture reference: D24, D17.
  - Question for planner: how is a frozen contract extended? A versioned ability set with its own conformance cases, or a reopened freeze?

## Notes

- None of the 18 findings is a code fix requested here; grill surfaces only. The work tickets proposed from this round are in the grill report returned to the caller.
- Signals that are not findings:
  - The camera canvas (PANT-2673) and per-receptionist names (PANT-2690) exist on `dev`. The 16 Dec "camera not found" came from the scratch path, not from them, but they have never run live either.
  - The live log held real names; none are copied here.

## Out of scope (this pass)

Grill does NOT propose solutions, score quality, gate work, or prioritize findings. Each finding ends with a question for the planner; the planner's job is to revise the draft (or document accepted deviations) before stories are written.
