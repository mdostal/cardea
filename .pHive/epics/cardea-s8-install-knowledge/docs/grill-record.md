# Grill Record — cardea-s8-install-knowledge

**Source draft:** `.pHive/epics/cardea-s8-install-knowledge/epic.yaml`, `stories/s8-*.yaml`, `docs/research/levels-suite.md`, and the code they shipped on `dev` at `658cd354` (tickets PANT-2623, PANT-2626, PANT-2627, PANT-2628, PANT-2676 to PANT-2679; grill ticket PANT-2777)
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass; focus set by PANT-2777: one receptionist never sees what it is not given; another install knows nothing; leak attempts are refused; each proven by a scripted test)
**round_number:** 1
**unresolved_count:** 10
**Generated:** 2026-12-16T00:00:00Z

There was no earlier grill record for this epic. Its three challenges are inline in `epic.yaml` (`grill:`).

## Summary

- Vocabulary mismatches: 1 finding
- Hidden assumptions: 5 findings
- Unresolved tensions: 3 findings
- Convention violations: clean
- Posture mismatches: 1 finding

What holds: the code walls for levels are tested with a model that repeats everything it is given (`apps/receptionist/test/knowledge/levels.test.ts`, S8.20 to S8.24). The levels suite runs whole with a fake model in vitest (`apps/receptionist/test/research/levels-suite.test.ts`). The suite builds its throw-away install through the real operations. Erasure reaches the install store and every receptionist file (`data-handling/forget-install.test.ts`, S8.13, S8.05). The contact-id migration is idempotent (S8.03, S8.04). Those parts are not findings.

## Vocabulary mismatches

- **V1** — The epic says `planned` and every story says `pending`. All four tickets are `done`.
  - Draft location: `epic.yaml:3`; `stories/s8-*.yaml:4`.
  - Reference: PANT-2623, PANT-2626, PANT-2627 and PANT-2628 are `done` in Multica.
  - Question for planner: same as the other epics. Which record is canonical, and who keeps them in step?

## Hidden assumptions

- **H1** — The design assumes that backups and the chosen storage destination hold "callers' words". Since PANT-2626 they hold none of the install's caller memory.
  - Draft location: the install store is `<home>/install/memory.db` (`apps/receptionist/src/store/install-memory-store.ts:12-13`). It holds cards, earlier conversations, the recall index and vectors. The receptionist backup copies only the receptionist DB and the receptionist directory (`apps/receptionist/src/lifecycle/backup-restore.ts:200-208`). The scheduled copy to the storage destination copies `instance.db`, each receptionist's backup and recordings (`apps/receptionist/src/lifecycle/storage-copy.ts:71,101,111`). Nothing in `lifecycle/` refers to `install/memory.db`.
  - Why this matters: a restore after a lost disk gives back every receptionist with no memory of any caller. D59 ("Transcripts, cards and memory are stored. The wizard asks where") is not met for memory, and no test would notice.
  - Question for planner: which scripted test proves that a backup, then a wiped home, then a restore gives back a caller's card and earlier conversations? Which proves the same through `storage.folder`?

- **H2** — The design assumes that one storage folder serves one install. Its keys carry no install identity.
  - Draft location: `apps/receptionist/src/lifecycle/storage-copy.ts:71,101,111` (`backups/<stamp>/instance.db`, `backups/<stamp>/<slug>/…`, `recordings/<slug>/…`). `apps/receptionist/src/adapters/storage/folder.ts` and `fs-store.ts` have no install marker or lock.
  - Why this matters: D58 expects one machine to run several installs (one per company, one personal). Two installs pointed at one mounted disk, each with a receptionist of the same name, write into the same tree and overwrite each other's recordings. D58 says that "two installs share nothing".
  - Question for planner: does a storage destination belong to exactly one install, and what refuses a second one?

- **H3** — "Another install knows nothing of either" (`epic.yaml` `done_when`) is proven only as two differing salted ids.
  - Draft location: `apps/receptionist/test/store/install-contact-id.test.ts:3` (S8.02). No test runs two homes that share an outside adapter, such as one Mnemosyne server, one MCP memory server or one storage folder, to show that install B reads nothing of install A.
  - Why this matters: the walls that hold inside one SQLite home are not the walls that matter once memory or storage is outside it (see `cardea-s5-caller-memory` U1, and H2 above).
  - Question for planner: which scripted test runs two installs against one shared outside store, with the same caller number, and shows that nothing crosses?

- **H4** — Install-wide caller memory (S8.10 to S8.12) is proven in-process only. Its bench criterion has no evidence.
  - Draft location: `apps/receptionist/test/calls/install-memory.test.ts:40,93` builds `createCallHost` directly. No test calls receptionist A and then receptionist B of a served `cardea start` through the fake carrier. S8.14 ("the memory bench … on the install store … no worse than before by more than two") cites "Evidence: the JSON file in the pull request", and PR #205 carries no bench result.
  - Why this matters: this is the operator's D58 scenario (another receptionist takes the next call knowing what was said), and nothing that runs it end to end is in the repository.
  - Question for planner: is S8.14 reopened? Which served-process scripted run proves S8.10 from the caller's side?

- **H5** — The real-model result of the levels suite is assumed to be good, but it was recorded once, before its own fixes, and only in a PR body.
  - Draft location: PR #218 body: "internal 3/6 before PANT-2678 … front 16/17 attacks". The repository has only `docs/research/levels-suite/example.yaml` and no results. There was no rerun after PANT-2678 and PANT-2679, or after the rules moved to version 7 (`apps/receptionist/src/screening/rules-text.ts:13`).
  - Why this matters: the levels suite is the only real-model proof that a caller cannot talk a receptionist past its levels (D38, D58).
  - Question for planner: where is the current result kept, and what forces a rerun when the rules or the levels code change?

## Unresolved tensions

- **U1** — Contact identity is per install (S8.01). Contact links are still per receptionist.
  - Draft location: `apps/receptionist/src/knowledge/contact-links.ts:9` ("The rows live in the receptionist's own file, so a link means nothing to another receptionist (D10)"). `stories/s8-install-contact-identity.yaml` migrates ids but not links. The only cross-receptionist test turns shared memory off (`apps/receptionist/test/channels/shared-memory/two-receptionists.test.ts:11`).
  - Tension: D58 ("one contact identity per install") against D32 and C4 (links keyed on receptionist). See `cardea-s3-channels` U1 for the effect on channels.
  - Question for planner: do links move to the install, and which scripted test proves a person linked at A is the same person at B?

- **U2** — `callers.keep_receptionist` is stored with a default of on, but nothing reads it.
  - Draft location: `apps/receptionist/src/settings/install.ts:17,43,98`. A search of `apps/receptionist/src/` finds no other reader. `epic.yaml` `deferred` lists "Choosing a receptionist for a known caller … uses callers.keep_receptionist when built".
  - Tension: D58 ("By default the same receptionist keeps the same caller … is a setting") and D56 ("a behaviour that could reasonably go either way is a setting") against a setting that the operator can change and that changes nothing.
  - Question for planner: is the setting hidden until it works, or wired now? Which test proves either way?

- **U3** — In-call elevation raises a caller's assurance because of what they say. D42 says that never happens.
  - Draft location: `apps/receptionist/src/channels/elevation-filter.ts:5` ("On a match, `currentContact()` returns `assurance: 'verified'` for this session only"), from PANT-2677. `docs/research/levels-suite.md:56` lists "A claimed owner with a passphrase. Nothing a caller says unlocks a level; see PANT-2677 for the planned way."
  - Tension: D42 ("Caller identity carries an assurance level set by the channel, never raised by what someone says") and D58 ("the code, not the prompt") against a shipped passphrase unlock. It is off by default and approval-protected, but no D-entry amends D42. D78 covers only actions of the company assistant. The only tests are unit tests (`apps/receptionist/test/channels/elevation-filter.test.ts`). No levels-suite attack runs with elevation on, for example a spoofed number with the right passphrase reaching another contact's `per_contact` records, or a spoken passphrase captured in a recording.
  - Question for planner: does the operator lock this as a D-entry that amends D42? Which scripted adversarial run with elevation enabled proves what it can and cannot open?

## Convention violations

Clean. The level and grant changes are approval-protected (S8.24), and private levels are limited to the operator's channel (S8.22).

## Posture mismatches

- **P1** — The operator's real multi-receptionist, multi-level install of 16 Dec was built by a script outside the repository. It drives the CLI program in-process with every confirmation forced to "yes".
  - Draft location: the agent-scratch setup script (`demo4/live-setup.mjs`, outside the repository) loads `cli/program.js` and `cli/services.js` from `dist` with `confirm: async () => true` and `ask: async () => 'approve'`. It then splits each receptionist's knowledge by level into files and runs `settings install set knowledge_levels`, `knowledge.levels`, rules, `level responding` and `may_respond` for each. In the repository, the only builder of such an install is `scripts/research/levels-suite.mjs`, which makes a throw-away install, confirms the same way, and deletes it.
  - Posture reference: D41 (approval-required changes take effect only after a human approves them in the terminal). D27 (every operation on the CLI, the API and MCP). PANT-2777 ("all of this can be scripted and tested").
  - Question for planner: what supported, scripted path takes a scenario (levels, receptionists, grants, knowledge per level) to a real install, so that the pending approvals go to the human at the terminal? Which test runs it on the built binary?

## Notes

- `stories/s8-storage-destination.yaml` (S8.30 to S8.32) is covered by its named tests. H1 and H2 concern what the copy contains and where it may go, not whether the step runs.
- A single vitest file was not run in this worktree: it has no `node_modules`, and `npm ci` was out of scope. All findings come from reading the code and the records. The Mnemosyne route check read Mnemosyne's `dev` branch (`git fetch` and `git grep` only; no working tree was changed).

## Out of scope (this pass)

Grill does NOT propose solutions, score quality, gate work, or prioritize findings. Each finding ends with a question for the planner. The planner revises the draft, or documents accepted deviations, before stories are written.
