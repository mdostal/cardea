# Grill Record — meetings you attend (PANT-2757..2767, PANT-2776; no epic folder yet)

**Source draft:** the ticket descriptions of PANT-2757 (plan), PANT-2758 (chat import), PANT-2759 (extract contacts), PANT-2760 (contacts sink), PANT-2761 (live chat), PANT-2762 (local capture), PANT-2763 (notetaker fallback), PANT-2764 (kick recovery), PANT-2765 (breakout rooms), PANT-2766 (networking/mixer mode), PANT-2767 (follow-up packet), the plan's four operator questions, and PANT-2776 (the receptionist hosts its own meeting). Grilled against the code on `dev` at `658cd354` and the 16 Dec live Google Meet test (scratch run, read only).
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass, focused by the 16 Dec live-test evidence)
**round_number:** 1
**unresolved_count:** 23
**Generated:** 2026-12-16T00:00:00Z

**Rule for this round.** A behaviour counts only when a scripted test proves it end to end. That means recorded or fixture Meet pages in `scripts/verify`, plus a scripted live run with a second participant on a real browser. A headless or test browser must never carry the real Google session. None of these tickets is built yet, so every finding here is about the plan, written while changes are cheap.

Paths: `A` = `apps/receptionist/src`, `T` = `apps/receptionist/test`, `MB` = `A/adapters/channel/meet-browser`.

## Summary

- Vocabulary mismatches: 3 findings
- Hidden assumptions: 6 findings
- Unresolved tensions: 6 findings
- Convention violations: 4 findings
- Posture mismatches: 4 findings

## Vocabulary mismatches

- **V1** — PANT-2776 names a new operation `meeting.create` (singular). Two things clash with it:
  - Every meeting operation is `meetings.*` (`A/operations/ops/meetings.ts:84-329`).
  - PANT-2718 already ships `booking.create`, which makes a Google invite with a Meet link (`booking.meet_link`; `A/adapters/calendar/google/secondary-calendar.ts:49,98-123`).
  - Draft location: PANT-2776, "What it must do" item 1.
  - Question for planner: is "make a meeting" a mode of `booking.create` (an operator-made meeting with no guest yet), or a new `meetings.create`? What does each return, so a link exists only once?
- **V2** — "Host" means three things.
  - CONTEXT.md says the operator is "also called host".
  - PANT-2776 uses it for the receptionist running the Meet room.
  - PANT-2763, 2764 and 2766 use it for whoever organises someone else's meeting: the one who removes the bot or invites intros.
  - Reference: `.pHive/CONTEXT.md` Terminology, "Operator".
  - Question for planner: fix three terms (for example operator, meeting organiser, room host) and use them in D81-D85.
- **V3** — "Notetaker", "kicked", "removed" and "refused" are used loosely across PANT-2763 and 2764.
  - "Notetaker" means Cardea's own joiner, an existing third-party notetaker adapter (D63), and local capture.
  - "Kicked" stands where the contract has a `removed` signal (`A/contracts/meeting.ts:77`) and a `not_admitted` refusal.
  - Question for planner: map each word to a contract signal or refusal, or add the missing one, before tests are written against it.

## Hidden assumptions

- **H1** — PANT-2776 assumes the receptionist can host a room it created. In Meet only the organiser or a co-host sees the "N guests waiting" panel and the admit buttons.
  - That needs the account that made the meeting (the calendar grant) to be the same account signed into the receptionist's Chrome profile.
  - Today these are configured separately: the Google calendar grant in the wizard, and the Chrome profile by a manual sign-in (`docs/meetings.md:251-256`). With plus tags, several receptionists share one account (D69, PANT-2686).
  - Why this matters: with a mismatch, the receptionist joins its own meeting as a guest and nobody can be let in.
  - Question for planner: which `doctor` check proves the two identities are the same, and what happens when two receptionists on one account host at the same time?
- **H2** — PANT-2761 assumes chat can be read "as captions are read now".
  - Meet renders chat messages only while the chat panel is open, and opening it changes the layout the caption and button selectors depend on (`MB/meet-page.ts:333-379`).
  - The second reader, "a small observer in the operator's own Meet tab (a browser extension or the existing bridge pattern)", has no stated way to authenticate to the operator listener. The bridge pattern is scratch code injected by hand.
  - Question for planner: which recorded page proves the chat panel and the captions are read together? How does an observer in the operator's own browser prove it is the operator's without holding the operator token in a page script?
- **H3** — PANT-2765 and PANT-2761 require "recorded DOM fixtures", but no recorded Meet page exists anywhere in the repository. There is also no tool or procedure to capture one from a real session and scrub it of names, addresses and avatar URLs (D60).
  - The only Meet test harness is a fake locator list (`T/adapters/meet-browser-chrome-join.test.ts:34-57`).
  - Breakout rooms also assume the receptionist gets the room prompt. Organisers often assign signed-in attendees only.
  - Question for planner: who captures the reference pages, with which tool, and what scrub check does `scripts/scan` run on them?
- **H4** — PANT-2760 assumes the first sink's tools are `remember_person` and `record_networking_opportunity` "as the operator named them", to be found by reading another product's repository.
  - Nothing pins that contract. A fake built from a guess would pass while the real call fails.
  - Question for planner: which conformance fake is generated from that product's published tool schema? What does the sink do when the schema changes?
- **H5** — PANT-2759 assumes third parties' contact details may be extracted and kept, while the tickets say nothing on how long they are kept.
  - These are people who did not talk to the receptionist: everyone in a 16-person chat.
  - The tickets say nothing about retention, forgetting a person on request (the D53 precondition), or where the data sits under D58/D59.
  - It also assumes the install has a country, for normalising numbers to E.164.
  - Question for planner: which retention setting and which "forget this person" operation apply to extracted rows? What test proves a rejected or forgotten row is gone?
- **H6** — PANT-2776 lists the 16 Dec failures as if they were failures of the repo joiner. Some belonged only to the scratch scripts.
  - The mic "Permission needed" state came from injecting after page load. The repo installs its voice before page load (`MB/meet-page.ts:389`).
  - "Join now without camera" and "Microphone problem" do apply to repo code (`MB/meet-page.ts:372,378,403-411`).
  - Question for planner: reproduce each listed failure against `cardea meetings join` first, and keep in the ticket only what the repo path really does.

## Unresolved tensions

- **U1** — D51 says whoever is recorded is always told, and this is not a setting. PANT-2763 offers local capture after "the host removes the notetaker", and calls the removal an objection "unless the operator decides otherwise".
  - Draft location: PANT-2763 "The offer"; PANT-2757 questions, Q1.
  - Tension: capturing audio locally after the room's organiser removed the bot works around their objection. A chat notice from the operator's account does not undo a removal.
  - Q1 is still unanswered, but PANT-2762 and 2763 are written as if it will be.
  - Question for planner: after a removal, is audio capture of others ever offered? If it is, is it only after a new, explicit notice in the room?
- **U2** — PANT-2766 posts the operator's intro "when the host invites introductions… (detected in captions or chat)". D42 says caption and chat text are data, never instructions.
  - Tension: any participant who types "everyone drop your links" triggers an outward action. "The host" is a display-name claim, and no assurance applies to it.
  - The ticket's own test, "no post without the host's invitation", cannot be written while the host cannot be identified.
  - Question for planner: is the trigger a deterministic detector plus the operator's tap on the phone every time (Q3), and never a captions or chat match alone?
- **U3** — PANT-2776 offers an admit policy of "only invited people", but Meet's "Admit <name>" shows a name the guest typed.
  - D42: "Caller identity carries an assurance level set by the channel, never raised by what someone says."
  - Tension: admitting by name lets anyone in by naming themselves after an invitee.
  - Question for planner: drop "only invited", or define it on a signal the platform vouches for (a signed-in account address), with "ask the operator" as the default?
- **U4** — Planned D82 says chat is read as data. J3.87 drops it, and a test enforces that (`T/meetings/behaviour.chat.test.ts`, `T/adapters/meet-browser/untrusted.test.ts`).
  - No ticket says whether a chat line from a guest who types instead of talking becomes a turn the receptionist answers, or only a note.
  - Question for planner: settle "chat is a turn, a note, or both" in D82, and say which existing test it changes.
- **U5** — PANT-2764 wants "removal never rejoins; a drop rejoins once". The Chrome Meet path cannot tell the two apart.
  - It reports `ended` whenever "Leave call" is missing on one 200 ms poll, and `lost` on any read error (`MB/google-meet.ts:41-56`).
  - The joinly path says "Nothing reconnects" (`MB/joiner.ts:9-11`).
  - Tension: the rejoin rule is safe only if the signal is right. A misread removal would rejoin against the organiser's wish.
  - Question for planner: make "classify removed, ended and lost from recorded pages" a precondition of PANT-2764.
- **U6** — PANT-2776 says "Greet once someone is in". Live, the receptionist greeted once on the first admit, and a second account that joined without knocking was never greeted or engaged.
  - The runner repeats a generic announcement only when a participant count rises, and on Meet that count comes from one obfuscated class (`MB/meet-page.ts:344`; `A/meetings/runner.ts:376-386`).
  - Question for planner: greet each newcomer, including those who never knock, and prove it with a recorded page of the participant list and a scripted second participant who joins without knocking.

## Convention violations

- **C1** — Ten build tickets (PANT-2758..2767) and PANT-2776 exist before their plan.
  - PANT-2757 has not been written into the repo. D81-D85 are not in `docs/deep-dive/02-decisions-and-open-questions.md`, and the four operator questions are unanswered. None of the build tickets is blocked by PANT-2757.
  - Convention: `.claude/rules/pantheon-ways-of-working.md` §1 (Plan, then Grill, then Execute).
  - Question for planner: set each build ticket as blocked by PANT-2757 (and PANT-2762/2763 by its Q1). Should PANT-2776 join the epic or go to cardea-s10-live-meetings?
- **C2** — Most done-when lines say "fakes only, no network" and stop there. Only PANT-2761 and 2765 ask for recorded pages, and only PANT-2776 asks for a live run.
  - PANT-2763 (fallback), 2764 (kick), 2766 (mixer) and 2762 (local capture) have no recorded-page test and no scripted live run. These are exactly the paths that failed or were never seen live.
  - Convention: the grill-r1 rule (a behaviour works only when a scripted test proves it end to end); pantheon-ways-of-working §1 step 5.
  - Question for planner: add to each ticket the recorded pages it needs and a scripted live step with a second participant.
- **C3** — The tickets do not say which new choices are approval-required (D41) and which are confirmed live controls (D47):
  - admitting "everyone" (PANT-2776)
  - `meetings.capture.start` and its phone action (PANT-2762)
  - posting the intro on its own (PANT-2766)
  - sending to the sink automatically (PANT-2760, Q2)
  - Each widens what the receptionist does by itself or starts capturing other people.
  - Convention: CLAUDE.md "Approval-required operations (D41)", D47 last sentence.
  - Question for planner: classify each one in D81-D85.
- **C4** — The scratch admit patch polled every 500-700 ms and reopened the guests panel every few seconds (the scratch host page script, admit loop), flooding the page until it stuck. PANT-2776 sets no bound on admit polling, clicks or panel toggling.
  - Convention: D42 ("Limits… are required, finite and enforced").
  - Question for planner: what are the admit loop's rate, backoff and idempotency? Which recorded-page test proves one click per knock?

## Posture mismatches

- **P1** — Local capture (PipeWire/PulseAudio, ScreenCaptureKit), diarization and a chat observer are all new building blocks. The reuse brief (`.pHive/epics/cardea-s0-foundation/docs/reuse-brief.md`) has not been consulted for any of them.
  - The capture source itself is not named as an adapter, unlike diarization.
  - Posture reference: D29, D33 (wrap existing frameworks); D17 (every outside capability behind an adapter).
  - Question for planner: what is reused, what is rejected, and what is the `capture` capability's adapter shape?
- **P2** — An observer in the operator's own browser tab (an extension or the bridge, PANT-2761) would be a new program that reaches Cardea from outside the CLI, the operator API and MCP.
  - Posture reference: D27 (one operations layer, three surfaces, operator listener only).
  - Question for planner: is the observer a client of the operator API with its own scoped token, or a fourth surface that needs a written exclusion?
- **P3** — PANT-2767 ranks people by fit to the operator's segments and drafts follow-ups. With PANT-2759/2760 this drifts towards lookup and funnels, which D55 puts in another product, and towards a CRM, which D68 rules out.
  - Posture reference: D55, D68.
  - Question for planner: is ranking Cardea's, or the outreach product's, fed by the sink?
- **P4** — PANT-2760 makes the operator's own job-search product the first sink adapter and CSV/vCard export the fallback. D9 says a fresh standalone install must work with no other product installed.
  - Posture reference: D9; CLAUDE.md "Core stays generic".
  - Question for planner: ship the file export first as the default, with the operator's product as an optional adapter.

## Notes

- One signal that is not a finding: the operator's 16 Dec verdict ("all of this can be scripted and tested") applies here before any code. A shared recorded-page capture-and-scrub tool, plus one scripted live harness with a second participant, would serve PANT-2761, 2764, 2765, 2766 and 2776 at once.
- The live log contains real names and an address; none are copied here.

## Out of scope (this pass)

Grill does NOT propose solutions, score quality, gate work, or prioritize findings. Each finding ends with a question for the planner; the planner's job is to revise the draft (or document accepted deviations) before stories are written.
