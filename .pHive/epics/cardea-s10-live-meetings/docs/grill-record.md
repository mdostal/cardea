# Grill Record — cardea-s10-live-meetings

**Source draft:** `.pHive/epics/cardea-s10-live-meetings/epic.yaml` and `stories/s10-*.yaml`, grilled against the code on `dev` at `658cd354`, the merged PRs #221 (PANT-2686), #222 (PANT-2683), #224 (PANT-2685), #227 (PANT-2673), #228 (PANT-2690), #233 (PANT-2687) and #243 (PANT-2718), the open PRs #229 (PANT-2684), #242 (PANT-2716) and #247 (PANT-2719), and the 16 Dec live Google Meet test (scratch run, read only)
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass, focused by the 16 Dec live-test evidence)
**round_number:** 1
**unresolved_count:** 19
**Generated:** 2026-12-16T00:00:00Z

**Rule for this round.** A behaviour counts only when a scripted test proves it end to end. That means recorded or fixture Meet pages exercised in `scripts/verify`, plus a scripted live run with a second participant on a real browser. A headless or test browser is never used with the real Google session. A done ticket without that proof is an open finding.

Paths: `A` = `apps/receptionist/src`, `T` = `apps/receptionist/test`, `MB` = `A/adapters/channel/meet-browser`.

## Summary

- Vocabulary mismatches: 2 findings
- Hidden assumptions: 8 findings
- Unresolved tensions: 4 findings
- Convention violations: 3 findings
- Posture mismatches: 2 findings

## Vocabulary mismatches

- **V1** — "A real browser… succeeded on a live call" (`epic.yaml:44`, `stories/s10-meet-browser-join.yaml:13`) does not describe the browser this epic built.
  - What succeeded was a set of scratch page scripts injected into an already-open real browser tab.
  - What the epic built is a Chrome process launched by Playwright over `--remote-debugging-pipe` (`MB/chrome.ts:37-61`).
  - PR #222 says it outright: "S10.04 absent. No operator-assisted live call."
  - Draft location: `epic.yaml:43-44`; `stories/s10-meet-browser-join.yaml:13`.
  - Reference: the operator's standing rule. Real Chrome and the real session only; never container, headless, Playwright or test browsers for Meet.
  - Question for planner: which of the two is "the real browser" this epic stands on? Where is the evidence that the launched one passes Google's check?
- **V2** — S10.02 says "Given a fake Meet page harness" (`stories/s10-meet-browser-join.yaml:31`). The harness is not a page.
  - It is a fake Playwright locator API. Every locator is "visible" if its regex matches a fixed label list, and `.or()` returns itself (`T/adapters/meet-browser-chrome-join.test.ts:34-57`).
  - `snapshot` is stubbed to return two canned captions and a count of 2 (`:66-73`).
  - Draft location: `stories/s10-meet-browser-join.yaml:31`; the same harness backs S10.16 and S10.17 (`stories/s10-two-at-once.yaml:28-29`).
  - Question for planner: rename it to what it is, and add a real page harness (recorded Meet DOM) as a separate acceptance criterion.

## Hidden assumptions

- **H1** — The selectors are assumed to match Meet, and nothing has ever checked them.
  - Caption rows, speaker, text and participant count key on obfuscated classes `.nMcdL`, `.NWpY1d`, `.ygicle` and `.uGOf1d` (`MB/meet-page.ts:333-344`).
  - Buttons key on English labels (`MB/meet-page.ts:370-379`). `--lang=en-US` (`MB/chrome.ts:52`) may lose to the account's language.
  - No recorded Meet page exists anywhere under `T/`.
  - The story risk notes "selectors can shift; isolate… with clear failure diagnostics" (`stories/s10-meet-browser-join.yaml:44`), but no diagnostic fires when they stop matching.
  - Why this matters: when the selectors drift, the receptionist goes silently deaf and stops seeing who is present.
  - Question for planner: which recorded Meet pages, scrubbed of names (D60), are the reference for each selector? What fires when a selector finds nothing for N seconds?
- **H2** — The join assumes two button texts.
  - The join regex is anchored: `^(join now|ask to join)$` (`MB/meet-page.ts:372`).
  - Live, Meet offered "Join now without camera", and the scratch script waited forever on it.
  - In repo code the variant appears whenever the canvas camera is unavailable. In that case `getUserMedia` throws `NotFoundError` for video (`MB/meet-page.ts:266`), which is the "camera not found" state seen live.
  - "Continue without microphone and camera" and first-run "Got it" dialogs are not handled either.
  - Question for planner: list every join-screen variant to cover with a recorded page, and the action for each.
- **H3** — The microphone is assumed to be healthy once "Turn on microphone" has been clicked (`MB/meet-page.ts:378,403,411`).
  - Live, Meet showed "Microphone: Permission needed" before joining and "Microphone problem" after joining, until the mic was toggled by hand.
  - The repo installs its voice before page load (`MB/meet-page.ts:389`), which avoids the first scratch failure, but it has no check that Meet sees a working mic and no recovery.
  - Question for planner: what page state proves the mic is live? What is the recovery and its retry bound?
- **H4** — Captions are assumed to be one click away. The code waits 10 s for "Turn on captions" (`MB/meet-page.ts:412-416`).
  - Live, captions had to be turned on through the "Captions and translation" menu.
  - In repo code a missing toggle throws after admission. The result is `provider_error`, so the receptionist leaves a meeting it was let into (`MB/google-meet.ts:167-172`).
  - Live, even with captions on, the caption region showed only the receptionist's own line. The root cause of that deafness is unknown.
  - Question for planner: which recorded pages cover the captions menu? Which scripted live run shows another participant's speech arriving as a heard turn?
- **H5** — s10-meet-ears assumes "per-track WebRTC capture gives clean per-speaker audio" (`stories/s10-meet-ears.yaml:14,17`).
  - Open PR #229 builds on it. It taps each remote track (`remote-audio.ts:135`), names speakers from an obfuscated class (`.zWGUib`) and `data-is-speaking` (`remote-audio.ts:82,86`), and starts barge-in on about 43 ms of loud audio on any track.
  - Meet may send a small number of shared audio streams that switch between the loudest speakers rather than one per person. This is not verified here.
  - Why this matters: if Meet shares streams, the speaker labels are wrong and anyone's cough interrupts the reply. One paid recognition stream per track also runs all meeting.
  - Question for planner: what scripted live run with three or more speakers measures attribution? What is the barge-in rule when the receptionist is only answering when addressed?
- **H6** — The echo guard assumes the captioned text matches the text sent to speech, word for word, for four or more words (`MB/speech.ts:23-50`).
  - Pronunciation hints are applied before `media.speak` (`A/meetings/text-session.ts:63-64,109`). Any line with a respelled name therefore never matches its own caption.
  - Own speech is otherwise dropped only when the caption speaker reads "You" (`MB/meet-page.ts:355`). Live, the operator reported hearing an echo.
  - Question for planner: which recorded page and scripted run prove that the receptionist never answers its own captioned words, with pronunciation hints on?
- **H7** — The meeting is assumed to be over whenever "Leave call" is not visible on one 200 ms poll (`MB/google-meet.ts:41-45`). Any read error is assumed to mean `lost` (`:55-56`).
  - Overlays, panels, a "Microphone problem" dialog, removal by the host and the call ending all look the same.
  - The contract's `removed` signal (`A/contracts/meeting.ts:77`) is never emitted on this path.
  - Question for planner: which recorded page states define removed, ended and lost, and what debounce applies? This blocks PANT-2764.
- **H8** — s10-calendar-plus-tags (PANT-2686, merged in #221) assumes the install has the shared concierge calendar grant.
  - On 16 Dec the install had no calendar adapter. The receptionist could neither invite itself nor send a meeting link, and nothing in `doctor` or the wizard said so before the call.
  - Plus-tag routing (`A/adapters/calendar/google/plus-tags.ts`) has fake-only tests. There is no live run in which an invitation sent to a plus address makes the receptionist join.
  - Question for planner: which scripted live run proves invite → route → join for two plus tags? What tells the operator ahead of time that meetings cannot be self-scheduled?

## Unresolved tensions

- **U1** — The epic's launcher (Playwright `launchPersistentContext` on `google-chrome-stable`, `MB/chrome.ts:57-61`) and the operator's standing rule (never Playwright or test browsers for Meet) are both in force.
  - The S10.01 test checks only the flag list (`T/adapters/meet-browser-chrome-launch.test.ts`), never whether Google admits the browser.
  - Draft location: `stories/s10-meet-browser-join.yaml:16-19`.
  - Tension: the story's design either passes Google's bot check or it does not, and nobody has looked.
  - Question for planner: run the launched browser once, by the operator, against a real meeting, as the first step of the live acceptance. If Google refuses it, does the joiner switch to attaching to the operator's own browser (an extension or the bridge pattern), and does that change D27's control surfaces?
- **U2** — The live acceptance criteria S10.04, S10.08 and S10.18 say "recorded in PR".
  - PR #222 and PR #233 merged with them marked absent ("no google-chrome-stable on PATH"; "headless runtime container").
  - PR #229 and #242 are heading the same way: S10.08 shows 0 of 10 turns, and PANT-2716 says its live run is "still to come".
  - Draft location: `stories/s10-meet-browser-join.yaml:28,33`; `stories/s10-meet-ears.yaml:31`; `stories/s10-two-at-once.yaml:30`.
  - Tension: the story says the live check comes "after code review"; the lane merges on review alone.
  - Question for planner: can a story with a live AC merge with that AC open? If so, where is the open item tracked so it is not lost, as it was here?
- **U3** — D79 room sound (open PR #247) puts a looping bed under the voice from the moment of joining (`google-meet.ts:176-184` in the PR).
  - This sits against Meet's noise suppression, which may cut the bed out, and against Meet's "is speaking" indicator, which may show the receptionist as always talking.
  - It also conflicts with the per-speaker ears (PR #229). The two PRs conflict in `descriptor.ts`, `google-meet.ts` and `meet-page.ts`, and both claim the 6th argument of `googleMeet()`.
  - The takeover pause listens per receptionist `scopeId`, not per meeting (`main.ts:1001-1004` in #247).
  - Question for planner: which merges first? Which recorded live run proves the bed is heard, stays under the voice, and stops on that meeting's takeover only?
- **U4** — D67 still says "joinly draws… on the bot's virtual camera", while S10 replaced joinly for Meet. The camera now comes from a canvas in the Chrome page (PANT-2673, `MB/meet-page.ts:88-247`).
  - Live, Meet showed "camera not found" and no picture. That was the scratch path, but the repo canvas has never been seen in a real meeting either.
  - Question for planner: amend D67's wording. Which recorded live run shows the character tile with the name banner (D69)?

## Convention violations

- **C1** — Status drift. The stories' statuses do not match what merged.

  | Story | Story status | What happened |
  |---|---|---|
  | `stories/s10-meet-browser-join.yaml:4` | `in_review` | merged in #222 |
  | `s10-name-pronunciation` | `pending` | merged in #224 |
  | `s10-calendar-plus-tags` | `pending` | merged in #221 |
  | `s10-two-at-once` | `pending` | merged in #233 |

  - `epic.yaml:3` says `status: planned`.
  - Convention: `.claude/rules/pantheon-ways-of-working.md` §1 step 3.
  - Question for planner: set each to what merged, with the open live ACs named.
- **C2** — The epic's decision list (`epic.yaml:8-20`) leaves out D50, D51, D67, D69, D79 and D80, though stories and follow-up PRs implement them: names, camera, recording notice, room sound and meeting stance.
  - D51 is the one that is never a setting: whoever is recorded is always told. Nothing in S10 tests that the notice is spoken in a real Meet.
  - Convention: decisions are cited where they apply (CONTEXT.md, Conventions).
  - Question for planner: add them, and add a D51 check to the live acceptance.
- **C3** — s10-two-at-once (PANT-2687, merged) claims "independent audio paths" (S10.16, `stories/s10-two-at-once.yaml:28`).
  - The test asserts this on the fake locator page. There is no audio device or sink to isolate, and the live run S10.18 is absent.
  - The story's own risk (`:40`, PipeWire sink contention) is untested.
  - Convention: pantheon-ways-of-working §1 step 5 ("Absent evidence never counts as a pass").
  - Question for planner: reopen S10.16 and S10.18 until a scripted live run with two meetings records per-bot audio, CPU and memory.

## Posture mismatches

- **P1** — The epic covers only joining someone else's meeting as a guest.
  - The 16 Dec test, the operator's real use, had the receptionist host the room. Doing that needed admit by name from "N guests waiting", a guard against click floods, and a greeting for each newcomer, including one who joins without knocking.
  - It also showed the operator wanting host actions such as removing a duplicate participant.
  - None of this is in scope or deferred (`epic.yaml:51-54`). PANT-2776 now covers part of it outside any epic.
  - Posture reference: D35 (meetings is a headline capability); D47 (operator takeover in the live view); D38 (participants cannot command it).
  - Question for planner: does hosting belong in this epic or in a new one, and where do host actions live? A spoken request should never be enough; they should be confirmed live-view operations.
- **P2** — A deaf receptionist emits nothing.
  - No meeting event reports hearing health. Only `meeting.state` exists, and it carries no hearing reason (`A/events/types.ts:381-450`).
  - PR #242's "can't hear anyone" line is said in the room only, and does not tell lost captions from a quiet room.
  - Posture reference: CONTEXT.md conventions ("A failed check degrades to hold, never to a silent drop"); D47 (the operator watches live).
  - Question for planner: which event and live-view banner tell the operator, within a bounded time, that the receptionist hears nobody but itself?

## Notes

- Two signals that are not findings:
  - The repo's voice is installed before the page script runs (`MB/meet-page.ts:389`). The 16 Dec "page loaded before the mic override" failure belonged to the scratch scripts. Reproduce each live failure against repo code before fixing it.
  - The live bridge hard-coded a pronunciation instead of using PANT-2685's setting. That shows the setting was never exercised live.
- Two meetings at once as a guest on one account is also unproven live (S10.18).

## Out of scope (this pass)

Grill does NOT propose solutions, score quality, gate work, or prioritize findings. Each finding ends with a question for the planner; the planner's job is to revise the draft (or document accepted deviations) before stories are written.
