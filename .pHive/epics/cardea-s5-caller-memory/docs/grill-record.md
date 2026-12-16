# Grill Record — cardea-s5-caller-memory

**Source draft:** `.pHive/epics/cardea-s5-caller-memory/epic.yaml`, `stories/m6-*.yaml`, `docs/research/memory-study.md` and `docs/research/memory-study/*.json`, and the code they shipped on `dev` at `658cd354` (tickets PANT-2574, PANT-2577 to PANT-2584, PANT-2603, PANT-2605, PANT-2712; grill ticket PANT-2777)
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass; focus set by PANT-2777: a scripted caller calls twice and is remembered; memory answers hold when the caller rewords, last measured at 36-37 of 45)
**round_number:** 1
**unresolved_count:** 8
**Generated:** 2026-12-16T00:00:00Z

There was no earlier grill record for this epic. Its challenges and answers are inline in `epic.yaml` (`grill:`).

## Summary

- Vocabulary mismatches: 2 findings
- Hidden assumptions: 4 findings
- Unresolved tensions: 1 finding
- Convention violations: clean
- Posture mismatches: 1 finding

What holds: the code walls are tested in-process with fakes. Conversations of two contacts never mix (`apps/receptionist/test/adapters/memory/builtin-conformance.test.ts`, M6.01). An unvouched call is never indexed (`conversations.test.ts`, M6.02). The card treats dictated instructions as data (`calls/card-safety.test.ts`, M6.12). Erasure is byte-level (M6.04, M6.52). A slow memory does not block a reply (`calls/recall.test.ts`, M6.21). The bench runs with fake models in vitest (`apps/receptionist/test/research/memory-bench.test.ts`, M6.40). Those parts are not findings.

## Vocabulary mismatches

- **V1** — The epic says `planned` and every story says `pending`. All eight tickets are `done`.
  - Draft location: `epic.yaml:3`; `stories/m6-*.yaml:4`.
  - Reference: PANT-2577 to PANT-2584 are `done` in Multica.
  - Question for planner: who updates the YAML when a ticket closes, and which record does the release step read?

- **V2** — Every story's MEMORY RULES block says "One receptionist never reads another's (D10)". Since PANT-2626, caller memory belongs to the install and is shared by default.
  - Draft location: `stories/m6-caller-card.yaml:26`, `stories/m6-recall.yaml:21`, `stories/m6-card-operator.yaml:20` (the same block is in all eight).
  - Reference: D58 (`02-decisions-and-open-questions.md:108`). `callers.shared_memory` defaults to on (`apps/receptionist/src/settings/install.ts:17,43,98`).
  - Question for planner: should the stories carry a D58 amendment, so that the next builder does not "fix" the shared memory back to per receptionist?

## Hidden assumptions

- **H1** — The epic's `done_when` ("a regular caller asks about something from an earlier call, in other words than then, and the receptionist knows it") is assumed proven by in-process rigs. No scripted test calls the running service twice from the same vouched number and checks the second call.
  - Draft location: `apps/receptionist/test/calls/returning-contact.test.ts` uses `createCallHost` and `createInMemoryMemory`. `calls/recall.test.ts` uses `cardRig` and `sharedMemoryRig`. Nothing under `apps/receptionist/test/e2e/`, `wizard-e2e/` or `acceptance/` places two fake-carrier calls from one number. The served-process e2e rigs that exist (`wizard-e2e/full-call.test.ts` with `FakeCarrier`, the meetings `e2e/acceptance-rig.ts`) never check memory. The only served-process memory check is phone then Slack in the channels acceptance, with a fake brain.
  - Why this matters: the card is written by a model after hang-up (`calls/card-queue.ts`), and recall is indexed asynchronously. Neither step is exercised end to end on `cardea start`, which is where the 16 Dec run fell over.
  - Question for planner: which scripted run starts the built service, places call 1 and call 2 from one attested number through the fake carrier, waits for the card, asks a reworded question, and checks what the model was given and what the caller heard?

- **H2** — The operator is told that a scripted caller is remembered, but it never is.
  - Draft location: `apps/receptionist/src/cli/commands/talk.ts:35` (`--caller <label>`: "memory follows this label"). `apps/receptionist/src/channels/local/adapter.ts:53` and `channels/console/adapter.ts:45` give that caller `claimed` assurance. `apps/receptionist/src/calls/card-queue.ts:61` (`VOUCHED`) and `calls/memory-writer.ts:5` remember only `carrier_attested` or `verified` calls.
  - Why this matters: the operator's only CLI way to script a caller (it was used on 16 Dec through a pexpect wrapper kept in agent scratch) cannot show caller memory at all. "It does not remember me" then looks like a memory bug.
  - Question for planner: is the help text wrong? Or should there be a scripted, test-only attested caller (D42 allows the channel to set assurance, and the fake carrier is a channel) that the operator can point at an install?

- **H3** — The headline number for reworded memory answers has no margin and is stale.
  - Draft location: `docs/research/memory-study/bench-results-rules-6.json` (`rules: cardea-screening-rules/6`, dated 2026-12-15). The bar is at least 36 of 45 reworded (`stories/m6-memory-bench.yaml`, M6.41), and the result was 36 and 37 for one model (PR #191). The smaller model measured is "still weak reworded". The rules are now `cardea-screening-rules/7` (`apps/receptionist/src/screening/rules-text.ts:13`), changed by PANT-2621 (sellers), PANT-2669 (character) and PANT-2720 (warm but firm). None of those PRs reran the bench.
  - Why this matters: a rules change has already moved this number by 8 or 9 questions (28 to 36-37, PR #188 to PR #191). At zero margin, any of the three later changes may have put it below the bar, and nothing would show it. The wizard offers models that were never measured.
  - Question for planner: what is the measured number on rules version 7, for each model the wizard offers? What happens to a rules change that is merged without that run?

- **H4** — The M6.73 evidence for Mnemosyne is a fixture compared with a fixture, not a measurement.
  - Draft location: `docs/research/memory-study/mnemosyne-bench.json:4` (`"mode": "CARDEA_TEST=1 (in-memory fixture, zero network)"`, 45 of 45 recalled for both, `delta: 0`).
  - Why this matters: M6.73 asks for the memory bench on this adapter, no worse than built-in by more than two. "Recalled 45 of 45" with no model and no real server says nothing about answers. The ticket closed on it (PANT-2584).
  - Question for planner: is M6.73 reopened until a real-model run against a real Mnemosyne is recorded?

## Unresolved tensions

- **U1** — `memory.mnemosyne` ships and the wizard ranks it first, but the Mnemosyne it talks to does not exist yet.
  - Draft location: `apps/receptionist/src/adapters/memory/mnemosyne/client.ts:127` calls `/v1/spaces/<id>/…`. Mnemosyne's `dev` branch has no `v1/spaces` route (searched 16 Dec). The epic's own `needs_from_mnemosyne` (`epic.yaml`) lists spaces with keys, exact records, forgetting and local search as missing, and that epic is PANT-2576, still `backlog`. `apps/receptionist/src/wizard/plan.ts:473` puts `memory.mnemosyne` first whenever a Mnemosyne answers `/health`, and the local one does (200 on 16 Dec). Tests run only against the repository's own fixture (`apps/receptionist/test/support/mnemosyne-fixture.ts`).
  - Tension: D53 ("before Mnemosyne can be the memory of a receptionist it must be able to forget a person on request, look one person up exactly, and keep installs apart") against a shipped adapter that the wizard recommends on this machine.
  - Question for planner: until PANT-2576 lands, is `memory.mnemosyne` withheld from the wizard, or does its probe check the spaces API and not only `/health`? What contract test against the real Mnemosyne closes this?

## Convention violations

Clean. The below-bar result in PR #188 was reported, not hidden, and fixed under its own ticket (PANT-2603), as the memory memo asks.

## Posture mismatches

- **P1** — Every real-model proof in this area is "run by hand with a key", and its result lives in a PR body or one JSON file. No result is tied to the rules version or model it was run against, and nothing stops a merge when one is missing.
  - Draft location: `scripts/research/memory-bench.mjs` (by hand). M6.41, M6.73 and S8.14 ask for "Evidence: the JSON file in the pull request". The S8.14 evidence is absent from PR #205.
  - Posture reference: PANT-2777 and the operator's verdict ("all of this can be scripted and tested"). `.claude/rules/pantheon-ways-of-working.md` §1.5 ("absent evidence never counts as a pass").
  - Question for planner: where are real-model results kept per rules version and model? What local check fails when the current `RULES_VERSION` has no recorded result at or above the bar?

## Notes

- PANT-2605 and PANT-2712 (the 40-call recall test timing out under load) show that the in-process memory tests are already heavy. A served-process version must budget time.
- A single vitest file was not run in this worktree: it has no `node_modules`, and `npm ci` was out of scope. All findings come from reading the code and the records.

## Out of scope (this pass)

Grill does NOT propose solutions, score quality, gate work, or prioritize findings. Each finding ends with a question for the planner. The planner revises the draft, or documents accepted deviations, before stories are written.
