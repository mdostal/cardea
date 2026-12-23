# Grill Record — cardea-s3-memory-rules

**Source draft:** `.pHive/epics/cardea-s3-memory-rules/docs/memory-rules-plan.md`, `docs/mem0-check.md`, `epic.yaml`, `stories/m5-*.yaml`, and the code they shipped on `dev` at `658cd354` (tickets PANT-2370 to PANT-2381, PANT-2517 to PANT-2519; grill ticket PANT-2777)
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass; focus set by PANT-2777: is there a scripted end-to-end proof, from the operator's and the caller's side, for each done story?)
**round_number:** 1
**unresolved_count:** 4
**Generated:** 2026-12-16T00:00:00Z

This record replaces the planning-time grill of 2026-12-13 (23 findings, all answered before build). This pass grills what was built against what is proven, and against the decisions made after the epic closed (D58 to D60).

## Summary

- Vocabulary mismatches: 2 findings
- Hidden assumptions: 1 finding
- Unresolved tensions: 1 finding
- Convention violations: clean
- Posture mismatches: clean

What holds: `scripts/acceptance-memory.mjs` (`npm run acceptance:memory`) is in `scripts/verify`. On a fresh home it runs three receptionists of the three types, approvals that wait for `cardea approve`, planted strings that never reach a caller (the fake model repeats everything it was given), a spoofed number, the swap to an MCP memory server and back, forgetting, export, backup, restore and removal. `apps/receptionist/test/acceptance/no-leak.test.ts` reads the same run. The mem0 gate failed and is recorded honestly (`docs/mem0-check.md`). Forgetting covers the legacy `adapter_kv` rows (`apps/receptionist/test/data-handling/forget.test.ts`, `forget-linked.test.ts`). Those parts are not findings.

## Vocabulary mismatches

- **V1** — The epic says `done`, but every story says `pending`. The mem0 story still names four tests that were never written.
  - Draft location: `epic.yaml:3` (`status: done`) against `stories/m5-*.yaml:4` (`status: pending`, all 12). `stories/m5-memory-mem0-adapter.yaml` cites `apps/receptionist/test/adapters/memory/mem0.test.ts`, `mem0-scope.test.ts`, `mem0-inferred.test.ts` and `mem0-wizard.test.ts`, and none of them exist.
  - Reference: PANT-2370 to PANT-2381 are `done`. `docs/mem0-check.md` says "FAIL — not shipped".
  - Question for planner: should a story that stopped at its gate say `stopped` with its reason, and should done stories say `done`, so the YAML that CLAUDE.md calls the source of truth tells the truth?

- **V2** — "Per-receptionist graph, own file, never reads another's" is written as the invariant. Since D58 the wall is the install, knowledge is read through level grants, and caller memory lives in `<home>/install/memory.db`.
  - Draft location: `epic.yaml:11` (`done_when`: "holds its knowledge as a per-receptionist graph"). `docs/memory-rules-plan.md:117` ("Isolation between receptionists needs no query discipline because each has its own file").
  - Reference: D58 (`02-decisions-and-open-questions.md:108`). PANT-2626 (install memory) and PANT-2627 (levels and grants) changed both.
  - Question for planner: should the plan and `done_when` carry a dated D58 amendment, so that a reader does not take the old isolation argument as still true?

## Hidden assumptions

- **H1** — The acceptance assumes that driving the CLI program and the operator API in-process, with a fake model, proves the running service. It never starts the built binary, and no caller reaches it over a channel.
  - Draft location: `scripts/acceptance-memory.mjs:1-14` (fake model, `MODULES` loads `cli/program.js` and `control/api/plugin.js` in-process). Its `talk(...)` helper (line 269) opens conversations through the in-process API.
  - Why this matters: the 16 Dec live path was `cardea start` with real adapters, and that path broke where the in-process run did not. The same in-process pattern is what the out-of-repo live setup copied (see `cardea-s8-install-knowledge` P1).
  - Question for planner: what part of this acceptance must run against the built `cardea start` as a served process, with a caller on a channel (the fake carrier at least)? Is the in-process run kept as the fast layer beneath it?

## Unresolved tensions

- **U1** — The frozen acceptance in `scripts/verify` still asserts the pre-D58 model and has no item for what D58 added.
  - Draft location: `scripts/acceptance-memory.mjs`. The item "the graph answers exact lookup and full-text search, per receptionist" (around line 372) checks that "another receptionist found the contact" never happens. There is no item for level grants (a receptionist reading another's entry by grant), shared caller memory across receptionists, or a second install.
  - Tension: epic 5's contract is frozen (`m5-acceptance-handoff`, M5.86 to M5.88), and D58 later changed the walls that contract describes.
  - Question for planner: does the epic 5 acceptance grow D58 items? Or does a new install-level acceptance take over those claims, with this one narrowed and labelled?

## Convention violations

Clean. The epic followed the branch, approval (D41) and parity (D27) rules. The memory-rules change that the bench forced (PANT-2603) went through its own ticket.

## Posture mismatches

Clean for this epic. The posture gap about real-model proof (bench and levels suite run only by hand, results only in PR bodies) is recorded once, in `cardea-s5-caller-memory` P1, so that it is not counted twice.

## Notes

- The response rules of this epic are now at `cardea-screening-rules/7` (`apps/receptionist/src/screening/rules-text.ts:13`). The last real-model memory measurement was on version 6. That stale number is recorded in `cardea-s5-caller-memory` H3.
- The receptionist backup of this epic (`m5-receptionist-remove-backup`, PANT-2380) no longer holds caller memory since PANT-2626. That is recorded in `cardea-s8-install-knowledge` H1, where it was introduced.
- PANT-2517 (delete the old memory rows after the epic 5 release) is blocked on the dev-to-main release (PANT-2704), as planned.

## Out of scope (this pass)

Grill does NOT propose solutions, score quality, gate work, or prioritize findings. Each finding ends with a question for the planner. The planner revises the draft, or documents accepted deviations, before stories are written.
