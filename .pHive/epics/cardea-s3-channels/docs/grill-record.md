# Grill record: text channels and agent-to-agent

- **Source draft:** `docs/channels-plan.md`, `epic.yaml` and `stories/c4-*.yaml` at commit `3ce0c48` (ticket PANT-2195)
- **round_number:** 1
- **unresolved_count:** 0 blocking; 1 left with the operator as a question (P1, question Q4); 1 accepted as a risk (C18)
- **Generated:** 2026-12-13
- **Reviewer:** an independent read-only review of the draft against the code on `dev` at `7a533e1`. Each finding is scored 0 to 100; 80 or higher blocks. The answers were written after `dev` moved to `0c47ea0`, which was merged into the planning branch and checked again (it took receptionist migration `0009`).

## Summary

28 findings (the reviewer's headline said 25; its report lists 28, all answered here). Five blocked (V1, V2, H1, V3, C1); all five are fixed in the plan and the stories. Twenty-one more are fixed, one is left to the operator (P1) and one is accepted as a risk (C18). The story count stays at 10; acceptance criteria went from 98 to 102 (one new in the contract story, one in the channel settings story, two in the linking story), and the numbering after C4.11 moved with them. No story ticket existed when the numbers changed.

| Id | Score | Finding in one line | Answer |
|---|---|---|---|
| V1 | 95 | The public mount serves a bound route only through the one chosen `channel` adapter, so a second channel's route would be refused | fixed |
| V2 | 90 | `agent-card.json` is not a legal route suffix (no dot allowed) | fixed |
| H1 | 90 | Nothing starts a list of channels today, and no story owned the code that would | fixed |
| V3 | 88 | Protected settings keys work the opposite way to what the draft said | fixed |
| C1 | 85 | The linking story used a setting and notices owned by a story it did not depend on | fixed |
| T1 | 78 | A pairing code links whoever keys it, so a caller can be talked into linking someone else's chat account | fixed |
| V4 | 75 | "Failures from one address" cannot be built: the public request carries no remote address | fixed |
| T2 | 72 | An A2A peer could use the `link` and `unlink` words | fixed |
| H2 | 72 | The pairing "turn filter" had no mechanism; key presses arrive one per turn | fixed |
| C2 | 70 | Stories of one wave would edit the same test files, migration numbers and doc | fixed |
| V5 | 65 | The parity test path and the exclusion files were named wrongly | fixed |
| C3 | 65 | `a2a.peers.add` printing a token conflicts with "no operation returns a token" | fixed |
| C4 | 62 | Erase criteria depended on an operation that does not exist | fixed |
| C5 | 60 | Falling back to WhatsApp or Google Chat contradicts question Q1 and D45 | fixed |
| C6 | 58 | The `unlink` word had a criterion but no scope sentence | fixed |
| C7 | 55 | Two criteria named "operation output" without naming an operation | fixed |
| C8 | 55 | Daily flood counters against "no session state survives a restart" | fixed |
| C9 | 52 | Recording on text sessions was not stated | fixed |
| C10 | 50 | A Slack notice destination is a raw platform id, against "no raw id is stored" | fixed |
| C11 | 45 | The agent card had two sources for its content | fixed |
| C12 | 42 | Idle and limit ends had no `EndHow` | fixed |
| C13 | 40 | A shared-memory criterion needed a `claimed` text channel that no adapter provides | fixed |
| C14 | 40 | A guard-test criterion could not be written as stated | fixed |
| C15 | 40 | Who wires the resolver into the phone channel was not said | fixed |
| P1 | 40 | A2A moved from the operator surface (outline) to the public listener without asking | operator question Q4 |
| C16 | 35 | `critical_path` listed one of two parallel adapters; one test path had no key file | fixed |
| C17 | 35 | "Growing delay" criteria named no clock; "express is not a dependency" was too wide | fixed |
| C18 | 30 | The Slack and channel settings stories are very large | accepted as a risk |

Ids and scores are the reviewer's.

## Vocabulary mismatches

- **V1 (95, blocking).** Location: plan section 2 ("use this as it is"), 4.2; `c4-channels-settings-ops`. Reference: `apps/receptionist/src/public/mount.ts:185-215` resolves a binding to `deps.resolve(binding.scopeId, adapter.capability)` and refuses when the resolved adapter id differs from the binding's; `core/main.ts` wires `resolve` to one instance per receptionist and capability. Fix: `c4-channels-settings-ops` changes the app's lookup so that a binding whose adapter id is an entry of `channels` is served by that running instance, and any other binding is looked up as today; the engine's resolver is untouched. A new criterion (`test/public/mount-channels.test.ts`) covers a phone route, a connected text channel's route and a stale binding. Plan section 2 is corrected.
- **V2 (90, blocking).** Reference: `packages/conversation/src/route-grammar.ts:14`, `/^[a-z0-9-]{1,32}$/`. Fix: the card is `GET /hooks/<routeId>/agent-card`, served as JSON, in the plan and the A2A story.
- **V3 (88, blocking).** Reference: `settings/service.ts:525-537` and `settings/protected.ts`: a protected key is settable, takes effect at the CLI prompt, and only creates a pending approval over the API and MCP; a key outside the settable list is refused with "is not a setting that can be set". Fix: `notices.include_summary` and `identity.self_pairing` are protected keys in new blocks `notices` and `identity`; `channels` is not settable and only the `channels.*` operations write it. "Names the operation to use" and "the notices operation" are gone. Plan 4.2 and 4.9 and both stories' criteria say what each surface does.
- **V4 (75).** Reference: `contracts/public-routes.ts:7`, `PublicRequest` has no remote address. Fix: A2A failures are counted per bound route on an injected clock; over 10 a minute, failing requests get 429 and valid tokens are still served.
- **V5 (65).** Reference: the parity test is `apps/receptionist/test/control/parity.test.ts`; surface exclusions are in `src/control/exclusions.ts`, CLI-only commands in `src/operations/exclusions.ts`. Fix: every story names these; each asserts its own operations in its own test file.

## Hidden assumptions

- **H1 (90, blocking).** Reference: the phone channel starts inside its descriptor's `create()` (`adapters/channel/phone-twilio/descriptor.ts:131-160`); `core/main.ts` has no loop over channels. Question: what code starts the entries of `channels`, and who writes `run`? Fix: `c4-channels-settings-ops` owns one new module, `apps/receptionist/src/channels/connected.ts`, which creates each entry's adapter, calls its `run`, keeps the instances by adapter id and takes `resolveContact` as an injected function (identity until the linking story supplies the real one). The contract is restated: platform code writes `MessageChannelParts`; `runTextChannel(parts, deps)` returns the complete adapter with the one `run`. The key file that did not exist (`phone/start-hook.ts`) is removed.
- **H2 (72).** Reference: `adapters/voice-runtime/carrier-speech/session.ts:220-246`: each key press is its own `dtmf` turn, with a limit of 30 a minute by default (`packages/conversation/src/safety-types.ts:87`). Fix: one wrapper around the turn handler, `channels/pairing-filter.ts`, next to the recording wrapper; a star opens it, it holds the next six digit turns within 20 seconds on the injected clock, and spoken codes are not accepted. Eight presses fit the limit.
- **C9 (52).** Reference: `recording/host.ts` (a receptionist whose recording question is unanswered takes no session; audio only on audio-capable channels), `recording/paths.ts:6`. Fix: `RecordingPath` gains `text`; text sessions are transcript only and the unanswered rule applies; one new criterion in the contract story.
- **C11 (45).** Fix: the card is built from the settings of `channel.a2a` (name and description) and the endpoint from the bound route and the public address; with no public address it is not served and `doctor` says so.
- **C15 (40).** Fix: the linking story hands the resolver in through the phone descriptor's wiring in `core/main.ts` and calls it in `adapters/channel/phone-twilio/handlers.ts`; both are key files.

## Unresolved tensions

- **T1 (78).** Tension: "a code proved on both channels" against a caller who is told by someone else to key a code. Fix: after a matching code the caller hears a fixed line saying a chat account asked to be linked to this phone and that pressing 1 links it; only a keyed 1 within 20 seconds links. A hostile-case criterion covers hanging up, saying yes, keying 2 and waiting. Risk 12 is added.
- **T2 (72).** Fix: the identity declares `selfPairing`; the A2A adapter declares false; `link` and `unlink` from such an identity are ordinary text. One new criterion.
- **C8 (55).** Fix: the flood counters are in memory, keyed on the author's own contact id, and start again after a restart; the plan says this is accepted because the caps guard cost and are not a ban.
- **C10 (50).** Fix: the notice destination is kept with the channel's secrets, not in settings; the identity scan criterion now covers the settings document too.
- **P1 (40).** The outline said A2A is exposed "on the operator-controlled surface"; the plan serves peers on the public listener under the receptionist's bound route, because the operator listener carries the control API. Left to the operator: question Q4 now asks this in so many words. The five root paths the existing "no a2a route on either listener" test probes stay 404, so that test is unchanged.

## Convention violations

- **C1 (85, blocking).** Fix: `c4-contact-identity-linking` depends on `c4-channels-settings-ops` in the story, `epic.yaml` and the plan table. The channel settings story adds the `notices` key and the dispatcher; the linking story adds `identity.self_pairing` and its protected block.
- **C2 (70).** Fix: the conformance runner discovers one harness file per adapter; each story has its own surface test; migration numbers are assigned (`0010_contact_links`, `0011_a2a_peers`, since `dev` took `0009` on 2026-12-13); `docs/channels.md` has one headed section per story. What cannot be split is named in plan section 6: the `ContactIdKind` union, the adapter list, the operator route snapshot, the command map in `thin-wrappers.test.ts` and the inputs in `confirm.test.ts` hold one line per item, and each story adds only its own lines after merging `origin/dev`.
- **C3 (65).** Reference: `operations/ops/token.ts`, "never the token"; `token show` is a CLI-only command with a written exclusion. Fix: `a2a.peers.add` and `rotate` return the peer id only; `cardea a2a peers token` makes and prints the token once in an interactive terminal and is listed in `COMMAND_EXCLUSIONS`.
- **C4 (62).** Reference: no operation in `operations/ops/` erases one person. Fix: the conditional sentences are deleted; `removeForContact` ships with a unit criterion; the acceptance criterion proves the function and requires a handoff line naming who must call it.
- **C5 (60).** Fix: a failed build-time check for Telegram or Discord stops the story with `needs-operator`; no substitute platform is named anywhere. Telegram is long polling only; if the SDK's adapter cannot poll, the story polls the Bot API itself inside the boundary.
- **C6 (58).** Fix: scope sentence added (self-`unlink` works only for a link made by pairing, with the setting on or off).
- **C7 (55).** Fix: both criteria name the `calls` operations' `untrusted` field.
- **C12 (42).** Fix: no `EndHow` is added; idle and drain use `caller_hung_up`, operator end `operator_ended`, everything else `engine`.
- **C13 (40), C14 (40).** Fix: the scripted text adapter takes its assurance as an option; the guard-test criterion is now "the resolver was called exactly once before `begin`" for a text session and a phone call.
- **C16 (35), C17 (35).** Fix: `critical_path` carries a note that the channel settings story and Discord run beside it; `apps/operator-ui/src/live/` is a key file of the acceptance story; reconnect criteria name the injected clock; the Express criterion reads "`express` is not named in any workspace's `package.json`".
- **C18 (30).** Accepted as risk 13. Each of the two stories names the part a builder may split off (webhook mode; notices) and the part that must stay.

## What the reviewer could not check

- The npm facts in plan section 2 (no network in the review). They were read with `npm view` on 2026-12-13 by the author and are re-checked by each story at build time.
- That `defineConformance` fits a runner that discovers one harness file per adapter (now in the plan's "Not verified" list).
- The layout of the secret namespace, and whether the engine's resolver could hold several instances of one capability (the fix for V1 does not need it).
- What `calls list` prints for a channel today (the acceptance story covers it).
