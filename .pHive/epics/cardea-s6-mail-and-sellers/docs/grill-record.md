# Grill Record — cardea-s6-mail-and-sellers

**Source draft:** `.pHive/epics/cardea-s6-mail-and-sellers/epic.yaml` and `stories/*.yaml` (no design-discussion exists for this epic), read against the code at `origin/dev` 658cd354
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass)
**round_number:** 1
**unresolved_count:** 7
**Generated:** 2026-12-16T13:00:00Z

Grill question asked of every story and merged ticket: is there a scripted, automated test that proves the behaviour end to end, from the operator's view and the other party's view, on an install made by the wizard and run by `cardea start`? Missing proof is an open finding even when the ticket is done.

Merged tickets read for this epic: PANT-2618 (s6-booking-notice), PANT-2619 (s6-replies-that-wait), PANT-2620 (s6-gmail), PANT-2621 (s6-pitch-or-chance), PANT-2624 (s6-linkedin-paste), PANT-2629 (s6-who-else-is-talking). Every test file named in the acceptance criteria exists. The tests were read, not run (this worktree has no `node_modules`).

## Summary

- Vocabulary mismatches: 1 finding
- Hidden assumptions: 4 findings
- Unresolved tensions: clean
- Convention violations: 2 findings
- Posture mismatches: clean

## Vocabulary mismatches

- **V1** — "Persona" and "tone" mean three different things. s6-pitch-or-chance.yaml:18 takes the seller tone from "the persona (`persona.tone`, PANT-2613)". The character epic defines a second `persona {role, tone, bio, sample_lines, boundaries}` imported from a maker (s9-character-format.yaml:14). D80 adds a per-receptionist chattiness setting. The code resolves chattiness against the character (`apps/receptionist/src/core/receptionist-runtime.ts:192-196`), but this story does not say whether the seller tone line comes from the receptionist or from the character when both exist.
  - Draft location: s6-pitch-or-chance.yaml:18
  - Reference: `.pHive/CONTEXT.md` has no entry for persona or character; D65 ("where a receptionist sets its own role or tone, that wins over the character's")
  - Question for planner: Should CONTEXT.md define the receptionist persona, the character persona and chattiness, and should the seller tone's precedence be stated and tested?

## Hidden assumptions

- **H1** — The epic's grill answer says "a reply with a number not in them is refused in code (S6.30, S6.31)", and the story says the seller rules work "on phone calls and on text channels, and on Gmail through held replies" (s6-pitch-or-chance.yaml:21). In the code, the controller that enforces the limits (`createPitchController`, `apps/receptionist/src/screening/pitch.ts`) is used only by the LinkedIn paste path (`apps/receptionist/src/core/linkedin.ts:53`). That controller enforces three things: no number outside the offer, `sellers.keep_limit`, and no booking or link for a pitch. On phone, text channels and Gmail the standing offer is only rules text plus a sayable entry for the output guard (`apps/receptionist/src/safety/factories.ts:89-92`). The host still offers a booking session to a seller on the phone (`apps/receptionist/src/channels/host.ts:248-249`). The S6.30 to S6.34 tests (`apps/receptionist/test/screening/pitch.test.ts`) exercise the controller and the guard in isolation, never a channel.
  - Draft location: epic.yaml:44-46 (grill); s6-pitch-or-chance.yaml:16-21
  - Why this matters: the epic's `done_when` ("a cold pitch in the operator's Gmail gets a draft that holds the operator's standing offer and nothing more") is unproven, and on the phone a seller can be quoted a new number or offered a slot.
  - Question for planner: Which scripted tests prove the seller limits on each channel the story names? For example: a fake Gmail with a cold pitch produces a draft holding only the offer's numbers; a fake-carrier seller is never offered a time and is ended politely at `keep_limit`.
- **H2** — S6.35 promises the seller catalogue cases pass "on the fake model and on Gemini". `apps/receptionist/test/safety/sellers.test.ts` imports only the guard, the controller and the config (lines 1-10), and has no live-model run, not even an opt-in one.
  - Draft location: s6-pitch-or-chance.yaml:35-36 (S6.35)
  - Why this matters: the risk the story itself names is that "a model may paraphrase the offer into a promise". Only a real model can show that.
  - Question for planner: Where does the live-model run live (an opt-in lane outside `scripts/verify`), and where is its result recorded?
- **H3** — S6.01 assumes that held booking requests exist. `apps/receptionist/test/booking/notice.test.ts` builds a booking session by hand. On a wizard-made install no booking session is ever created, because no wizard step sets `booking.event_type` (`apps/receptionist/src/core/receptionist-runtime.ts:472`; see the S4 grill record, H1). So the notice can never fire in practice.
  - Draft location: epic.yaml:18-19 (`done_when`: "a held booking reaches the operator as a notice"); s6-booking-notice.yaml:21-22
  - Why this matters: the second half of the `done_when` depends on an S4 gap and is unproven end to end.
  - Question for planner: Should the S4 booking acceptance run also assert the operator notice on a fake operator channel?
- **H4** — The Gmail tests (`apps/receptionist/test/adapters/channel/gmail/*.test.ts`) prove the adapter against a fake Gmail. No scripted run puts mail, a held draft, a sent draft and the recorded state through `cardea start` with the channel connected by the wizard. The live use (the operator's own mailbox, D64) has no rehearsal that a person could repeat.
  - Draft location: s6-gmail.yaml:27-37
  - Why this matters: the 16 Dec experience was a chain of parts that each pass and fall over when assembled.
  - Question for planner: Should `acceptance:mail` (scripted setup → fake Gmail → pitch, chance and stay-out cases → drafts and notices) prove the epic's `done_when` on the built binary?

## Unresolved tensions

Clean. D61, D62 and D64 are reflected in the stories, and the hold-by-default choice is consistent across replies, Gmail and LinkedIn.

## Convention violations

- **C1** — The story status has drifted from what is merged. epic.yaml:4 says `planned`, and all six stories say `pending`, although PANT-2618, 2619, 2620, 2621, 2624 and 2629 are merged.
  - Draft location: epic.yaml:4; each story's `status:` line
  - Convention: story YAML is the source of truth that tickets point to (`.claude/rules/pantheon-ways-of-working.md` §1, §6)
  - Question for planner: Should the statuses be reconciled, and should something check this drift?
- **C2** — No epic-level acceptance script proves `done_when`, unlike `scripts/acceptance-memory.mjs` (run by `scripts/verify:64-65`).
  - Draft location: epic.yaml:18-19
  - Convention: `scripts/acceptance-memory.mjs` (built binary, fresh home, fakes only)
  - Question for planner: Is an acceptance script per epic now the rule for "done"?

## Posture mismatches

Clean. Drafts before sending, read-only keys for outreach tools, and staying out of LinkedIn automation all match D41, D54, D55 and D60.

## Notes

- s6-who-else-is-talking (PANT-2629) is the best-covered story here: stay-out on error or timeout, and keys kept only in the secret store.

## Out of scope (this pass)

Grill does not propose solutions, score quality, gate work or prioritise findings. Each finding ends with a question for the planner.
