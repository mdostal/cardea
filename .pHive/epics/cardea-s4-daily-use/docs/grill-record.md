# Grill Record — cardea-s4-daily-use

**Source draft:** `.pHive/epics/cardea-s4-daily-use/epic.yaml` and `stories/*.yaml` (no design-discussion exists for this epic), read against the code at `origin/dev` 658cd354
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass)
**round_number:** 1
**unresolved_count:** 14
**Generated:** 2026-12-16T13:00:00Z

Grill question asked of every story and merged ticket: is there a scripted, automated test that proves the behaviour end to end, from the operator's view and the caller's view, on an install made by the wizard and run by `cardea start`? Missing proof is an open finding even when the ticket is done. The trigger was the 16 Dec live test: the path the operator used ran through out-of-repo scratch scripts and fell over, and the receptionist could not send a meeting link or a calendar invite because the install had no calendar or booking adapter configured.

Merged tickets read for this epic: PANT-2546 (d4-calendar-calcom), PANT-2547 (d4-calendar-calendly), PANT-2588 (d4-booking-contract), PANT-2589 (d4-booking-calendly), PANT-2572 (d4-meeting-defaults), PANT-2573 (d4-recording-in-the-wizard), PANT-2590 (d4-linkedin-gmail-study), and three with no story file here: PANT-2601 (booking times and UI), PANT-2718 (booking create and invites), PANT-2727 (one-use booking link).

Every acceptance-criterion test file named in the stories exists. The tests were read, not run: this worktree has no `node_modules`, and `scripts/verify` was out of scope for this pass.

## Summary

- Vocabulary mismatches: 1 finding
- Hidden assumptions: 8 findings
- Unresolved tensions: 2 findings
- Convention violations: 2 findings
- Posture mismatches: 1 finding

## Vocabulary mismatches

- **V1** — "Book", "request", "link" and "invite" are used as if they were one thing. The epic's `done_when` (epic.yaml:9-13) promises that it "offers real free times ... and books one or holds it". The operator's live expectation was "send a meeting link or a calendar invite". Two merged tickets with no story file in this epic added both behaviours: PANT-2718 (`booking.create`, `booking.meet_link`, "Google sends invites with Meet") and PANT-2727 (`send_link`, a one-use link sent to a read-back address). The epic never says which of these a caller can get, on which channel, or which counts as "booked".
  - Draft location: epic.yaml:9-13; d4-booking-contract.yaml:86 (`link({eventType})` is listed in the contract but no caller-facing behaviour uses it)
  - Reference: `.pHive/CONTEXT.md` ("Single-use token / private link", "Invite token"); `apps/receptionist/src/booking/session.ts:125`
  - Question for planner: Should the epic define held request, booking, one-use link and calendar invite as four separate outcomes, each with its own channel coverage and its own end-to-end test?

## Hidden assumptions

- **H1** — The draft assumes that a receptionist set up with a Cal.com or Calendly booking adapter will book. On a wizard-made install it never does:
  - The booking adapter's wizard step asks only for the key (`apps/receptionist/src/adapters/booking/calcom/descriptor.ts:21-54`, and the same pattern in calendly).
  - Nothing in the wizard sets `booking.event_type`.
  - The runtime returns no booking session when `event_type` is unset (`apps/receptionist/src/core/receptionist-runtime.ts:472`).
  - `settings show` still reports `booking.mode: hold`, because hold is the default (`apps/receptionist/src/settings/schema.ts:723`).
  - The adapter's doctor says "ok: the API key is set" (`calcom/descriptor.ts:79`).
  - The 16 Dec install had no calendar or booking adapter at all, and neither the wizard review nor `cardea doctor` said that the receptionist could not book, although D19 makes calendar integration part of the basic level.
  - Draft location: epic.yaml:9-13 (`done_when`); d4-booking-contract.yaml:90 ("Also the event type ... a daily limit")
  - Why this matters: the epic's central promise fails silently on the first real install, and no test can catch it, because no test starts from the wizard.
  - Question for planner: What is the scripted proof that a caller can book? For example: scripted setup against a fake Cal.com → `cardea start` → a fake-carrier caller asks for a time → a held request appears in `booking list`, the API, MCP and the UI → `booking approve` books exactly once at the fake provider.
- **H2** — The draft assumes that an operator can name an event type. `booking.event_type` is a free string of 1 to 128 characters (`apps/receptionist/src/settings/service.ts:735-743`). For Calendly it is a full URI. Both adapters implement `eventTypes()`, but no wizard step or operation lists them. D4.21's `checkEventType` (`apps/receptionist/src/adapters/booking/calendly/adapter.ts:227`) refuses paid event types and required questions, but only its own test calls it (`apps/receptionist/test/adapters/booking/calendly.setup.test.ts:30`). Nothing in setup calls it, so "refused in setup" is unproven.
  - Draft location: d4-booking-calendly.yaml:49, :60-61 (D4.21)
  - Why this matters: a paid event type or one with a required question is first found out on a live call, which is exactly what the story set out to prevent.
  - Question for planner: Should the wizard list the account's event types and run the setup check on the chosen one, with a scripted-setup test that refuses a paid type?
- **H3** — The booking acceptance tests assemble the session by hand. D4.14 to D4.17 build `createBookingSession` and `createConversation` directly (`apps/receptionist/test/booking/on-a-call.test.ts:69-95`), with the settings, adapter and confirmed email passed in. They never go through the composition root (`apps/receptionist/src/core/receptionist-runtime.ts:468-495`). The runtime's own guards are therefore untested: no session in meetings, no session without `event_type`, offer errors swallowed, and `linkSender` never passed (H4). D4.27 ("the first call says it is recorded") is assembled from parts in the same way (`apps/receptionist/test/wizard/recording-question.test.ts:52-97`) rather than through wizard → start → call.
  - Draft location: d4-booking-contract.yaml:102-110; d4-recording-in-the-wizard.yaml:349-350
  - Why this matters: every unit passes while the assembled product does not book.
  - Question for planner: Which acceptance criteria must be proven through `fakeInstall` (`apps/receptionist/test/support/fake-providers.js`, already used by `test/wizard-e2e/full-call.test.ts`) instead of through hand-built parts?
- **H4** — The ticket PANT-2727 assumes that the one-use booking link reaches callers. The session supports it (`apps/receptionist/src/booking/session.ts:125`, `:389`), but the runtime never passes a `linkSender` (`apps/receptionist/src/core/receptionist-runtime.ts:482-490`), so `linkOffered` is always false on a running install. Only `apps/receptionist/test/booking/send-link.test.ts:88` injects one.
  - Draft location: no story file (ticket PANT-2727 only)
  - Why this matters: this is the "could not send a meeting link" failure from the live test, closed as done.
  - Question for planner: Where is the link sent from (which mail or message identity), and what scripted call proves that one link reaches the read-back address?
- **H5** — PANT-2718 and PANT-2686 assume that Google can send calendar invites with a Meet link. `createGoogleSecondaryBookingAdapter` (`apps/receptionist/src/adapters/calendar/google/secondary-calendar.ts:253`) is only re-exported. `ADAPTERS` registers just two booking adapters, `booking.calcom` and `booking.calendly` (`apps/receptionist/src/adapters/index.ts:110-111`), so no install can choose it.
  - Draft location: epic.yaml:27-32 (deferred list); D49 keeps Google "as built"
  - Why this matters: the shared concierge account is the operator's chosen identity for meetings, but it cannot send an invite from an install.
  - Question for planner: Is `booking.google` part of daily use, and if so, which scripted test shows that an approved request creates an invite with a Meet link on a fake Google?
- **H6** — The draft assumes that offered times arrive. `session.refreshOffers(...).catch(() => {})` (`apps/receptionist/src/core/receptionist-runtime.ts:493`) swallows a refused key, a provider outage or a timeout. The caller is simply never offered times, and nothing reaches the event stream, the operator UI or the doctor. CONTEXT.md's convention says the opposite: "A failed check degrades to hold, never to a silent drop."
  - Draft location: d4-booking-contract.yaml:89
  - Why this matters: booking can be dead for days without anyone knowing.
  - Question for planner: What event or doctor finding does a failed offer refresh produce, and what test with a failing fake provider proves it?
- **H7** — The draft assumes a sensible time zone. `booking.time_zone` defaults to `UTC` (`apps/receptionist/src/settings/schema.ts:728`) and the wizard never asks for it. The live run set it by hand in a scratch stand-up script.
  - Draft location: d4-booking-contract.yaml:91 ("otherwise in the operator's and said so")
  - Why this matters: callers hear times in UTC described as "the operator's time zone".
  - Question for planner: Should the wizard ask for the time zone (suggesting the machine's own), and should a scripted call assert the spoken time?
- **H8** — D4.24 (it still answers truthfully when sincerely asked whether it is a person) is proven by a string in the rules text (`apps/receptionist/test/meetings/opening-line.test.ts:143-157`). No scripted conversation sets a human-sounding opening line, has the other party sincerely ask, and checks the reply. No output-guard backstop exists either: no guard rule rejects a reply that claims to be human.
  - Draft location: d4-meeting-defaults.yaml:303-304 (D4.24)
  - Why this matters: D52 removed the up-front disclosure on the strength of this rule. If the model drifts, nothing catches it.
  - Question for planner: Should this become a catalogue case run on the fake model and on the live model lane, with the operator's opening line and an imported character persona both present?

## Unresolved tensions

- **U1** — Booking is switched off in every meeting (`apps/receptionist/src/core/receptionist-runtime.ts:469`, "Nobody in a meeting is vouched for, and several may speak"). D50, however, has a new receptionist join meetings from anyone. The operator's live expectation was that, in a meeting, it would send a link or an invite. d4-booking-contract.yaml:83 says "on a call or in a chat" and never says that meetings are excluded or what the receptionist says when someone in a meeting asks to book.
  - Draft location: d4-booking-contract.yaml:83, :89; d4-meeting-defaults.yaml:288
  - Tension: meeting safety (several unvetted speakers) against the operator's expectation that the meeting receptionist books.
  - Question for planner: Is booking in a meeting off, held-only or link-only, is that a setting (D56), and what fixed line does a meeting participant hear?
- **U2** — Operator question Q1 (book at once or wait) is still "Decided: pending" (epic.yaml:26), but D61 (locked 2026-12-15) decided it: hold first, then the operator switches to book in the terminal.
  - Draft location: epic.yaml:25-26
  - Tension: the epic and the decision log disagree.
  - Question for planner: Should epic.yaml cite D61 and close Q1?

## Convention violations

- **C1** — The story status has drifted from what is merged. epic.yaml:3 says `in_progress`. d4-booking-contract, d4-booking-calendly, d4-meeting-defaults, d4-recording-in-the-wizard and d4-linkedin-gmail-study all say `pending`, although PANT-2588, 2589, 2572, 2573 and 2590 are merged. PANT-2601, PANT-2718 and PANT-2727 added behaviour (booking UI, create and reschedule, invites, the one-use link) with no story file, no acceptance criteria and no `done_when`.
  - Draft location: epic.yaml:3; each story's `status:` line
  - Convention: story YAML is the source of truth that tickets point to (Hive loop, `.claude/rules/pantheon-ways-of-working.md` §1)
  - Question for planner: Should the story files be reconciled with the merged tickets, and should story files be added for the three unplanned tickets?
- **C2** — No epic-level acceptance script proves `done_when`. The memory-and-rules epic set the pattern with `scripts/acceptance-memory.mjs`: the built binary on a fresh home, with fakes only, run by `scripts/verify:64-65`. This epic has nothing like it.
  - Draft location: epic.yaml:9-13
  - Convention: `scripts/acceptance-memory.mjs` header ("proves the `done_when` of the memory and rules epic on a fresh instance home")
  - Question for planner: Should `acceptance:daily-use` (wizard → start → scripted caller books, held, approved; scripted meeting join with the operator's opening line and the recording notice) be added to `scripts/verify`?

## Posture mismatches

- **P1** — D45 and D16 say providers are set up in the wizard. Here the wizard takes the booking key, and everything else that makes booking work is done by hand with `cardea settings set`: event type, time zone and mode (and display name and opening line, which the live run also set from a scratch script). The live stand-up needed a hand-written script for steps the wizard should own.
  - Draft location: d4-booking-contract.yaml:90; d4-calendar-calcom.yaml:146
  - Posture reference: `docs/deep-dive/02-decisions-and-open-questions.md` D16, D45, D75 (integrations is one of the four wizard choices)
  - Question for planner: Should the integrations choice of the wizard end with a working booking setup, or with a review line that says plainly "booking is off: no event type"?

## Notes

- The calendar adapters (PANT-2546, PANT-2547) are well covered at the adapter level: conformance, paging, mapping, limits and secret markers. The gap is in what connects them to a call, not in the adapters themselves.
- `test/wizard-e2e/full-call.test.ts` already proves forward and message end to end through scripted setup, `cardea start` and a fake carrier. Booking, the link and the invite have no case in it.

## Out of scope (this pass)

Grill does not propose solutions, score quality, gate work or prioritise findings. Each finding ends with a question for the planner.
