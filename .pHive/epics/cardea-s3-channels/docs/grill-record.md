# Grill Record — cardea-s3-channels

**Source draft:** `.pHive/epics/cardea-s3-channels/docs/channels-plan.md`, `epic.yaml`, `stories/c4-*.yaml`, and the code they shipped on `dev` at `658cd354` (tickets PANT-2410 to PANT-2419, PANT-2520, PANT-2522; grill ticket PANT-2777)
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass; focus set by PANT-2777: a live test on 16 Dec ran through scratch scripts outside the repository, so every done story is asked for a scripted end-to-end proof from the operator's and the caller's side)
**round_number:** 1
**unresolved_count:** 8
**Generated:** 2026-12-16T00:00:00Z

This record replaces the planning-time grill of 2026-12-13 (28 findings, all answered before build). This pass grills what was built against what is proven.

## Summary

- Vocabulary mismatches: 2 findings
- Hidden assumptions: 2 findings
- Unresolved tensions: 2 findings
- Convention violations: 1 finding
- Posture mismatches: 1 finding

What holds: the channels acceptance (`apps/receptionist/test/acceptance/channels.test.ts`, C4.94) runs the real service as `cardea init`, `cardea channels connect` and `cardea start` build it, with only the far end of each wire faked. It covers five channels on one receptionist, linking by operator approval and by pairing code, and memory after linking. Two receptionists of one install are covered in `channels-isolation.test.ts` (C4.98). Slack and Discord also have loopback tests through the vendors' own clients (`slack/real-client.test.ts`, added after PANT-2520). Telegram's fake answers at the HTTP level. Those parts are not findings.

## Vocabulary mismatches

- **V1** — The epic and story records say "not built". The tickets and the code say "built and done".
  - Draft location: `epic.yaml:3` (`status: planned … build starts when the story tickets are picked up`). Every `stories/c4-*.yaml:4` has `status: pending`.
  - Reference: PANT-2410 to PANT-2419 are all `done` in Multica. `apps/receptionist/src/adapters/channel/{slack,telegram,discord,a2a}` are on `dev`.
  - Question for planner: which record is canonical for "done": the story YAML (CLAUDE.md calls it the source of truth) or the ticket? And what keeps the two in step, so that a grill or a release reads the right state?

- **V2** — "Contact" means one record per receptionist in the plan, but one identity per install since D58.
  - Draft location: `docs/channels-plan.md:29` ("Memory | Keyed on contact and receptionist") and `:57` (contact resolver "per receptionist"). The code says the same at `apps/receptionist/src/knowledge/contact-links.ts:9` ("The rows live in the receptionist's own file, so a link means nothing to another receptionist (D10)").
  - Reference: D58 (`docs/deep-dive/02-decisions-and-open-questions.md:108`: "this changes to one contact identity per install"). `.pHive/CONTEXT.md` "Contact" still says "one record per receptionist".
  - Question for planner: is a channel link a fact about the install's contact (D58) or about one receptionist (D10 as written)? Should the plan, CONTEXT.md and the code comment say so in one wording?

## Hidden assumptions

- **H1** — The plan assumes that "the model was given the memory" proves "the receptionist remembers across channels".
  - Draft location: `apps/receptionist/test/acceptance/channels-run.ts:40-44`. The fake brain answers "You told me about the garden plan." only when `memoryText(req)` contains it. The epic's `done_when` (`epic.yaml`: "a linked contact has one memory across voice and text") is proven at that level only.
  - Why this matters: the 16 Dec live test showed that wiring tests pass while the live receptionist fails. The memory study measured real models refusing to answer from memory they were given (PANT-2603). Nothing in this epic records a real-model run of "said on the phone, asked on a text channel".
  - Question for planner: what scripted run, with a real model and kept results, proves that cross-channel memory is used in the reply? And where does its result live?

- **H2** — The plan assumes the fakes behave like the real platforms. No live-platform check is recorded.
  - Draft location: the `c4-slack-adapter`, `c4-telegram-adapter` and `c4-discord-adapter` stories, and `c4-channels-acceptance.yaml` (every criterion is an offline test).
  - Why this matters: PANT-2520 ("Slack socket mode never hands a message to the receptionist") and PANT-2522 ("a text channel whose sign-in is refused is shown as running") were found after C4 was closed with a green acceptance. Both were invisible to the fakes. Only Slack and Discord gained a production-client test. A2A is proven only against a plain HTTP client of the repository's own making.
  - Question for planner: what is the scripted, repeatable smoke against each real platform, run by the operator with keys from the wizard? Which adapters still have no test of their production client path?

## Unresolved tensions

- **U1** — With install-wide memory on by default, a link made at one receptionist is invisible at another. The same person is then known on the phone at receptionist B but a stranger on Slack at B.
  - Draft location: `apps/receptionist/src/knowledge/contact-links.ts:9`. The only test, `apps/receptionist/test/channels/shared-memory/two-receptionists.test.ts:11`, turns `callers.shared_memory` off before it checks isolation. The default (on, D58) has no cross-receptionist channel test.
  - Tension: D32 keys identity on contact and receptionist. D58 keys it on contact and install, and makes shared caller memory the default.
  - Question for planner: under the D58 default, does a link at A resolve the same person at B? Which scripted test pins the answer?

- **U2** — The operator has no scripted way to play a returning, vouched contact on a text channel or the phone. So cross-channel memory can only be checked with real accounts or inside vitest rigs.
  - Draft location: `apps/receptionist/src/cli/commands/talk.ts:35` (`--caller`: "memory follows this label"). `apps/receptionist/src/channels/local/adapter.ts:53` and `channels/console/adapter.ts:45` make every such contact `claimed`. `apps/receptionist/src/calls/card-queue.ts:61` remembers only `carrier_attested` or `verified` calls.
  - Tension: D42 (assurance comes from the channel) against the operator's verdict of 16 Dec ("all of this can be scripted and tested").
  - Question for planner: what scripted caller, attested in a way the D42 rules allow (for example the fake carrier on loopback in a test home), can the operator run against an install? And is the `--caller` help text wrong?

## Convention violations

- **C1** — The channel order in the plan predates D54. The plan still builds and describes Slack, Telegram and Discord as the next channels.
  - Draft location: `docs/channels-plan.md` (Slack first, then two more); `epic.yaml` `done_when` ("three text channels (Slack and two more)").
  - Convention: D54 (`02-decisions-and-open-questions.md:100`) makes LinkedIn and Gmail the next channels, business first, operator-only at the start. The Gmail and LinkedIn work landed under another epic (PANT-2629).
  - Question for planner: should the plan record that D54 reordered it, and say which epic owns the message-kind conformance for the Gmail and LinkedIn adapters?

## Posture mismatches

- **P1** — The channel proofs exist only as vitest rigs that build the service in-process. There is no operator-runnable acceptance command for channels, as `npm run acceptance:memory` is for epic 5.
  - Draft location: `c4-channels-acceptance.yaml` (C4.94 to C4.99 are vitest files). `apps/receptionist/test/acceptance/channels-rig.ts:1-6`.
  - Posture reference: KICKOFF and D44: `scripts/verify` is the developer's gate, and the operator acts from the CLI (D27). PANT-2777: the live path ran through scratch scripts.
  - Question for planner: should channel acceptance be a script under `scripts/` that runs the built binary as a served process? Should it be in `scripts/verify`, so the operator and the gate run the same proof?

## Notes

- `test/control/confirm.test.ts`, `test/control/mcp-http.test.ts` and `test/operations/thin-wrappers.test.ts` are cited without the `apps/receptionist/` prefix. The files exist under that prefix.
- Running a single vitest file was not possible in this worktree: it has no `node_modules`, and `npm ci` was out of scope. Every finding comes from reading the code and the records.

## Out of scope (this pass)

Grill does NOT propose solutions, score quality, gate work, or prioritize findings. Each finding ends with a question for the planner. The planner revises the draft, or documents accepted deviations, before stories are written.
