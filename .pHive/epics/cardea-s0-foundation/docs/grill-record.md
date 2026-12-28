# Grill Record — cardea-s0-foundation

**Source draft:** `.pHive/epics/cardea-s0-foundation/docs/design-discussion.md` (with `vertical-plan.md`, `reuse-brief.md`, `stories/*.yaml`) grilled against the code on `dev` at `658cd354`
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** present (`research-brief.md`); this pass was focused instead by the operator's verdict after the 16 Dec live test: "all of this can be scripted and tested"
**round_number:** 1
**unresolved_count:** 9
**Generated:** 2026-12-16T12:50:00-06:00

This record replaces the planning-time record of 2026-12-11 (24 findings, all against the draft). This round is a different pass: it grills what was built against what the foundation promised, and asks of each promise one question: is there a scripted, automated test that proves it from the operator's point of view? A done ticket without that test is an open finding. Findings about the call path itself are in `.pHive/epics/cardea-s1-conversation-calls/docs/grill-record.md`; this record keeps to what the foundation owns: the operations layer and its surfaces (D27), approvals (D41), the adapter mechanism (D16 to D19), the first-run path, the gate (D44) and the process record.

Tickets: foundation stories are PANT-2197 to PANT-2250 (epic PANT-2192). Every ticket cited below is `done` in Multica.

## Summary

- Vocabulary mismatches: 2 findings
- Hidden assumptions: 3 findings
- Unresolved tensions: 1 finding
- Convention violations: 1 finding
- Posture mismatches: 2 findings

## Vocabulary mismatches

- **V1** — "Parity" (D27: every operation is available through the CLI, the API and MCP) is tested as "registered on each surface", not "works on each surface".
  - Draft location: `design-discussion.md` §9.11 (operations layer); story `f6b-parity-docs` (PANT-2248)
  - Evidence: `apps/receptionist/test/control/parity.test.ts:87` checks that every operation is registered on cli, api and mcp or excluded. Several operations are registered on the CLI and on stdio MCP but always throw there: `src/operations/ops/calls-live.ts:29`, `src/operations/ops/calls-recording.ts:48` and `:88`, `src/operations/ops/lifecycle.ts:232` ("this process runs none"). `docs/takeover.md:43` documents it. The parity test stays green.
  - Question for planner: Should a surface that can only fail count as present? If not, should the parity test call each operation on each surface against a running service, and should the CLI reach the running service (loopback operator API with the stored token) instead of running operations in its own process?

- **V2** — The README's first-run "test conversation" is a canned replay, not the receptionist answering.
  - Draft location: `README.md:9` ("hold one typed test conversation with it") and `:17`; stories `f6-readme-readthrough` (PANT-2238), `f2-smoke` (PANT-2212); test `apps/receptionist/test/e2e/install-rehearsal.test.ts`
  - Evidence: `cardea talk example-studio --script …fit-forward.convo.yaml` replays the fixture's model decisions through `scriptedLlm` (`src/channels/scripted.ts:113`, `:250`). The engine, guard and outcome code run; the configured model is never asked. A newcomer reads "the receptionist answered me"; the run proves "a recorded answer passed the guards".
  - Question for planner: Should the first-run path say plainly that the conversation is a recording, and should there be a second first-run step (and test) where the receptionist's own configured model answers, against a local fake model server when no key is given?

## Hidden assumptions

- **H1** — "Approved at a terminal" is assumed to mean "approved by a human" (D41).
  - Draft location: `design-discussion.md` §9.11; story `f6b-approvals` (PANT-2243)
  - Evidence: `src/operations/interactive/approvals.ts:22` refuses unless `runtime.isTerminal`, which is `process.stdout.isTTY && process.stdin.isTTY` (`src/cli/main.ts:58`). Any local process can allocate a pseudo-terminal, or import the built program and pass `isTerminal: true, confirm: async () => true, ask: async () => 'approve'`. The 16 Dec live setup did the second: a scratch script under `$PANTHEON_ROOT/scratch/cardea/first-meeting/run/` builds the CLI program from `apps/receptionist/dist` with confirmations forced true ("the operator authorised running these confirmations"). On the same machine run AI agents with a shell, which is the client D41 is written against. No test or document states where the boundary actually is.
  - Why this matters: an MCP client with write access is refused (good), but an agent with a shell on the same machine can approve its own pending change; and the operator's own scripted setup had to bypass the approval path because there is no supported scripted form of it.
  - Question for planner: Is "anything that can drive a TTY on this machine" an accepted risk (then write it down beside D41 and test that `approve` refuses with no TTY), or should approval need something an agent cannot produce (for example, typing back a code shown only on the terminal, or a pairing step like `cardea ui pair`)? And what is the supported way to script a bulk setup that contains approval-required changes?

- **H2** — The foundation's end-to-end checks assume that in-process tests with injected seams prove what the built service does.
  - Draft location: `design-discussion.md` §7 (lines 191–193: "Manual: a fresh clone … Not verifying … the container beyond the local check"); stories `f2-smoke` (PANT-2212), `f3-start-status` (PANT-2216), `f3-container-check-ci` (PANT-2218)
  - Evidence: `scripts/smoke.mjs:2-8` and `scripts/container-check:2-14` prove only that `cardea start` comes up, answers `/health` and enforces the token. Every test that holds a conversation through `cardea start` builds the service in process through `CliSeams`, replacing adapters, start hooks, listeners and the logger (`apps/receptionist/test/support/fake-providers.ts:222-256`, `test/support/live-phone.ts:1-4`). `scripts/acceptance-memory.mjs` (the only acceptance script in `scripts/verify:64`) also loads modules in process (`MODULES`, line 27). The production defaults in `src/cli/main.ts` and `src/core/start-hooks.ts` are never exercised by a conversation.
  - Why this matters: the 16 Dec failure mode, a path that passes in tests and falls over when run as a process, is exactly the gap between seams and defaults.
  - Question for planner: Should the foundation own an out-of-process acceptance harness (spawn the built `cardea`, point it at loopback fakes through a documented test-only switch, assert what a caller and the operator see), which later epics extend instead of each writing in-process rigs?

- **H3** — A skipped check is assumed to be visible enough when it exits 0.
  - Draft location: D44; stories `f0-verify-ci` (PANT-2200), `f3-container-check-ci` (PANT-2218)
  - Evidence: `scripts/container-check:21-23` and `:41-55` print a skip line and exit 0 when no container engine answers; `apps/operator-ui/e2e/smoke.spec.ts:4` and `:12` exit 0 with "skipped: no browser installed". `scripts/verify` then prints `VERIFY OK` and the gate summary shows the step as passed. On a gate host without an engine or a browser, the container and the browser have never run, and nothing in the PR says so except a line inside the log.
  - Question for planner: Should `verify` and `scripts/gate-summary` carry a distinct SKIP result per step, and should the gate refuse to call a run PASS when a step that the epic's acceptance depends on was skipped?

## Unresolved tensions

- **U1** — Manual acceptance versus "scripted and tested".
  - Draft location: `design-discussion.md` §7 line 192 ("Manual: a fresh clone followed from the README by a person who did not write it; the dry-run release job run once"); story `f6-readme-readthrough` (PANT-2238); D45 ("Installing Cardea and running its wizard end to end is how the product is tested"); D76 (thirty simulated personas run the install and wizard)
  - Tension: the foundation's definition of done leans on manual read-throughs, which were recorded as done, while the operator's verdict and D76 ask for scripted runs that repeat on every change.
  - Question for planner: Which foundation acceptance items move from manual to scripted (README install with a live answer, wizard by persona script, approval in a pseudo-terminal), and which stay manual with a recorded date and result in the repository?

## Convention violations

- **C1** — The `.pHive` record does not say what is done, or how it was proven.
  - Draft location: `.pHive/epics/cardea-s0-foundation/epic.yaml:3` (`status: planned`); all 54 `stories/*.yaml` carry `status: pending`
  - Convention: `.claude/rules/pantheon-ways-of-working.md` §1 step 3 ("keep `.pHive/` and Multica updated as you go"); story YAML was filed as the source of truth for its ticket. Multica shows every foundation ticket done.
  - Question for planner: Is Multica the record of status (then say so in the epic file and drop `status` from story files), or are story files updated on merge, each `done` story naming the test file that proves it?

## Posture mismatches

- **P1** — The adapter mechanism has conformance for "agrees with Cardea's fake", but no tier for "agrees with the real service".
  - Draft location: `design-discussion.md` §9.9 ("Not proven, on purpose: any adapter that talks to a network service. Those arrive with their capability"); story `f4-conformance-testing` (PANT-2224)
  - Evidence: later capabilities inherited the shape: fakes are written from the provider's documentation (for example `apps/receptionist/test/adapters/carrier-speech/codec.test.ts:3`, "checked against" the provider's web page) and the same fake drives both the adapter's conformance and the acceptance tests, so drift between the fake and the real service cannot show. No recorded real session is committed for any network adapter.
  - Posture reference: D29 (wrap what exists), D44 ("test locally, as a developer would"), the operator's 16 Dec verdict
  - Question for planner: Should `defineConformance` gain a "recorded" tier (sanitised recordings of one real session per adapter, replayed against the adapter and compared with the fake), and a recorder script per network adapter that the wizard's live check can run?

- **P2** — Supported automation stops short of what an operator scripts.
  - Draft location: D27 ("Cardea can be configured and driven from a chat"); stories `f2-operations-layer` (PANT-2209), `f6-answers-file` (PANT-2234)
  - Evidence: the 16 Dec live setup could not express its setup through `cardea setup --answers` and operations alone (several receptionists, knowledge at several levels, approval-required changes), so it imported `dist/cli/program.js` and `dist/cli/services.js` from a scratch script and drove the CLI in process. The answers file does not cover what the operator needed, and no test covers the operator's real setup as a script.
  - Posture reference: D27, D41, D45
  - Question for planner: Should the answers file (or a "setup script" format) cover everything the wizard and settings can do, including approval-required changes that are then left pending for one terminal approval, so a live setup never needs to reach into `dist`?

## Notes

- Not re-grilled this round: the planning-time findings of 2026-12-11 (vocabulary of "works", Pantheon wording, branch guard), which D12 to D44 settled. The design discussion still carries superseded CI wording at lines 39, 122 and 394 under the D44 banner at line 3; it is not counted as a finding because the banner names it.
- Evidence outside the repository was read only to establish what the live path used; nothing from it is copied here beyond file roles. The scratch locations are under `$PANTHEON_ROOT/scratch/cardea/` (`first-test/`, `first-meeting/`).
- No test was run in this pass (the worktree has no installed dependencies); every finding is from reading code, tests and scripts at `658cd354`.

## Out of scope (this pass)

Grill does NOT propose solutions, score quality, gate work, or prioritize findings. Each finding ends with a question for the planner; the planner's job is to revise the draft (or document accepted deviations) before stories are written.
