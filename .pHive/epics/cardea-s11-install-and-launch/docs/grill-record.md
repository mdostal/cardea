# Grill Record — cardea-s11-install-and-launch

**Source draft:** `.pHive/epics/cardea-s11-install-and-launch/epic.yaml` and `stories/*.yaml`, read against what landed on `dev` at `658cd354` (PRs #235, #236, #238, #241, #250, #252, #254, #255, #256, #257) and the live test path of 16 Dec under the operator's scratch directory
**CONTEXT.md substrate:** present (`.pHive/CONTEXT.md`)
**inconsistency_risk_signals:** absent (heuristic pass, focused by the question below)
**round_number:** 1
**unresolved_count:** 22
**Generated:** 2026-12-16T18:46:58Z

Question asked of every story and closed ticket: is there a scripted, automated test that proves the behaviour end to end, from a new operator's point of view, with no hand steps? The path is a fresh machine or home, then install, then the wizard, then a working receptionist that answers a scripted call or joins a meeting. Where proof is missing, the finding stays open even if the ticket is closed. Background: on 16 Dec the operator ran a live test. It went through scratch scripts outside the repository and broke easily. The operator's verdict was "all of this can be scripted and tested".

## Summary

- Vocabulary mismatches: 5 findings
- Hidden assumptions: 6 findings
- Unresolved tensions: 5 findings
- Convention violations: 4 findings
- Posture mismatches: 2 findings

## Vocabulary mismatches

- **V1** — "A working receptionist" and "a console conversation gets a reply" are used as if they mean the installed receptionist answered. In fact the reply comes from replies written into the fixture.
  - Draft location: `stories/s11-install-rehearsal.yaml:27` (S11.01, "a console conversation gets a reply"). `scripts/install-rehearsal:69` runs `cardea talk example-studio --script …/fit-forward.convo.yaml`. `apps/receptionist/src/channels/scripted.ts:250` (`llm: async () => opts.llm ?? scriptedLlm(script.model)`) replaces the model with the fixture's `model:` list. `docs/research/install-rehearsal.md` (table: "Scripted console conversation replies").
  - Reference: `.pHive/CONTEXT.md` ("Screener": a back-and-forth conversation that finds out who the other party is). `answers.example.yaml:19-21` sets a local model server at `127.0.0.1:11434`, which this path never calls.
  - Question for planner: should "a reply" in S11.01 and in the README ("hold one typed test conversation with it") mean that the adapter the wizard set up answered? If not, should the README say the reply is replayed?

- **V2** — "Clean machine" changes meaning three times. The story says a fresh container user with only Node 24 and git. The evidence in PR #235 is the `env -i` local fallback, because the run says "container:check (skipped: no container engine)". The test in `scripts/verify` runs the repository's own `dist` in place, with `CARDEA_TEST=1`.
  - Draft location: `stories/s11-install-rehearsal.yaml:12,16,38`. `scripts/install-rehearsal:157-175` (fallback). `apps/receptionist/test/e2e/install-rehearsal.test.ts:14-33` (repoRoot, `CARDEA_TEST: '1'`).
  - Reference: the story's own design decision "Rehearse in a container user … so nothing installed earlier hides a missing step". The gate host has docker (gate log `pr257.log`: "container-check: engine: docker").
  - Question for planner: which of the three counts as the S11.01 proof? Should the container mode be the one the gate runs?

- **V3** — "Install" means four things. To the README it is a git clone plus `npm ci && npm run build`. To the release it is the packed tarballs (`scripts/release-dry-run`, never run past `cardea version`). To "your own server" it is `git archive` of this checkout (PR #252). The persona summary says "an installer or the PWA path (D77)" fixes f04, but the PWA is served by an install that already exists, so it cannot install Cardea.
  - Draft location: `README.md:5-20`, `scripts/release-dry-run:87-99`, PR #252 body ("copies this checkout with `git archive`"), `docs/research/persona-sim.md:117`.
  - Reference: D77 (`docs/deep-dive/02-decisions-and-open-questions.md:146`), D9.
  - Question for planner: what exactly does the first release ship as "the install": a tag to clone, or tarballs? Should every other path (own-server move, rehearsal, release dry run) use that same artifact?

- **V4** — D76 says the personas "run the install and wizard". The simulation runs neither. Personas read the README section as text, and apply is a stand-in that "creates nothing".
  - Draft location: `stories/s11-persona-sim.yaml:16`. `docs/research/persona-sim.md:10,150` ("Apply is a stand-in: nothing was created, no number bought, no key checked"). `scripts/research/persona-sim/run.mjs:914`.
  - Reference: D76 (`02-decisions-and-open-questions.md:144`).
  - Question for planner: is a text read-through enough for D76, or must a persona meet the real command output (npm errors, doctor, the first talk) after apply?

- **V5** — The `.pHive` record says nothing has started, while the tickets are merged. Every story is `status: pending` and the epic is `status: planned`, yet PANT-2697, 2698, 2699, 2700, 2701, 2702, 2703 and 2709 are merged to `dev`.
  - Draft location: `epic.yaml:3`; `stories/*.yaml:4`.
  - Reference: ways of working §1.3 ("keep `.pHive/` and Multica updated as you go").
  - Question for planner: which source is authoritative for the release PR's "all s11 stories merged" check (S11.24)?

## Hidden assumptions

- **H1** — The draft assumes the in-process end-to-end tests prove what a new operator gets. They prove it only for an install whose adapters were swapped inside the test process. `fakeInstall()` maps `ADAPTERS` to fakes in process (`apps/receptionist/test/support/fake-providers.ts:201-231`). `wizard-e2e/full-call.test.ts:1-5` then goes from init to start to a fake carrier call to a forward, all inside one process. The built `cardea` binary has no way to load those fakes. So no scripted test takes the README install, as a separate process from a clean clone, through a wizard with a phone to a call that is screened and forwarded.
  - Draft location: `stories/s11-install-rehearsal.yaml:12` ("…and a first phone test call"). This part was dropped from S11.01 and from `scripts/install-rehearsal`. `answers.example.yaml:58` (`reach.phone: false`).
  - Why this matters: wiring the binary uses but tests skip goes unproven. That covers the composition root, env reading, file layout and process start. These are the kinds of fault the 16 Dec live test hit.
  - Question for planner: which story owns a test at the product boundary, one that goes from a clean clone to a scripted call through the built binary?

- **H2** — "`cardea doctor` ok" plus a scripted talk is read as a receptionist that works. Doctor's adapter checks are offline by design. The wizard stores the model key without calling the provider. So a wrong key, a missing model or an absent local model server shows up only on the first real reply.
  - Draft location: `apps/receptionist/src/core/doctor.ts:8` ("adapter checks are offline"). `docs/first-receptionist.md:146` ("The model key is first used on the first reply"). `docs/research/install-rehearsal.md` (doctor "All checks ok", with no model server present).
  - Why this matters: the rehearsal can print `INSTALL REHEARSAL OK` on a machine where the receptionist would fail on every call.
  - Question for planner: should the rehearsal or doctor make one real check call to the configured model, or to a local stub that speaks its protocol, before it says ok?

- **H3** — Ariadne's numbers are taken to hold after merge, but they were measured once, by hand. The run needs an outside Ariadne checkout and takes about 45 minutes. "Finish the wizard in 4 steps" was measured on the all-skip, console-only path, not on a path that sets up a phone or an existing number. Only the three specific fixes have tests in verify. Nothing guards the rule "no main flow over ten steps", the dead-end check or contrast on other screens.
  - Draft location: `stories/s11-ariadne-judge.yaml:28` (S11.23). `cardea-ops:scripts/research/ariadne-judge:10-22`. `docs/research/ariadne-judge.md` §1-2.
  - Why this matters: one new wizard step can push the flow back over ten steps with nothing failing. PANT-2700 (existing numbers) and PANT-2709 (stack) both added steps.
  - Question for planner: which flow budgets and the contrast sweep must run on every PR? Should the scripted wizard walk (`cardea-ops:scripts/research/ariadne-judge.e2e.ts`) run without Ariadne?

- **H4** — The draft assumes a persona rerun can prove that a finding is fixed. A rerun is judged by a model, is not deterministic, needs a key and is run by hand. PANT-2743 merged without its rerun ("The persona rerun asked for by the ticket was not run (it needs a model key)", PR #256). Every finding ticket drafted from the simulation uses "rerun the affected personas" as its test.
  - Draft location: `stories/s11-persona-sim.yaml:31` (S11.20). `docs/research/persona-sim.md:16`.
  - Why this matters: "fixed" for wording and order findings rests on proof that is optional in practice.
  - Question for planner: for each finding, what is the deterministic check? Examples: no raw adapter id appears as a visible label, and the review shows no field names.

- **H5** — The forward-and-whisper path for one phone is assumed to work on a real carrier. Its Plivo callback parameter names, the caller ID kept on the connected leg, and finding the A-leg are taken from documentation only.
  - Draft location: `stories/s11-one-phone.yaml:32` (S11.16, live run). PR #241: "The Plivo callback parameter names come from Plivo's docs and have not been checked on a live call". S11.16 was "**not run**: needs the operator".
  - Why this matters: D74 retires the operator's old lines once this path passes, so a silent fault here loses real calls.
  - Question for planner: can S11.16 become a scripted live run (one carrier number as caller, one as the operator phone that answers and presses 1), so it needs no person?

- **H6** — The "own server" move assumes the install is a git checkout (`git archive`) on a host the operator already reaches. The live run S11.09 was not done.
  - Draft location: `stories/s11-where-it-runs.yaml:29` (S11.09, "a live run recorded in the PR"). PR #252 ("The live own-server run needs a host…").
  - Why this matters: a tarball install, or a host without git, has no path, and the move is approval-required (D41), so it only fails later.
  - Question for planner: should a scripted own-server run against a local container acting as the SSH host be in the gate?

## Unresolved tensions

- **U1** — D45 says "Installing Cardea and running its wizard end to end is how the product is tested". The s11 release story's risk says "list only what passed live checks". Yet every live acceptance run in the repository is recorded as not done.
  - Draft location: `stories/s11-release.yaml:43`. `docs/first-receptionist.md:152` ("Status: not done"). `docs/handoff-epic-3.md:29` ("Results so far: none"). `docs/first-meeting.md:89` ("They have not been run against a real meeting"). PR #241 (S11.16 not run). PR #252 (S11.09 live not run). The epic `done_when` (`epic.yaml:20`) includes "forwards an existing number so screened callers reach one phone".
  - Tension: the first release (PANT-2704) would promise phone forwarding, meetings and own-server moves, and none of them has been proven live. No machine-readable record of live checks exists for the release notes to be checked against.
  - Question for planner: does PANT-2704 block on a live-check ledger, so that only features marked passed reach the notes? Or does the release say plainly "not run live" for each?

- **U2** — D76 says "The worst findings are fixed before release". The top findings are still open: f02 (19 personas) and f05 (15) wait on an operator decision, and f04 (15 personas, 13 blocked: Node, git and a terminal) is deferred to the setup product. 17 of 25 personas would create the receptionist, at 5.4 of 10 confidence.
  - Draft location: `docs/research/persona-sim.md:44,93,117-120`. `epic.yaml:57-58` (grill answer: "only the top ones block the release").
  - Tension: what "worst" means is not defined, so the release gate cannot be checked.
  - Question for planner: what threshold blocks PANT-2704 (for example, any finding with a blocked persona), and is f04 explicitly accepted for a first release whose operator is technical?

- **U3** — The browser wizard's "Skip to review" answers the recording question for the operator. `record: true` is sent without the recording step, its consent text or its retention text ever being shown. This conflicts with D51 ("nothing is recorded until the person at the terminal has answered"). It also conflicts with the step's own rule: "Preselected, never assumed: no `default`, so a run without the answer stops here".
  - Draft location: `apps/operator-ui/src/wizard/Wizard.tsx:193` (Skip to review: "each step's starting answers"). `apps/operator-ui/test/wizard/skip-to-review.test.tsx:129` (`record: true`). `apps/receptionist/src/wizard/steps/recording.ts:1-3,49-50`. Fix landed in PR #254 (PANT-2703).
  - Tension: the 4-step Ariadne result depends on skipping a question that D51 and D41 treat as one that must be answered.
  - Question for planner: should Skip to review stop at the recording step, or must the review show the consent text and need an explicit answer?

- **U4** — On 16 Dec the meeting path that worked live was a scratch bridge, not the repository's meet-browser adapter. That bridge carries Meet captions in, injects a fake microphone into the page, calls the talk API and calls a hosted TTS endpoint directly. The setup script for that live install imports `dist` internals and answers every confirmation with `confirm: async () => true, ask: async () => 'approve'`.
  - Draft location: the scratch bridge (`bridge.mjs`, `inject.js`, `stand-up.sh`) and the scratch setup script (`live-setup.mjs`) in the operator's scratch folder, outside the repository. Compare `apps/receptionist/src/adapters/channel/meet-browser/`.
  - Tension: D17 and D29 (everything behind adapters) and D41 (approvals by a human) apply to the product, yet the only live proof ran around both. The install also had no answers-file or scenario path for several receptionists and knowledge levels, so a scratch script had to call internals.
  - Question for planner: which story makes the 16 Dec path reproducible from the repository alone, with no internal imports and no approval bypass?

- **U5** — D45 says providers come from the wizard, so no plan lists provider sign-ups as an operator to-do. The live acceptance runs, however, are written as hand checklists "for the operator".
  - Draft location: `docs/first-receptionist.md:148-160`, `docs/first-meeting.md:87-97`, `stories/s11-one-phone.yaml:32`.
  - Tension: the operator's verdict is "all of this can be scripted". A hand checklist also depends on a human remembering to write results back, and on 16 Dec none were.
  - Question for planner: which parts truly need a person (only sincere consent, such as the operator's own phone answering)? Can the rest be a script that reads keys the wizard already holds?

## Convention violations

- **C1** — `scripts/verify` does not run the proofs this epic created. The install rehearsal (container mode), the persona simulation (even a small fake-model pass of the real path), the Ariadne wizard walk and contrast sweep, and the real-browser operator UI suites are all left out. `docs/operator-ui.md` says of the browser suites: "Both are run by hand. Neither is part of `npm test` or `scripts/verify`."
  - Draft location: `scripts/verify:35-74`. `docs/operator-ui.md:454`. `package.json:32` (`ui:e2e`).
  - Convention: `.claude/rules/pantheon-ways-of-working.md` §1.5 ("Absent evidence never counts as a pass") and §3 (gate "hitting all parts of the app").
  - Question for planner: which of these become verify steps, with a fixed time budget? Which go to a nightly gate lane, so they still run without a person?

- **C2** — Tickets were closed with a live acceptance criterion marked not run: PANT-2700 (S11.16) and PANT-2699 (S11.09 live part). PANT-2697 was closed on fallback-mode evidence for a container criterion.
  - Draft location: PR #241, PR #252, PR #235 body line 29.
  - Convention: ways of working §1.5. `memory: no-github-actions` (gate merges on evidence).
  - Question for planner: reopen these as "live proof pending", or split the live criterion into its own ticket that blocks PANT-2704?

- **C3** — D11 says each completed epic goes from `dev` to `main` with a full release, but `main` has never had a release. `origin/main` is 1694 commits behind `dev`, with no tags. S0 to S10 were never promoted. `scripts/release-dry-run:96` hard-codes `expected_version="0.1.0-dev.0"`, so the version bump that S11.24 requires breaks the verify step until it is changed.
  - Draft location: `stories/s11-release.yaml:19-26,34`. `scripts/release-dry-run:93-99`.
  - Convention: D11 (`02-decisions-and-open-questions.md:22`). CLAUDE.md process (D11, D43, D44).
  - Question for planner: is PANT-2704 one release covering eleven epics, and what full integration run backs it? Should the dry run read the version from `package.json`?

- **C4** — The persona findings table is stale. "Remaining findings, to be filed" carries no ticket ids, and row 7 (carrier key later) is still listed though PANT-2743 fixed it.
  - Draft location: `docs/research/persona-sim.md:111-139`.
  - Convention: ways of working §6 (track work and states on the ticket). The story's own scope ("the remaining findings filed as tickets … listed in the summary", `stories/s11-persona-sim.yaml:22`).
  - Question for planner: should the summary link each row to its ticket and state, so the release gate (U2) can read it?

## Posture mismatches

- **P1** — D45 makes "install and run the wizard end to end" the way the product is tested, and D9 says "easy to pull down and stand up". The suite instead tests by seams inside one process. No harness at the product boundary (a clean clone, the README, the built binary, the wizard with a phone, `cardea start`, a scripted call) runs on every PR. The pieces exist separately: `scripts/install-rehearsal`, `wizard-e2e/full-call.test.ts`, `apps/operator-ui/e2e/real-service.e2e.ts` and `scripts/smoke.mjs`.
  - Draft location: `epic.yaml:20` (`done_when`). `stories/s11-install-rehearsal.yaml`.
  - Posture reference: D45 (`02-decisions-and-open-questions.md:82`), D9.
  - Question for planner: should the s11 epic carry one "new operator" harness story that joins these pieces and gates the release?

- **P2** — The persona simulation is the only check that walks every wizard path, including phone, calendar, stack and where it runs. It is built to run by hand on a paid model, so the wizard's structure (refusals, dead ends, the steps that leave the wizard) has no deterministic regression check. The runner did measure several facts without the model: 5 runs did not reach the review, the existing numbers screen refused 7 personas, and the answers file was refused 3 times out of 5.
  - Draft location: `docs/research/persona-sim.md:40-44`. `stories/s11-persona-sim.yaml:39-40`.
  - Posture reference: D76 ("Ariadne adds hard numbers … that do not depend on a model's opinion", `epic.yaml:58`).
  - Question for planner: can these runner-measured facts run in verify with fixed persona answers (no model), keeping the model only for wording?

## Notes

- Proof that does exist and should be kept: `wizard-e2e/full-call.test.ts` (setup, start, signed fake-carrier call, forward or message) and `phone/meeting-join.service.test.ts` in verify; `apps/operator-ui/e2e/real-service.e2e.ts` (a real browser against `cardea start`, by hand); `scripts/smoke.mjs` (built binary, init, start, health, in verify); the S11.04 to S11.07 and S11.25 to S11.29 wizard tests in verify.
- The company assistant study (PANT-2701) is research only and needs no end-to-end proof. D78 has answered it.
- The live-test evidence this record cites was read from the operator's scratch directory. Nothing personal from it is copied here.
- Nothing was run for this pass: the worktree has no `node_modules` and the host load was about 25.

## Out of scope (this pass)

Grill does NOT propose solutions, score quality, gate work, or prioritize findings. Each finding ends with a question for the planner; the planner's job is to revise the draft (or document accepted deviations) before stories are written.
