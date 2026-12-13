# Grill record: deeper memory, response rules and receptionist types

- **Source draft:** `docs/memory-rules-plan.md`, `epic.yaml` and `stories/m5-*.yaml` at commit `40401eb` (ticket PANT-2196)
- **round_number:** 1
- **unresolved_count:** 0 blocking; 3 left with the operator as questions (Q4, Q7, Q8)
- **Generated:** 2026-12-13
- **Reviewer:** an independent read-only review of the draft against the code on `dev` at `102a7d3`. Each finding is scored 0 to 100; 80 or higher blocks.

## Summary

23 findings. Five blocked (H1, T1, P1, H2, P2); all five are fixed in the plan and the stories. Sixteen more are fixed, one is partly disputed with evidence (H4), and one is partly accepted (C3). The story count stays at 12; acceptance criteria went from 90 to 99 (M5.91 to M5.99 are new).

| Id | Score | Finding in one line | Answer |
|---|---|---|---|
| H1 | 88 | Operator commands name a contact, but a contact id is a salted hash nobody can type | fixed |
| T1 | 85 | With an external memory selected, public knowledge would come from the external system | fixed |
| P1 | 85 | Widening what a caller hears used a typed confirmation, which D41 says an API client can give | fixed |
| H2 | 82 | Stories fell back to stand-ins when a foundation story was missing | fixed |
| P2 | 80 | Remove, restore, backup, forget and export were reachable over the API with a confirmation | fixed |
| H3 | 75 | mem0 needs an embedding model and Cardea has none | fixed |
| C1 | 72 | Several criteria tested things owned by another story or not reachable in the test | fixed |
| V1 | 70 | The plan cited an output-guard rule about private memory that does not exist | fixed |
| T2 | 70 | Erase missed stored caller text in events, audit rows and recordings | fixed |
| V2 | 65 | `imported` was both a relation name and a relation value; provenance per command was unclear | fixed |
| T3 | 65 | `carrier_attested` attests a number, not a person; tests could not reach it on the console | fixed |
| P3 | 65 | New adversarial cases were not registered in the safety test catalogue | fixed |
| H4 | 60 | Baseline commit, migration numbers, operation count and recording were stale | fixed, count disputed |
| C2 | 60 | The account commands had no parity, scope or approval criterion | fixed |
| C3 | 58 | The types story is too big for medium | partly accepted |
| H5 | 55 | `removing` breaks a `CHECK` constraint; `retention` breaks the strict settings object | fixed |
| T4 | 55 | Writes queued in memory during an outage are lost on restart | fixed |
| T5 | 50 | Provenance could be set by the caller of the graph | fixed |
| C4 | 50 | Timing-based and conditional criteria | fixed |
| P4 | 50 | The MCP adapter needed the operator to find a server first | fixed |
| V3 | 45 | The move of the built-in adapter file was implied, not stated | fixed |
| V4 | 40 | `min_assurance: verified` cannot be reached today | fixed |
| C5 | 40 | "The one GigRadar uses" was assumed to be mem0 | operator question Q8 |
| V5 | 35 | `operator_profile` kind duplicated `info` | fixed |
| C6 | 20 | The grill record was referenced but missing | fixed (this file) |

## Vocabulary mismatches

- **V1 (70).** Location: plan 4.6, `m5-response-rules`, M5.43, M5.64. Reference: `packages/conversation/src/safety/guard.ts` checks `forbidden_text`, `protected_run`, `confidential_run`, `output_length` and `unreadable_output`; there is no private-memory rule. Fix: the never-say list is passed as the guard's existing `forbiddenSubstrings`; the sentence about a second check is deleted; M5.43 and M5.64 now assert that no private value is in any model input, which is what the design guarantees.
- **V2 (65).** Location: plan 4.1, 4.5; graph and import stories. Fix: `imported` is a value of the `relates_to_operator` relation and is removed from the relation names; the closed value list lives in `knowledge/kinds.ts` in the graph story; plan 4.13 is a table of the words used, including which command stamps which provenance.
- **V3 (45).** Location: `m5-graph-sqlite-builtin`. Reference: only `apps/receptionist/src/adapters/memory-builtin.ts` exists; there is no `adapters/memory/` directory. Fix: the story states the move to `adapters/memory/builtin/index.ts`.
- **V4 (40).** Location: plan 4.6, 4.8. Fix: `verified` is documented as "account answers off" until in-call verification exists; M5.66 asserts that `settings.rules.show` says so.
- **V5 (35).** Location: plan 4.1, 4.4. Fix: the `operator_profile` kind is dropped; the operator's profile is an `info` entry tagged `profile`.

## Hidden assumptions

- **H1 (88, blocking).** Location: `memory.account.set <contact>`, `contacts.forget <contact>`, M5.36. Reference: `deriveContactId(salt, kind, normalised)` in `apps/receptionist/src/contracts/contact.ts`; kinds `phone`, `console`, `voice-local`, `local`; `checkPut` in the memory contract refuses a private write without assurance. Question: how does the operator name the person a record belongs to, and how is it written when a caller-side `put` is refused? Fix: plan 4.11. One helper, `contactIdFor`, used by every command that names a person; phone keys in the graph carry the derived id; the contract gains an operator-side `putForContact` whose read stays assurance-gated (M5.92); the account commands take a phone number and gain a bulk import (M5.96); M5.36 uses a test channel that presents a phone contact (M5.93 proves the lookup).
- **H2 (82, blocking).** Location: three fallback sentences in the projection, knowledge and response-rules stories; plan section 6. Reference: `guardedPublicReader`, the untrusted envelope and approvals are not on `dev`. Fix: each story has a `hard_gates` list and a "HARD GATES" paragraph; the fallbacks are deleted; plan section 6 has a hard-gate column and says there are no stand-ins. Stories without a gate (seven of twelve) can still start.
- **H3 (75).** Location: `m5-memory-mem0-adapter`. Fix: the build-time gate also checks for an embedding model that needs no new operator prerequisite (the `llm` provider's own, or one wizard step, D45); otherwise the story ends as a written "not shipped".
- **H4 (60).** Fix: baseline is `102a7d3`; receptionist migrations 0001 to 0006 are taken (0006 is recording), registry has 0001, 0002 and 0004; recording is covered in erase, retention, backup and remove. Disputed: the reviewer counted a different number of operations. `grep -c "name: '" apps/receptionist/src/operations/ops/*.ts` on `102a7d3` sums to 26, so the plan's number stands.
- **H5 (55).** Reference: registry `receptionists.state` has `check (state in ('ready', 'blocked'))`; `settingsDocument` is a `z.strictObject`. Fix: a registry migration rebuilds the table and `ReceptionistState` gains `removing` (M5.98); `retention` is one optional top-level settings key with defaults and no version bump; the plan's "no new top-level key" is corrected.

## Unresolved tensions

- **T1 (85, blocking).** Tension: "adapt, the external system is the memory" against "nothing private reaches a caller". An external system that rewrites or infers text would supply what a caller hears. Fix: public knowledge always lives in, and is read from, the receptionist's own database; every external adapter's `public()` is an empty reader; knowledge commands always write locally; the swap text names what leaves Cardea's database (per-contact memory, contacts, account records). M5.94 proves an external adapter's public entries are never read; M5.49 and M5.59 are rewritten.
- **T2 (70).** Tension: "erase one person" against copies outside the four tables. Fix: erase now covers stored caller text in `call_events`, `audit_log` rows, the graph and local recording files; provider-held recordings are deleted through the adapter or named as not erased (M5.97); the external system is erased first and the command is idempotent; earlier backups are named in the report.
- **T3 (65).** Tension: account answers at `carrier_attested` against a spoofed or borrowed number. Fix: the wizard and the doc say the carrier vouches for the number, not the person, and that keys should be safe to give to that number; risk 4 says so; tests use a test channel that can present `carrier_attested`, since the console cannot.
- **T4 (55).** Fix: the outage queue is kept in `adapter_kv`, bounded at 100, survives a restart, and `doctor` shows queued and dropped counts (M5.95).
- **T5 (50).** Fix: `graph(writer)` takes a writer role and stamps provenance; the input type has no provenance field (M5.91).

## Convention violations

- **C1 (72).** Fix: M5.24 asserts stored visibility, not another story's operation; M5.50 asserts `features()` only, and the "not supported by" message is tested in M5.29 with a stub adapter; M5.75 creates its imported contact through the graph; every story registers its operations in its own file under `operations/ops/` so stories of one wave do not edit the same lines.
- **C2 (60).** Fix: M5.96 covers parity, scopes, the `untrusted` field and approval for the three account commands.
- **C3 (58).** Partly accepted: `m5-receptionist-types` is now large and also depends on `m5-contact-import` (it reuses the import reader). Not split here, because the account commands and the behaviour that reads them cannot be verified apart; the plan allows the builder to split under the sub-issue rules.
- **C4 (50).** Fix: M5.13 asserts index use from the query plan and that the recursion ends, not a time; "timing class" is removed from M5.19; the acceptance script always runs in `scripts/verify` and fails itself past 60 seconds; the leftover `adapter_kv` rows become a follow-up ticket with no condition.
- **C5 (40).** Not verified which memory system GigRadar uses. Left to the operator as Q8; the plan assumes mem0, which D33 names.
- **C6 (20).** This file.

## Posture mismatches

- **P1 (85, blocking).** Reference: D41, "a typed confirmation does not stop it". Making an entry public, creating `answers`, widening `sources` and creating `accounts` change what a caller can hear, which is the weight of "changing the fixed conversation rules". Fix: plan 4.12. Every widening change is approval-required; narrowing stays confirmed; M5.25 and M5.45 are rewritten; the stories that hold them are hard-gated on approvals.
- **P2 (80, blocking).** Fix: remove, purge, restore, backup, forget and export are approval-required over the API and MCP, with file targets limited to `<home>/exports/` and `<home>/backups/`. Because their stories can start before approvals is on `dev`, they are CLI-only with a written exclusion until then, and the acceptance story removes the exclusions and proves the approval path (M5.99). Q4 now asks whether to relax, not whether to add.
- **P3 (65).** Fix: the response-rules and types stories add their adversarial cases to `docs/research/conversation-safety-test-catalogue.md` with ids; M5.47 checks the ids are listed.
- **P4 (50).** Reference: D45, providers come from the wizard. Fix: a small file-backed memory server ships with Cardea and is the wizard's default; a custom command is the second choice (M5.52).

## Left with the operator

Q4 (relax any approval-required operation), Q7 (may the epic close without mem0) and Q8 (which system GigRadar uses). Each has a recommended answer in plan section 9 and the stories are written to it. None blocks waves M5-W0 and M5-W1.
