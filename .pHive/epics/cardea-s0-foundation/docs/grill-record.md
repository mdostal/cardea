# Grill Record — cardea-s0-foundation

**Source draft:** `.pHive/epics/cardea-s0-foundation/docs/design-discussion.md` (revision 2, rewritten for D8 revised, D9, D10, D11)
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** present
**round_number:** 1
**unresolved_count:** 24
**Generated:** 2026-12-11T20:23:40-06:00

This record replaces the earlier one, which was run against the Pantheon tack-on draft. Finding ids below are new and do not correspond to the ids in the draft's appendix ("grill finding resolution map").

## Summary

- Vocabulary mismatches: 3 findings
- Hidden assumptions: 8 findings
- Unresolved tensions: 7 findings
- Convention violations: 3 findings
- Posture mismatches: 3 findings

Of the five `inconsistency_risk_signals` in the research brief, the draft treats three directly (the `01` data-model conflict, the public-route question as B1, branch protection as A4). The other two (Pantheon wording left in README and KICKOFF; "Postgres-ready" in the team config) are covered only by a one-line reconciliation item in F7; see C2.

The pass was weighted toward the operator's words in `direction-change.md` items 3 to 6 and D8 to D11.

## Vocabulary mismatches

- **V1** — "works" and "the first PR" (draft) against the operator's "a full working knowledge graph ... and having that work" and D10's "its own working knowledge graph".
  - Draft location: line 96 ("so the graph can 'work' for a receptionist" introduces an interface, a type and an in-memory implementation), line 100 ("a receptionist that holds a profile but no queryable knowledge"), line 102 ("The operator's requirement is that the graph works, not that it ships in the first PR")
  - Reference: `direction-change.md` item 4; D10; `.pHive/CONTEXT.md` "Receptionist" ("Each has its own persona, policy, calendars, sender identities and knowledge graph")
  - Question for planner: Option B moves the graph to a different epic and a different release (0.2.0), not a later PR; in the wording the operator will read at the gate, is a 0.1.0 receptionist with no knowledge graph still a "receptionist" as the glossary defines one, and which sentence tells the operator plainly that the first full release does not contain the thing item 4 says must work?

- **V2** — "internal" is used alone in three senses after the draft rules that it is not.
  - Draft location: line 15 ("The word 'internal' alone is not used"), line 96 ("`public` or `internal`, default `internal`"), line 104 ("internal routes 404 on the public one"), line 122 ("(internal)" as what a user can do), line 182 ("bearer token on internal routes")
  - Reference: draft section 0 Terms; `.pHive/CONTEXT.md` Conventions ("Port `8752` is internal only"); PRD R0.7 ("internal route")
  - Question for planner: Which of the three senses (a listener, a visibility label on knowledge, a slice with nothing user-visible) keeps the bare word, and what are the other two called in stories and test names?

- **V3** — `hold` (a rollout mode) and `HOLD_FOR_REVIEW` (a verdict) are used for the same default, the mode is scoped "per receptionist" where the glossary says "per brand", and the default starts at `hold` where D3 starts at `shadow`.
  - Draft location: line 41 ("a policy (rollout mode, default `hold`; D3)"), line 68 ("policy `hold`"), line 83 ("absent policy fields default to hold ... cannot silently loosen `HOLD_FOR_REVIEW`"), line 172 (C8)
  - Reference: `.pHive/CONTEXT.md` "Rollout mode" ("per brand, `shadow` ... `hold` ... `active`") and "Verdict"; D3 ("`shadow` in S1 ... `hold` + `ROLODEX_ONLY` for the first 2 weeks of S2"); PRD R0.5 ("then the policy is `HOLD_FOR_REVIEW`")
  - Question for planner: Is the thing that defaults a rollout mode or a verdict; is it a property of the receptionist or of the brand when two receptionists share one brand; and does a new receptionist begin in `shadow` (D3's order) or `hold` (the draft)?

## Hidden assumptions

- **H1** — Draft assumes that deferring the knowledge graph to the next epic satisfies item 4 ("and that must work") and item 5 ("first we test and ensure it all works locally").
  - Draft location: line 21 ("The knowledge graph is the open scope question"), lines 98-102 (options A and B, "Recommendation: B"), line 127 (definition of done for release 0.1.0), line 151 (A1)
  - Why this matters: D11 makes the end of an epic a "full release". Under B the first full release contains several separate receptionists, none of which knows anything; the draft's own downside line says so. The recommendation rests on a reading of the operator's intent ("not that it ships in the first PR") that the operator has not stated, and A1 presents it as a scheduling choice. If the operator meant "the first thing I can pull down has a working graph", 0.1.0 is released against the direction.
  - Question for planner: What does the operator see, at the 0.1.0 release, that shows "a full working knowledge graph ... having that work", and if the answer is "nothing until 0.2.0", is 0.1.0 still a release D11 calls for, or a `dev` milestone?

- **H2** — Draft assumes "a first receptionist running locally" is something a newcomer can see, while the only observable is a status row behind a token that is never printed.
  - Draft location: line 19 ("has a first receptionist running locally"), line 81 ("generates the operator token into `secrets.env` (0600) and never prints it"), line 104 ("Everything except `/health` needs a bearer token"; "serves no routes in this epic"), line 118 ("stand up a first receptionist from a clean clone"), line 168 (C4)
  - Why this matters: The operator's words are "see and stand up their first one". In this epic a receptionist takes no visitor input, has no persona in use, no knowledge and no public route. The one place it appears is `GET /api/v1/status`, which needs a token the user has to dig out of a 0600 file (inside a volume owned by a numeric non-root user on the Docker path). "The README quickstart is under ten lines" has to carry that step too.
  - Question for planner: After the last quickstart command, what does the person look at to know their receptionist exists and is theirs, and how do they obtain the token on the plain and Docker paths?

- **H3** — Draft assumes "someone pulls the repo down" while the repository is private, and recommends keeping it so through the 0.1.0 release.
  - Draft location: line 9 ("anyone who pulls down the open-source release"), line 33 ("this private personal repository"), line 110 ("make the repository public ... but history needs the personal-data scan first"; "I recommend the third now and revisiting at the release"), line 123 ("pull the release and follow the README"), line 171 (C7, LICENSE added in F7)
  - Why this matters: A GitHub release on a private repository can be pulled only by the owner. The manual check ("a fresh clone followed from the README by a person who did not write it", line 183) needs someone with access. The scan in line 108 covers `git ls-files`, not history, and no slice F0 to F7 scans history, so the precondition the draft names for going public has no owner. No LICENSE exists until the last slice.
  - Question for planner: At which point between F0 and the 0.1.0 release does the repository become pullable by someone other than the operator, and which slice carries the history scan that line 110 says must come first?

- **H4** — Draft assumes `npx cardea` resolves to this checkout's build, and that one quickstart serves both the clone and the release tarball.
  - Draft location: lines 71-78 (`npm ci && npm run build`, then `npx cardea init` and the rest), line 110 ("`gh release create` ... with an `npm pack` tarball"), line 171 ("Distribution is `git clone` plus the GitHub release tarball; npm publish is out")
  - Why this matters: With npm publish out, `npx cardea` depends on how npm resolves a bin for the current project; if it does not resolve locally it goes to the registry for whatever package holds that name, which is not this code. An `npm pack` tarball normally carries built output and no lockfile or sources, so `npm ci && npm run build` is a different path there. Neither is in the verification list (line 182).
  - Question for planner: What evidence shows `npx cardea` runs the local build from a fresh clone with no network, and what are the exact commands for someone who downloaded the release tarball instead of cloning?

- **H5** — Draft assumes the newcomer has Node 24.15 or newer, states the `node:sqlite` stability label as fact, and has `doctor` block on FTS5.
  - Draft location: line 29 ("`node:sqlite` is Stability 1.2 (release candidate) from Node 24.15"), line 39 ("`engines` `>=24.15`"), line 81 ("`doctor` checks Node `>=24.15`, FTS5 via `pragma_compile_options`")
  - Why this matters: `research-raw-knowledge.md` item 13 lists the stability label on the 24.x docs as unverified. `doctor` is itself a Node program in this package, so on an older Node the failure may come from `npm ci` (engines) or an import error before `doctor` can name the problem. Under option B nothing in 0.1.0 uses FTS5, yet its absence stops a first run. Audience line 9 says "with little setup".
  - Question for planner: What does a person on the current Node LTS before 24.15 see, and at which command; what is the source for the stability claim; and why is FTS5 a blocking check in a release whose graph is deferred?

- **H6** — Draft assumes the CLI and a running service agree on state without saying how.
  - Draft location: line 76 ("`npx cardea start` # opens every receptionist"), line 77 (`receptionist add`), line 78 (`remove`, `backup`), line 110 (smoke: "`start`, status, add a second receptionist, assert isolation"), line 167 (C3, home default)
  - Why this matters: PRD R0.4 reads "Given a running install, when `receptionist add personal` runs ... then a second receptionist exists". The draft does not say whether `add` and `remove` write the registry and files directly while `start` holds them open, go through the operator API (which then has routes this epic does not list), or need a restart. `remove` deleting a directory whose database the server has open, and `backup` of a file in use, depend on the answer. It also does not say how `doctor`, `start` and `receptionist` find a home that interactive `init` placed somewhere other than the default.
  - Question for planner: Does a running service pick up an added or removed receptionist, by what mechanism, and how do later commands locate the instance home chosen at `init`?

- **H7** — Draft assumes "the receptionist handle" can be the first argument of every connector method, the LLM connector included, without saying what that handle can reach.
  - Draft location: line 53 ("A `ReceptionistStore` handle ... opens only that receptionist's file"), line 85 ("Every method takes the receptionist handle first"), line 91 ("`completeStructured` takes no tool definitions and no secret; the call site type `visitor_turn` cannot carry private data"), line 96 ("the visitor-facing call sees only the public projection and never queries the graph")
  - Why this matters: If the handle is the store handle, the LLM and notification connectors receive read and write access to the file that will hold the `internal` knowledge, which sits against "never queries the graph". If it is an id or a narrower object, the draft uses one phrase for two things and the import-boundary test (line 53, line 182) is written against the wrong one.
  - Question for planner: What type is "the receptionist handle" that connectors receive, what can be read through it, and is it the same object the visitor-facing call site gets?

- **H8** — Draft assumes an in-memory `KnowledgeStore` is a sound stand-in for a per-receptionist, on-disk graph, and that tests against it carry over.
  - Draft location: line 74 ("`init --example` # a demo receptionist ... example.com contacts only"), line 94 ("Interface plus deterministic fake under option B"), line 96 ("the graph lives in the receptionist's own file"; "a deterministic in-memory implementation"; "the two-receptionist leak test pattern that the graph epic extends"), line 100 ("`init` cannot yet seed offers and FAQs")
  - Why this matters: An in-memory store is per process and empty after every restart, so under B the example's "contacts" have nowhere to live, and PRD R0.8's "Given two receptionists with knowledge" can only be set up inside a test. A leak test that passes on two in-memory maps says nothing about FTS5, recursive CTEs or the public projection over SQLite, which the research names as where leaks occur.
  - Question for planner: Under option B, what does `init --example` create beyond a profile, and what does a passing R0.8 test on the in-memory implementation entitle the graph epic to assume?

## Unresolved tensions

- **U1** — Draft says this epic "is the first half" of the operator's order (local, then self-host) and also places self-hosting three epics later, while building the container in this one.
  - Draft location: line 10 ("Works locally first, then the operator self-hosts"), line 23 ("This epic is the first half"), line 102 (order: foundation, graph, retrofit shield, chat front desk), line 110 (Dockerfile, hardening, compose), line 159 (B3: self-hosting "after the graph and before S1 goes live")
  - Tension: The operator's order has two steps. The draft's epic order in line 102 has no self-hosting step; B3 adds one as a later decision; and container hardening for a hosted setting is done now. It is unclear whether "it all works locally" is finished at 0.1.0, at the graph, or only once a visitor can reach a receptionist (S2).
  - Question for planner: Where in the epic sequence does "ensure it all works locally" end and "host our own" begin, and is the container in this epic part of the local half or an early piece of the hosting half?

- **U2** — Draft gives the `SystemStore` a job claimer and also puts every `jobs` table inside a receptionist's own file.
  - Draft location: line 53 ("A `SystemStore` serves only the registry, the migration runner and the job claimer"), line 63 ("Each file has its own `jobs` table; a worker loop per receptionist (later)"), line 122 ("`jobs` table with claim, retry and lock-expiry tests (worker deferred)")
  - Tension: A claimer that lives in the system store must open receptionist files to claim, which is the cross-file access the handle rule forbids; a claimer per receptionist does not belong to the `SystemStore`. Lock expiry is tested with no worker and no job producer in the epic.
  - Question for planner: Which component claims jobs, through which handle, and what does the lock-expiry test exercise when nothing in 0.1.0 enqueues or runs a job?

- **U3** — Draft wants removal to be provable erasure and also wants removal and creation audited, with the audit log inside the file that is erased.
  - Draft location: line 41 ("The records that exist in this epic are its profile, `audit_log`, `jobs` and `schema_migrations`"), line 61 ("Remove the directory; erasure is provable"), line 106 ("the audit test exercises real transitions (receptionist created, config seeded, job state change, receptionist removed)")
  - Tension: A "receptionist removed" row written to that receptionist's `audit_log` is deleted with the directory; written anywhere else it is a record about a receptionist held outside its file, which the registry is not described as holding. PRD R0.2 requires an `audit_log` row for "any state change".
  - Question for planner: Where is the "receptionist removed" (and "created") audit row stored, and does keeping it conflict with "erasure is provable"?

- **U4** — Draft says each receptionist is "fully separate" and also resolves secrets "per receptionist first, then install-wide".
  - Draft location: line 19 ("each fully separate from the others"), line 50 ("install-wide secrets (operator token, shared LLM key)"), line 83 ("Secrets resolve per receptionist first, then install-wide")
  - Tension: With a fallback, a receptionist that lacks its own value silently uses a shared one. For an LLM key that is a convenience; for a sender or calendar credential added in S1 it is one receptionist acting with another identity, which D10 ("its own ... calendars and sender identities") and the `identity-isolation` concern speak to. The operator's word was "separate".
  - Question for planner: Which secret names may fall back to the install-wide file and which may not, and how does a receptionist's owner see that it is running on a shared credential?

- **U5** — Draft describes three different PR shapes for the same epic.
  - Draft location: line 13 ("strategy per-epic (feature branch to `dev` by PR ...)"), line 102 ("split at the graph slice into two PRs to `dev`"), line 125 ("F3, F4 and F5 in parallel"), line 127 ("F0 to F7 merged to `dev` by PR, each tested locally first and CI green"), line 231 ("with it included the epic should be two PRs to dev")
  - Tension: Line 127 reads as one PR per slice (eight), line 231 implies one PR under option B and two under A, and `hive.config.yaml` sets `branch_strategy: per-epic` and `pr_style: single-commit` on one branch (`feat/cardea-s0-foundation`), on which three slices cannot run in parallel. D11's unit is "a feature branch" reaching `dev` by PR.
  - Question for planner: How many PRs to `dev` does this epic make, from which branches, and what does "each tested locally first and CI green" attach to?

- **U6** — Draft treats CI as optional (C9) under a locked decision that says every PR "must pass CI", and relies on Actions for the release either way.
  - Draft location: line 33 ("whether this account has minutes is unverified"), line 110 ("is the gate of record; CI repeats it"), line 138, line 173 (C9: "if not, `scripts/verify` alone gates, and the release workflow is exercised on the dry-run tag"), line 187
  - Tension: D11 and the operator's "following CI/CD" make CI a requirement, not a repeat. If Actions cannot run, the dry-run tag cannot exercise `release.yml` either, so C9's fallback contradicts itself, and the 0.1.0 definition of done ("`release.yml` has produced the GitHub release") cannot be met. Nothing records that `scripts/verify` passed locally before a PR was opened.
  - Question for planner: Is the epic allowed to proceed past F0 before it is known whether Actions run on this account, and what is the evidence on a PR that the local gate passed?

- **U7** — Draft and PRD give two outcomes for a loose secret-file mode, and two rules for where the instance home may be.
  - Draft location: line 43 ("the load fails if it resolves inside the repo root"), line 81 ("non-zero exit on blocking failures"; "outside any git repo"), line 83 ("Secret files must be 0600 and `doctor` warns otherwise")
  - Tension: PRD R0.3 lists "loose secret-file mode" and "home inside a git repo" among the conditions where `doctor` "exits non-zero"; PRD R0.5 says for the same file mode "then it warns" and rejects a home "inside the repository root". "Must be 0600" with a warning, and "the Cardea repo" against "any git repo", are each two different tests.
  - Question for planner: Is a group-readable secret file a blocking failure or a warning, and is the rule "not inside this checkout" or "not inside any git repository"?

## Convention violations

- **C1** — Draft proposes a whole-tree scan that fails on files already tracked, which contradicts running it as a gate from F0.
  - Draft location: line 108 ("Over the whole tracked tree (`git ls-files`): ... `home`, `$PANTHEON_ROOT/` and `Users` paths"), line 116 (F0 includes the scan in `scripts/verify` and CI)
  - Convention: `generic-core` concern ("No secret, token, real address or host path in the diff"); CLAUDE.md "Core stays generic". Tracked files containing `$PANTHEON_ROOT/` paths today: `CLAUDE.md`, `.pHive/CONTEXT.md`, `.pHive/project-profile.yaml`, `.pHive/teams/cardea-team.yaml`. The draft itself and the research brief (in `.pHive/epics/`, not yet tracked) cite `$PANTHEON_ROOT/scratch/...` and `$PANTHEON_ROOT/code`.
  - Question for planner: Are the operator's host paths in `CLAUDE.md` and `.pHive/` removed, allowlisted, or kept out of the published tree, and is `.pHive/` (planning records naming this host and sibling private repos) part of what "someone pulling this down" receives?

- **C2** — Draft lists the docs reconciliation as three items in the last slice, which leaves the first thing a newcomer reads describing a Pantheon god for the whole epic.
  - Draft location: line 116 (F0: "README start"), line 123 (F7: "docs reconciliation"), line 127 ("deep-dive `01` data model and `brand_id` wording, README, team config")
  - Convention: `documentation` concern ("List each doc and what section needs updating"; "No stale references to old behavior remain"); research brief signals 4 and 5. Not in the draft's list: `CLAUDE.md` lines 3 and 5 ("Pantheon's ... god", "queued to tack into `pantheon-v2`", "D1–D8"), `README.md` lines 3, 9, 43, 62, 68, the `KICKOFF.md` tack-on checklist, `.pHive/project-profile.yaml` lines 47, 52, 75 ("Postgres-ready", "LLM through Heimdall"), the team config's "L2 HTTP service" and "Postgres-ready", and `CONTEXT.md` Conventions ("cross the edge").
  - Question for planner: Which slice owns each of these edits, and is it acceptable for `dev` to carry a README that opens "In Pantheon, Cardea is ..." alongside a standalone quickstart from F0 to F7?

- **C3** — Draft attaches four concerns to every story and leaves out two whose `applies_when` covers every story, and calls six fakes "standalone implementations".
  - Draft location: line 21 ("eight connector interfaces with standalone implementations only"), lines 89-94 (two real, six "interface plus fake"), line 144 ("Concerns attached to every story: documentation, generic-core, receptionist scoping ..., standalone-and-pantheon-modes")
  - Convention: `.pHive/cross-cutting-concerns.yaml`: `pr-and-release-process` (`applies_when: Every story`), `easy-standalone-setup` (any required setting, command or setup step; "Works from a fresh clone with no Pantheon services reachable"), and `standalone-and-pantheon-modes` checklist item "The standalone implementation is real and tested" (its `applies_when` is "Story calls a sibling god or an external provider", which no story here does)
  - Question for planner: Are `easy-standalone-setup` and `pr-and-release-process` omitted on purpose, and for each of the six fake connectors is "real and tested" explicitly deferred to a named later epic or considered met by the fake?

## Posture mismatches

- **P1** — Draft keeps a connector set, an audit column and two open questions that are shaped by Pantheon's services, in an epic stated to need nothing from Pantheon.
  - Draft location: line 94 ("contacts, memory, pipeline context ... backed by the receptionist's own graph under option A"), line 106 (`audit_log` column `lane`), line 157 (B1: "against D5 and PRD R2.1 and the exact-match edge allowlist"), line 158 (B2: "the 'only two paths cross the edge' rule"), line 144 (`standalone-and-pantheon-modes` on every story)
  - Posture reference: D9 ("first and foremost an open-source receptionist"; "read it as the optional Pantheon mode"); `direction-change.md` item 2; research brief section 4 ("Edge allowlisting is ... a concern of the Pantheon edge and the D5 proxy, not of this epic")
  - Question for planner: Standalone, what are "contacts", "memory" and "pipeline context" as three separate interfaces over one receptionist's graph, what does `lane` record without Heimdall, and are B1 and B2 decided against a standalone install's needs or against the Pantheon edge's allowlist?

- **P2** — Draft keeps design choices justified by a later host of many receptionists, which D8 places outside this repository.
  - Draft location: line 39 ("keeps a worker thread or a later wrapper possible"), line 41 ("each with `receptionist_id` stored for export"), line 60 ("hand one to another operator"), lines 62-63 ("a failed one blocks that receptionist only"; "no cross-receptionist lock contention"; "one heavy import slows every receptionist"), line 119 ("per-receptionist migration failure isolation")
  - Posture reference: D8 ("None of that wrapper's concerns ... belong in this repository"); draft line 10 (scale: one operator, about six receptionists, a handful of chats a day)
  - Question for planner: At the stated scale, which of these (a Promise-returning store for a later wrapper, a redundant `receptionist_id` column inside a single-receptionist file, contention and failure isolation between receptionists) are needed by one operator's install, and which are being carried for the wrapper product?

- **P3** — Draft ships, in a "full release", several parts that nothing in the release calls, against "first we test and ensure it all works".
  - Draft location: line 91 (LLM: "The provider call lands with the first slice that needs it"), lines 92-94 (fakes for notifications, approvals, contacts, memory, pipeline context), line 104 (public listener "serves no routes in this epic"; `TemplateReply`), line 122 (jobs with "worker deferred"; `KnowledgeStore` in-memory), line 184 ("Not verifying: ... the public listener beyond 'off by default, empty, 404 for everything'")
  - Posture reference: `direction-change.md` item 5 ("first test and ensure it all works locally"); D11 ("full testing, then a full release"); `easy-standalone-setup` concern
  - Question for planner: For each seam with no caller in 0.1.0 (six fake connectors, `jobs`, the public listener, `TemplateReply`, `KnowledgeStore`), what does "works" mean and how would a failure show before the epic that first uses it; and is carrying them in the first release an explicit, justified choice?

## Notes

- Facts checked and found consistent with the sources: PRD S0 is R0.1 to R0.11 and matches the slice table's content; `architecture.md` carries the same A1 and A2 decisions; the research brief's isolation and first-run recommendations are reproduced accurately; `dev` and `main` exist. The draft's "R0.1 to R0.x" (lines 127 and 180) does not name the upper bound, and the slice table does not map slices to requirement numbers.
- The research's "minimum for a useful first receptionist" is a brand and operator profile, a few offers or FAQs, policy defaults and one calendar target (`research-raw-knowledge.md` line 150). The draft's first-run minimum (name, brand, blurb; line 68) is below that by the research's own measure; the research brief says so and the draft does not repeat it.
- "Slice" names both S0 to S6 (`CONTEXT.md`, `KICKOFF.md`) and F0 to F7, and the proposed graph and self-hosting epics have no S number while S1 and S2 keep theirs. PRD's S0 section already says the graph is "its own epic", which presumes the answer to A1.
- `ROLODEX_ONLY` and "Rolodex-only filing" (line 102) remain the name of a first-class outcome in a product that no longer writes to Rolodex by default. Outside this epic; recorded as an observation.
- `/health` is given a fixed shape with the literal `"version":"0.1.0"` (line 104) where the PRD has `<semver>`.
- `npm audit` is in both `scripts/verify` and CI (line 110); it needs the network and can fail on an advisory unrelated to the change, which bears on "the gate of record" and on "no network at test time" (line 144).
- A4 (branch protection) is acknowledged by the draft with options and a question, so it is not listed as a finding. Its public-repository option is tied to H3 and C1.
- The appendix maps findings from the previous grill record, which this record overwrites; the ids there now refer to a record that no longer exists.

## Out of scope (this pass)

Grill does NOT propose solutions, score quality, gate work, or prioritize findings. Each finding ends with a question for the planner; the planner's job is to revise the draft (or document accepted deviations) before stories are written.
