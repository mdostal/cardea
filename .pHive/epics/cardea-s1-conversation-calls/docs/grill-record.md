# Grill Record — cardea-s1-conversation-calls

**Source draft:** `.pHive/epics/cardea-s1-conversation-calls/docs/first-receptionist-plan.md` and `docs/operator-ui-plan.md` (with `epic.yaml` and `stories/*.yaml`), grilled against the code on `dev` at `658cd354`
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass, focused by the operator's verdict after the 16 Dec live test: "all of this can be scripted and tested")
**round_number:** 1
**unresolved_count:** 15
**Generated:** 2026-12-16T12:50:00-06:00

The question asked of every story and done ticket: is there a scripted, automated test that proves the behaviour end to end, from the operator's point of view (a scripted caller against a local fake carrier hears a screening answer; the live view shows it; takeover works; approvals take effect only from the terminal)? Missing proof is an open finding even when the ticket is done. Story tickets: `s1-*` are PANT-2283 to PANT-2298, `ui-*` PANT-2303 to PANT-2317 (epic PANT-2193); the ones cited are `done` in Multica.

What is well proven, for calibration: an in-process run of setup, `cardea start`, a fake carrier call, screening, forward with whisper accept, message taken and `cardea messages list` (`apps/receptionist/test/wizard-e2e/full-call.test.ts`); the event stream, takeover and recording controls of a live call over the real operator API and HTTP MCP (`test/live/takeover-phone.test.ts`, `test/live/browser-session.test.ts:89`, `:128`); a paired browser being refused approval-required changes (`test/live/browser-session.test.ts:269`). The findings below are the gaps around that core.

## Summary

- Vocabulary mismatches: 2 findings
- Hidden assumptions: 4 findings
- Unresolved tensions: 4 findings
- Convention violations: 3 findings
- Posture mismatches: 2 findings

## Vocabulary mismatches

- **V1** — "Done" for the first receptionist means merged, not accepted.
  - Draft location: `first-receptionist-plan.md:15` (definition of done: the acceptance checklist ticked, "with … the three manual 'talk to it' checks recorded (terminal, browser voice, one real call)"); `stories/s1-wizard-e2e.yaml:91` (the manual checklist ticked in the PR); `epic.yaml` `done_when` ("takes a real phone call")
  - Evidence: `docs/first-receptionist.md:150-152`: "**Status: not done.** It has not been run against real providers." PANT-2298 (`s1-wizard-e2e`) is `done`. `docs/handoff-epic-3.md:20` and `docs/handoff-epic-4.md:21` both say the release waits for "the operator's first real call". D23's release gate has never been met, and nothing scripted stands in for it.
  - Question for planner: Is the acceptance run a ticket of its own that blocks the release, and which of its nine steps (`docs/first-receptionist.md:154-162`) become scripted checks against fakes (all of them can, except the real carrier leg)?

- **V2** — "Talk to the receptionist by voice" (goal 1, D39) means talking to a JSON file, not to the receptionist the wizard built.
  - Draft location: `first-receptionist-plan.md:9` and `:121` (`cardea start` supervises the LiveKit server and worker and serves the page); story `s1-livekit-runtime` (PANT-2292)
  - Evidence: `src/operations/interactive/talk-voice.ts:6-7` and `:99-104`: `cardea talk --voice` refuses without `--config <file>`, takes the model from `CARDEA_TALK_*` and the speech key from `OPENAI_API_KEY`. `README.md:298-305`: the wizard's speech key and `serverBinary` are "stored but not read"; "`cardea start` does not open the voice page yet". `src/core/stored-talk.ts:87`, `src/core/start-hooks.ts:27` agree. The voice tests use a fake LiveKit child (`test/support/fake-livekit-child.mjs`).
  - Question for planner: Is goal 1 met? If not, which story owns "the wizard-built receptionist answers by voice on this machine, from `cardea start`, with nothing in the environment", and what scripted test proves it?

## Hidden assumptions

- **H1** — Every end-to-end test assumes the model answers with the fixture's decisions.
  - Draft location: `first-receptionist-plan.md:252` (risk 8, "contract tests with the SDK's mock model pin the behaviour"); stories `s1-llm-ai-sdk` (PANT-2289), `s1-console-channel` (PANT-2290)
  - Evidence: `test/support/fake-providers.ts:211-233` replaces `llm.openai` with `scriptedLlm`; `full-call.test.ts:28-35` feeds fixture decisions; `cardea talk --script` replays them (`src/channels/scripted.ts:113`, `:250`). No test sends the real adapter's rendered prompt and decision schema through a whole screening call and receives realistic, imperfect model output (a missing fact, a question and a `take_message` in one turn, an empty `say`). The real-model checks of 13 to 16 Dec were run by hand from scratch scripts: a terminal driver for `cardea talk` and a logging proxy in front of the model (`$PANTHEON_ROOT/scratch/cardea/first-test/`).
  - Why this matters: the screening outcome depends on what a real model returns for the real prompt; a fixture cannot drift, a model can.
  - Question for planner: Should there be a recorded-model tier (real responses captured once by a committed recorder, replayed by a loopback OpenAI-compatible fake through the real adapter in `verify`), plus an opt-in live run that reports per model?

- **H2** — The draft assumes the receptionist always says something; several paths go silent.
  - Draft location: `first-receptionist-plan.md:249` (risk 5: "a short filler phrase after a set delay" as the fallback for dead air) and `:252` (risk 8: "then a scripted safe line and take-message"); stories `s1-engine-turn-loop` (PANT-2284), `s1-carrier-speech-runtime` (PANT-2288), `s1-phone-twilio` (PANT-2295), `s1-livekit-runtime` (PANT-2292), `s1-plivo`
  - Evidence (code read; no test exercises any of these from the caller's side):
    - An empty reply passes: `say` is `z.string().max(600)` with no minimum (`packages/conversation/src/loop/actions.ts:54`, `:90`), and the runtime drops empty text (`src/adapters/voice-runtime/carrier-speech/session.ts:210`), so the caller hears nothing and the call waits for the silence limit.
    - A turn that throws ends the call with no spoken line: `carrier-speech/session.ts:217` (`turn_failed`, handoff `end`, no closing line), `livekit/session.ts:151`, `livekit/bridge.ts:80`.
    - On Plivo, a speech-to-text or text-to-speech failure closes the media socket with 1011 and nothing said (`src/adapters/channel/phone-plivo/media.ts:104`, `:164`).
    - No filler line exists while the model thinks (no such line in `src/`), although risk 5 names it.
    - An unreadable recording choice or a full receptionist answers busy with no explanation (`src/adapters/channel/phone-twilio/handlers.ts:511`, `:517`).
    - The test of a failing model on a phone call asserts only the service log, not what the caller hears (`test/wizard-e2e/model-failure.test.ts:72-96`); the engine's apology line (`packages/conversation/src/loop/conversation.ts:550`) is never checked at the carrier.
  - Why this matters: the 16 Dec live test "went quiet without saying why"; a caller cannot tell a thinking receptionist from a dead line.
  - Question for planner: Is "never silent" a rule of the engine and every runtime (every end or failure speaks a fixed line first; an empty reply is replaced; a filler after a set delay), and is it proven per runtime by a scripted caller that asserts what it heard?

- **H3** — The fakes are assumed to match the real carrier because they were written from its documentation.
  - Draft location: `first-receptionist-plan.md:248` (risk 4: "the first task … is a recorded manual spike against a real call to fix the codec"); stories `s1-carrier-speech-runtime`, `s1-phone-twilio`, `s1-plivo`
  - Evidence: `test/adapters/carrier-speech/codec.test.ts:1-3` ("the documented … messages"); `test/support/fake-carrier.ts`, `fake-relay.ts`, `fake-twilio-http.ts` are hand-written. No recording of a real relay or media-stream session is committed, and the same fakes drive adapter and acceptance tests.
  - Question for planner: Where is the recorded spike, and should a sanitised real session per carrier be committed and replayed so that a fake that disagrees with it fails?

- **H4** — The calls tests assume the in-process service is the service an operator runs.
  - Draft location: `first-receptionist-plan.md:274` ("Voice and phone stories carry a scripted fake so `scripts/verify` exercises them"); stories `s1-wizard-e2e` (PANT-2298), `s1-public-endpoint-binding` (PANT-2294), `s1-tunnel` (PANT-2291)
  - Evidence: every call test builds the CLI and service in process with `CliSeams` that swap adapters, start hooks (`phoneStartHook({ cloudflared: … })`), listeners and the logger (`test/support/fake-providers.ts:245-256`; `test/support/live-phone.ts:1-4`). `scripts/verify:58-64` runs `smoke`, `smoke-service` and `acceptance-memory`; none places a call against the built `cardea start`. The production wiring (`src/cli/main.ts`, `src/core/start-hooks.ts`) is never on a tested call path.
  - Question for planner: Should an out-of-process acceptance (`scripts/acceptance-calls.mjs` beside `acceptance-memory.mjs`) spawn the built binary on a fresh home and place scripted calls through loopback fakes, as the operator would run it?

## Unresolved tensions

- **U1** — D47 says every conversation on every channel publishes one stream the operator watches; local conversations run where the live view cannot see them.
  - Draft location: `operator-ui-plan.md` §2.1 (lines 22–33); D47
  - Evidence: `cardea talk` and `cardea talk --voice` run inside their own process (`docs/takeover.md:43`, `README.md:305`), so the operator UI of `cardea start` neither shows nor can take over them. The UI talk page does run in the service. The 16 Dec meeting path had no live view at all.
  - Question for planner: Do local voice and terminal conversations move into the running service (attach as clients), or are they an accepted exception written into D47?

- **U2** — D27 parity against live-call operations that cannot work on two of their surfaces.
  - Draft location: `operator-ui-plan.md` §4 (MCP proposal) and §2.2 (`cardea calls live`, `cardea calls events --follow`); stories `ui-takeover-ops` (PANT-2311), `s1-recording-minimum` (PANT-2296)
  - Evidence: `cardea calls say|take|release|forward|end`, `recording-stop|start` and stdio `cardea mcp` always fail with "this process runs none" (`src/operations/ops/calls-live.ts:29`, `src/operations/ops/calls-recording.ts:48`, `:88`); `cardea calls live` lists nothing. An operator at a terminal cannot end a call or stop a recording without hand-writing HTTP calls with the token. The parity test is green (see the foundation record, V1).
  - Question for planner: Should the CLI and stdio MCP forward live operations to the running service on loopback, or should these be written exclusions on those surfaces?

- **U3** — D24/D25 ("three phone carriers built and passing the same suites; three providers each for speech-to-text, text-to-speech and the LLM") against what exists.
  - Draft location: `epic.yaml` `done_when`; `first-receptionist-plan.md` §8; D71
  - Evidence: two carriers (`src/adapters/numbers/twilio`, `src/adapters/numbers/plivo`); no `stt` adapters; the Plivo path's speech is one fixed vendor inside the channel (see P1). D71 reorders the carriers but does not drop the third.
  - Question for planner: Does the first release still need three carriers and three speech providers each, or is that formally moved after the release?

- **U4** — The operator UI's gate is component tests on fixtures; the one test that shows the operator's real view is outside the gate.
  - Draft location: `operator-ui-plan.md:88` ("A scripted Playwright smoke … is optional evidence … not part of `verify`") and `:365`
  - Evidence: `apps/operator-ui/e2e/real-service.e2e.ts:1-7`, `:87` (a paired browser watches, takes over, speaks, releases, puts through and ends a call against `cardea start` with a fake carrier) runs only by hand with a browser path; `apps/operator-ui/e2e/smoke.spec.ts:4` exits 0 when no browser is installed. Component tests (`apps/operator-ui/test/live/*`) use a fake operations client and recorded events. On 16 Dec the UI was checked again by hand through scratch browser scripts.
  - Question for planner: Is the real-browser run part of the gate (a browser pinned with the install, a failure when it cannot run), and does it cover the live panel for a call that the scripted caller is placing at the same moment?

## Convention violations

- **C1** — D45: the voice path takes its provider key and binary from the environment.
  - Draft location: `first-receptionist-plan.md` §5 steps 7 (browser voice in the wizard)
  - Convention: D45 (providers are set up in the wizard; nothing is an operator prerequisite); `CLAUDE.md` "Providers come from the wizard"
  - Evidence: `README.md:302-303` (`OPENAI_API_KEY`, `CARDEA_TALK_*`, `CARDEA_LIVEKIT_SERVER`); `src/operations/interactive/talk-voice.ts:6-7`, `:71`.
  - Question for planner: Align (read the wizard-stored values, no environment), or record the deviation with a date by which it ends?

- **C2** — Live-path glue lived outside the repository, with no fake and no test.
  - Draft location: `first-receptionist-plan.md:274` (every voice and phone story carries a scripted fake run by `verify`)
  - Convention: `CLAUDE.md` (D27, D29: wrap behind adapters; D44: test locally); the operator's 16 Dec verdict
  - Evidence: what the operator used on 13 to 16 Dec, under `$PANTHEON_ROOT/scratch/cardea/`: `first-meeting/bridge/` (meeting captions in, this epic's `talk.*` operations over the operator API, a vendor text-to-speech call, audio injected into the meeting tab), `first-meeting/run/` (setup driving `dist` internals with confirmations forced true), `first-test/` (a terminal driver for `cardea talk`, a model logging proxy, browser scripts for the UI and hand-made attack, loop and stop conversations). The meeting joiner itself is epic s2's, but the voice loop it needed (speech in, engine turn, speech out, live view) is this epic's and has no in-repo implementation for that path.
  - Question for planner: Which of these pieces become in-repo adapters or test fixtures (the attack and loop conversations are ready-made fixtures), and which epic owns each?

- **C3** — Story and epic files do not record what is done or how it was proven.
  - Draft location: `epic.yaml:3` (`status: in_planning`, "run /plugin-hive:plan in full before executing"); all 33 `stories/*.yaml` carry `status: pending`
  - Convention: `.claude/rules/pantheon-ways-of-working.md` §1 step 3 and §2 ("list every acceptance criterion with exact verification commands and pass/fail results")
  - Question for planner: Same question as the foundation record C1: which record is authoritative, and where does each done story name its proving test?

## Posture mismatches

- **P1** — D17 (every external capability behind interchangeable adapters) is bypassed on the first carrier's speech path.
  - Draft location: `first-receptionist-plan.md` §8 ("speech settings live inside the voice runtime's settings this weekend … Splitting them into `stt` and `tts` adapters comes with Pipecat"); D71 made Plivo the first carrier afterwards
  - Evidence: `src/adapters/channel/phone-plivo/media.ts:14-82` hard-codes one speech vendor's endpoints and models inside the channel adapter; `tts` adapters exist (`src/adapters/tts/`) and are used for meetings (`src/meetings/hosted.ts:26`) but not here; the LiveKit local voice uses its own plugin speech, one provider only. On 16 Dec the operator's chosen voice provider had to be called from a scratch script.
  - Posture reference: D16–D19, D24, D33; `CLAUDE.md` "Keep the adapter pattern in everything new"
  - Question for planner: Should every live path resolve `stt` and `tts` through the registry (chosen in the wizard, swappable in settings, with a conformance suite), with the Plivo vendor as one adapter among them?

- **P2** — D38's standing adversarial suite is run only for the code-enforced cases, with a model that cannot misbehave in new ways.
  - Draft location: `first-receptionist-plan.md:253` (risk 9: "the model-dependent and monitor cases … stay required before the release"); `docs/research/conversation-safety-test-catalogue.md:148-154` ("runs against every voice runtime and model pair … failure budget … a pair over budget is marked unsafe and is not selectable by the wizard"); story `s1-safety-minimum` (PANT-2297)
  - Evidence: no runner, budget or wizard gate for the R and M cases exists in `apps/`, `packages/` or `scripts/`; the catalogue's results table covers code-enforced cases over text channels (`:119-121`). The attack, loop and stop conversations of 13 Dec were run by hand from scratch files.
  - Posture reference: D38, D42
  - Question for planner: Is the R/M run (scripted callers × configured runtime and model pairs, failure budget, stored with the rules hash) a release blocker as risk 9 says, and where does it run, given that it needs a real model?

## Notes

- Ticket statuses were read from Multica for PANT-2243, 2248, 2292, 2295, 2297, 2298 and 2311 (all `done`).
- Out-of-repository files were read only to learn what the live path used; no personal values from them appear here.
- No test was run in this pass (the worktree has no installed dependencies). H2's silent paths are from reading the code; each names the line, and a scripted caller per runtime would confirm or refute it.
- The meeting-specific failures of 16 Dec (no greeting for a second account, not hearing the operator, duplicate participant, no picture) belong to the meetings epic and its tickets PANT-2757 to PANT-2767; only their dependence on this epic's voice loop is recorded here (C2).

## Out of scope (this pass)

Grill does NOT propose solutions, score quality, gate work, or prioritize findings. Each finding ends with a question for the planner; the planner's job is to revise the draft (or document accepted deviations) before stories are written.
