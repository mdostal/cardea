# Grill Record — cardea-s7-call-quality

**Source draft:** `.pHive/epics/cardea-s7-call-quality/epic.yaml` and `stories/*.yaml` (no design-discussion exists for this epic), read against the code at `origin/dev` 658cd354
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass)
**round_number:** 1
**unresolved_count:** 6
**Generated:** 2026-12-16T13:00:00Z

Grill question asked of every story and merged ticket: is there a scripted, automated test that proves the behaviour end to end, from the operator's view and the caller's view? Missing proof is an open finding even when the ticket is done.

Merged tickets read for this epic: PANT-2622 (s7-circleback-compare) and PANT-2625 (s7-call-review). Every test file named in the acceptance criteria exists. The tests were read, not run (this worktree has no `node_modules`).

## Summary

- Vocabulary mismatches: clean (the scope gap is recorded as U1)
- Hidden assumptions: 3 findings
- Unresolved tensions: 1 finding
- Convention violations: 2 findings
- Posture mismatches: clean

## Vocabulary mismatches

Clean, apart from the title, which is recorded under U1.

## Hidden assumptions

- **H1** — The draft assumes that an exported review is a test of what went wrong. `buildReviewFixture` (`apps/receptionist/src/calls/review-export.ts:149-162`) has two problems:
  - It copies the assistant's actual replies as the scripted model's decisions, so the fixture fakes the very model whose behaviour was reviewed.
  - It sets `expect.outcome` to the call's actual outcome, even when the operator marked the call `needs_work`. The fixture therefore asserts the behaviour the operator rejected, and it can never fail for the reason the operator gave.

  `apps/receptionist/test/calls/review-export.test.ts:154-157` only checks that the export parses.
  - Draft location: s7-call-review.yaml:16 ("can turn it into a test case"); epic.yaml:30-31 (`done_when`)
  - Why this matters: "what went wrong once is tested every time" (design decision) is not true. Reviews would freeze defects into the suite.
  - Question for planner: Should the export ask for the expected outcome and the forbidden or required reply text, and replay the caller's lines against the receptionist's current rules (fake model plus an opt-in live-model run), failing until the defect is fixed?
- **H2** — The draft assumes that an exported fixture joins the suites. The export is written to any path on this machine (s7-call-review.yaml:16; `writeReviewFixtureFile`, `review-export.ts:172`). No test shows that an exported file is replayed by the scripted runner (`apps/receptionist/src/channels/scripted.ts`) or picked up by `scripts/verify`.
  - Draft location: s7-call-review.yaml:16, :30
  - Why this matters: a review that never runs again does not improve the receptionist.
  - Question for planner: Where do reviewed-call fixtures live so that verify replays them, given that they must stay free of personal data and the repository must stay generic?
- **H3** — The draft assumes that every call has a notetaker to compare against. Matching is by meeting start time and attendees (s7-circleback-compare.yaml:15). A phone call has no notetaker meeting, so phone calls (the first-release channel, D23 and D35) never get a comparison. D63 says "calls and meetings".
  - Draft location: s7-circleback-compare.yaml:11, :15
  - Why this matters: the core channel has no quality baseline at all.
  - Question for planner: What is the quality baseline for phone calls: reviews only, or a scripted call set?

## Unresolved tensions

- **U1** — The epic is titled "Its calls get better", but it measures notes, not calls. It contains no latency budget (end of speech to first audio), none of the D34 comparison metrics (latency to first audio, interruption handling, task success), and no check of D79 room sound. The event stream already carries `first_audio` and `barge_in` signals (`apps/receptionist/src/events/types.ts:184`). The only latency check, `CALL_LATENCY_LIMIT_MS` in `apps/receptionist/src/adapters/llm/latency.ts:9`, times a local model's warm-up, not a call. s10-meet-ears (pending) plans latency metrics for meetings only. On 16 Dec the speech time was measured by a log line in an out-of-repo scratch bridge.
  - Draft location: epic.yaml:2, :17-20 (title, `done_when`)
  - Tension: the operator wants call quality, including how fast it answers, to be scripted and measured. The epic stops at comparing notes.
  - Question for planner: Is a per-turn latency budget measured on a scripted call part of this epic or of a new one? What is the budget? Does verify fail on it with fakes, and where is the real-model measurement recorded?

## Convention violations

- **C1** — The story status has drifted from what is merged. epic.yaml:4 says `planned`, and both stories say `pending`, although PANT-2622 and PANT-2625 are merged.
  - Draft location: epic.yaml:4; s7-call-review.yaml:4; s7-circleback-compare.yaml:4
  - Convention: story YAML is the source of truth (`.claude/rules/pantheon-ways-of-working.md` §1)
  - Question for planner: Should the statuses be reconciled?
- **C2** — No epic-level acceptance script proves `done_when`, unlike `scripts/acceptance-memory.mjs` (run by `scripts/verify:64-65`).
  - Draft location: epic.yaml:17-20
  - Convention: `scripts/acceptance-memory.mjs`
  - Question for planner: Should `acceptance:call-quality` prove the whole loop: a scripted meeting ends, a fake notetaker answers, the comparison is shown, and a review is exported, replayed and failing?

## Posture mismatches

Clean. Polling instead of a webhook, notetaker text kept as untrusted data, and the notetaker as an adapter all match D9, D17 and D41.

## Notes

- `apps/receptionist/test/adapters/notes-source/circleback.test.ts` goes further than most: it covers the late match, the one-hour give-up, hostile notes kept as judge data, and resume at service start. The UI panel is covered in `apps/operator-ui/test/screens/call-detail.test.tsx:134`.

## Out of scope (this pass)

Grill does not propose solutions, score quality, gate work or prioritise findings. Each finding ends with a question for the planner.
