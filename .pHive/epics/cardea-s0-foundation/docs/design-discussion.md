# Design Discussion: cardea-s0-foundation (standalone foundation and first-run path)

> **Amended by D44 (2026-12-12).** No GitHub Actions: no workflows, no CI checks and nothing that depends on Actions. Every statement below about a CI workflow, a workflow lint, the branch guard workflow, the dry-run release workflow, SHA-pinned actions, a green `ci` check or a squash merge by the operator is superseded. `scripts/verify` is run locally before the PR; the Pantheon gate re-runs it on merge and writes the gate summary into the PR body; the review closer merges with a merge commit; the operator never merges (D43, D44). See the structured outline.

Status: revision 5, amended after the newest operator direction (D20 to D23) and the team review of the first plans. Revision 3 applied the team review and the 24 grill findings (appendix) under the operator's direction at the first gate (D8 revised, D9, D10, D11). The operator then answered the gate questions (D12 to D15) and gave further direction (D16 to D19). Section 9 records what each of those changes; sections 1 to 8 are edited only where they would otherwise say something false. Where section 9 and an earlier section disagree, section 9 wins, and 9.11 wins over the rest of section 9.

## 0. Prelude

NORTH STAR
- Goal: Cardea takes the first call 100% of the time. Visitors talk to her before they can claim a calendar slot; pure networking contacts are filed with no calendar time; every meeting that lands carries call openers, a one-screen cheatsheet and an internal dossier. People who belong get through with no friction.
- Audience: first the operator, a solo operator or fractional executive with several brands and uses, and the visitors who try to book them. Equally, anyone who pulls down the open-source release and stands up their own receptionist with little setup (D9).
- Scale: one operator, one install, several receptionists (six is plausible), a handful of chats and calls a day each. Local first, then the operator self-hosts. Hosting many customers is a later wrapper product in another repository (D8).
- Pain points: walking into calls blind; cold pitches claiming 30-minute slots; needless "let's connect" calls that only needed a contact entry; protected client-only email and calendars leaking through public booking embeds.

Git flow: base branch `dev`, strategy per-epic (D11). The knowledge graph holds no relevant prior decisions, so there is no PRIOR DECISIONS section. Fixed by the operator: BDD; `package.json` carries a pre-release version (`0.1.0-dev.0`) because this epic does not release (D12); standalone first; nothing personal in the repo; port 8752 never exposed to the internet.

Terms. A **receptionist** is the unit an operator creates and runs (D10). A **brand** is what it represents; several receptionists may share one. The **instance home** is the directory outside the repo that holds everything an install owns. The **operator listener** is the HTTP listener on 8752 for the operator; the **public listener** is the optional second listener for guest and webhook routes, empty in this epic. Knowledge is **public** or **private** (never "internal"). "Account", "tenant", billing and metering are not Cardea concepts (D8). Slices with nothing user-visible are called "library-level".

## 1. What Are We Doing?

This is the first code in the repository, and it is a standalone foundation. Someone pulls the repo down, runs a few commands and has a first receptionist running locally. Later they add a second or sixth for another brand or use, each fully separate. Nothing here needs Pantheon, a hosted account, a calendar or an LLM key.

It delivers two packages and a service. `packages/conversation` is the extractable conversation-engine package (D22): in this epic it holds the adapter mechanism, the memory interface with its built-in adapter, `Secret`, the guarded public reader and the import-boundary test that proves it imports nothing from the receptionist application, HTTP or the CLI. `apps/receptionist` is the application: a TypeScript service with a health endpoint; a command-line tool (`init`, `doctor`, `start`, `receptionist add|list`, `token show|rotate`, `settings`, `adapters`); a receptionist model with structural isolation; per-receptionist configuration and secrets outside the repo; the settings model and the wizard framework (D16, D17, section 9); CI, a branch guard, a dry-run release job and the local `scripts/verify`. Pantheon, accounts, billing, metering, jobs, the container, the release gate and every adapter for `numbers`, `calls`, `meetings`, `stt`, `tts`, `llm`, `calendar` and `email` are out; only their capability ids are reserved (section 9.11).

Plainly: this epic is the base for taking a call, not the call. After it, a receptionist exists, is listed, can be added, has a name, a brand, a blurb, a type, a capability level and settings that say which adapter serves each capability, and can swap its memory adapter. The wizard can already set up any capability for which an adapter is registered, so epic 2 adds "bind a phone number" by adding a `numbers` adapter with its steps and nothing else. It does not yet converse, answer visitors, touch a phone or a calendar, or know offers, FAQs or contacts. Under D20 to D23 the next epic is "conversation engine and phone calls", the first release (0.1.0) follows it, joining meetings is epic 3, and the knowledge graph (the operator's "full working knowledge graph" per receptionist, D10) is epic 4.

The operator's order is local first, then self-host. "Works locally" is this epic plus epic 2; self-hosting (compose, the hosting guide, image publishing) arrives in epic 2's hosting slice, because a real call needs a reachable instance (B3, D23). The Dockerfile named in D13 and a local container run are in this epic, phase F3b (D24, section 9.12).

## 2. What I Found

The repo has docs only: `README.md`, `KICKOFF.md`, `docs/deep-dive/00` to `03`, `.pHive/`. No `package.json`, no LICENSE, no tags. `main` and `dev` exist on the remote, both unprotected, and the repository is private.

The research (`research-raw-knowledge.md`) settles several things. Rolodex and Mnemosyne cannot be embedded (Rolodex is a single-user Electron app with no stable contact REST contract; Mnemosyne is `private: true` and needs Qdrant and Python). So Cardea keeps its own small graph in its own SQLite. On this host (Node 24.18.1, SQLite 3.53.1) `node:sqlite` has FTS5, JSON functions and recursive CTEs compiled in. Its stability label (release candidate from 24.15) and the Node 28 class rename (DEP0210) come from research item 13, which is unverified, so `node:sqlite` stays behind one adapter file and CI asserts `sqlite_version()` and FTS5.

Two doc conflicts: `docs/deep-dive/01` keys data by `brand_id`, says "SQLite v1, Postgres-ready" and shares domain reputation across brands; D10 scopes records to a receptionist and D8 moves hosting out. Several tracked files also read Pantheon-first (grill C2; the list is in F1).

GitHub: `gh api` returns 403 ("Upgrade to GitHub Pro or make this repository public") for branch protection and rulesets, so D11 cannot be enforced server-side. Actions are enabled; whether this account has minutes is unverified (Heimdall's Actions are billing-blocked). Sibling CI to copy: portunus's gate and rolodex's tag-driven release.

From the earlier review, still valid: `engines` `>=24.15`, Promise-returning `Store`, `schema_migrations`, scoped versus system store with an import-boundary test, loopback bind, bearer token, `TemplateReply`, zero-tool LLM type, allowlisted `audit_log`, `Secret` wrapper, config outside the repo, the whole-tree scan, container hardening (the container is now epic 2), `scripts/verify` as the one script that CI and the local gate share (CI is the gate of record, 9.11). Read "account" as "receptionist".

## 3. My Proposed Approach

**Stack (confirmed by the operator, D13).** ESM TypeScript, strict, `NodeNext`, `tsc` to `dist/`. Node 24 in image and CI; `engines` `>=24.15` with `engine-strict` in `.npmrc`. `node:sqlite` behind a Promise-returning `Store` adapter. The Promise return does not make calls non-blocking; it only keeps a worker-thread move possible. Blocking is fine at this scale; the real stalls are FTS rebuilds, imports, VACUUM and backups, which the graph epic chunks. Fastify 5, Zod `strict()`, Biome, vitest with temp-dir SQLite and no network, npm. Alternatives: better-sqlite3, plain `node:http`, ESLint plus Prettier.

**The receptionist model.** A receptionist is a slug, a display name, brands, a persona, a policy, calendar and sender identities (empty until a slice needs them), and its own knowledge. Public fields are display name and blurb only; persona, policy, identities and secret names are private. There is no default policy row in this epic: the rollout mode, unknown-sender automation and the `HOLD_FOR_REVIEW` fallback (D3) are defined with the screening rules in epic 2. The rollout mode is set per receptionist; the glossary says per brand, and F1 fixes the glossary. Each epic adds its own forward-only migrations; this one creates `profile`, `audit_log`, `schema_migrations`, `settings` and `adapter_kv` (section 9) and a `meta` row per receptionist, plus the registry. No `jobs` table or worker: no caller exists, and S1's webhook and dedupe shape define it.

*Layout: one SQLite file per receptionist plus a registry (confirmed, D13).* Under the instance home:

```
$CARDEA_HOME/instance.db                      registry: slug, status, path, cached schema level; system_audit
$CARDEA_HOME/receptionists/<slug>/cardea.db    profile, audit_log, schema_migrations, meta, settings, adapter_kv (and later the graph)
$CARDEA_HOME/receptionists/<slug>/secrets.env  0600
$CARDEA_HOME/secrets.env                       0600: operator token, install-default secrets (scope `_install`)
```

The profile and settings live only in the receptionist's file; the registry holds no secrets and no copy of them. A slug becomes a path only through the registry: `slug -> path` lookup, never built from request input. A process-local map caches open handles, opened lazily. Slug rules: `[a-z0-9-]{1,32}`, no leading hyphen, reserved names rejected, validated at every entry (CLI, YAML, registry read, route parameter) and again before any join; after joining, realpath and assert containment under `$CARDEA_HOME/receptionists/`; symlinks there are refused. Tests: `../x`, `a/b`, `..`, uppercase, unicode, NUL. Each file carries a fixed `application_id` and its own receptionist id in `meta`, checked on open (wrong-file guard). Every connection sets `journal_mode=WAL`, `busy_timeout` and `foreign_keys=ON`; `audit_log.kind` is text checked by a TypeScript enum, not a SQL CHECK. A `SystemStore` serves only the registry and the migration runner and is not importable from `http/` or `adapters/`. `system_audit` records "receptionist created" and the enabling of the public listener (opaque id and timestamp); removal and its audit row are epic 4.

| Concern | File per receptionist (recommended) | One database |
|---|---|---|
| Isolation | Structural: a handle cannot open another file | Query discipline: composite keys, a scoped repository, a lint on raw SQL, leak tests that also cover FTS and recursive CTEs |
| Backup, export | `VACUUM INTO` per receptionist | One backup; export is a filtered dump |
| Deletion | Remove the directory (not secure erase) | `DELETE ... WHERE` across tables, FTS and `VACUUM` |
| Migrations | One run per file; a failure blocks that receptionist | One run; one failure blocks all |
| Cross views | Need `ATTACH`, which we forbid; overview reads the registry | Easy, which is also the risk |

Cost of the recommendation: N connections and N migrations at six receptionists, and shared data (a disposable-domain list) must be copied in (B4). Code goes through one handle type, so the choice stays swappable.

**What adapters may see (H7).** Core services hold a `ReceptionistHandle` (store access). Adapters receive a `Scope` (id, display name, a secret resolver limited to the adapter's own declared names, a private directory, and for a first-party adapter that asks for it a small `ScopeStorage` key-value port), never the store, the registry, the resolver or another capability (9.11). The visitor-facing path gets only a guarded `PublicKnowledgeReader`, whose methods return `PublicEntry`, an allowlisted shape that cannot carry private data, strict-parsed at runtime (not a filter flag on a general reader). The visitor-facing module and its import-boundary test arrive with epic 2's first public route; this epic tests the engine boundary, `http/` against `SystemStore`, and the public listener file's imports.

**First-run path (H2, H4, H5, H6).** The least a user provides is a receptionist name, a brand name and a one-line blurb; research notes a useful receptionist also wants offers and FAQs, and those arrive with the graph epic. Commands are run as `npm run cardea -- <command>`, a script over `node dist/cli.js`, because `npx cardea` resolution was not verified; the smoke test (from F2) runs these exact commands from a clean clone with the network off. How a release tarball is installed is decided in epic 2; this epic checks the pack contents in a dry run.

```
npm ci && npm run build
npm run cardea -- init                    # interactive; --yes --receptionist studio --brand "Example Studio" --blurb "Design consulting." for CI and Docker
npm run cardea -- init --answers answers.yaml   # scripted wizard; secrets only as *_FILE references
npm run cardea -- doctor                  # checks, next-step list, non-zero exit on blocking failures
npm run cardea -- start                   # prints the URL and one line per receptionist (slug, mode, state)
npm run cardea -- receptionist add personal --brand "Example Personal" --blurb "Personal calendar."
npm run cardea -- receptionist list
npm run cardea -- token show | rotate
```

After `start`, the user sees the URL and their receptionist's name, mode and state; `receptionist list` shows the same without a token, and `token show` (explicit, confirmed) gives the token for the API, or `token show --header-file <path>` to keep it out of a process listing. The Docker path is a local container run in phase F3b (section 9.12); compose and hosting are epic 2. On Node below 24.15, `npm ci` fails at once on `engine-strict` naming the required version, and the `bin` entry checks `process.versions.node` before importing `node:sqlite`, so `doctor` can still name the problem. FTS5 is a `doctor` warning here and a requirement from the graph epic. Later commands find the home through `CARDEA_HOME` or `--home`, default an XDG data directory (`/data` in the container); `init` prints the resolved path and the line to export.

`init` is idempotent. It sets `umask 077` at process start, creates directories 0700, generates a 256-bit CSPRNG operator token into `secrets.env`, and never prints it.

Secrets are never accepted as flags (shell history, `ps`): stdin, `--*-file`, `*_FILE` variables or environment only, with no echo.

`doctor` checks Node, FTS5, `foreign_keys`, the home writable and not inside this checkout (realpath) nor any git work tree (U7), database and secret file modes (`.db`, `-wal`, `-shm`), the port, each receptionist's migration level, orphans in both directions (registry row without directory, directory without row), and notes (not failures) "no LLM key: deterministic mode" and "no calendar: links only". A loose mode on a secret or database file is a blocking failure at `start` and in `doctor`, never only a warning.

**A running install.**

A second `start` on the same port fails on the bind; there is no heartbeat row in this epic. The service reads the registry per request, so `receptionist add` is live without a restart. Backup, removal and the `removing` state are epic 4 (receptionist lifecycle, with export and deletion by person, B6); until then the operator removes a receptionist by hand, and the documentation says it is not secure erase.

**Configuration and secrets.**

Environment variables are listed in `.env.example` without values. There is no receptionist YAML in this epic: the wizard and its answers file (validated by Zod `strict()`, naming a missing required field, rejecting inline secret values and token-shaped values) are the one scripted path, and the database is authoritative. Config holds secret names, never values. A `Secret` wrapper redacts in `toString`, `toJSON` and `inspect`.
Secret keys are `<receptionist>/<adapter-id>/<NAME>` with an install-level default under the reserved scope `_install`; resolution is the receptionist's own key first, then the install default unless the secret spec says `receptionistOnly`, and `doctor` lists every use of an install default (U4). An adapter can resolve only names in its own specs, and the operator token's name is reserved (9.11).
Said plainly: 0600 files protect against other local users only, not against the same user, root, a stolen disk or a home-directory backup; environment variables show in `/proc` and `docker inspect`; nothing is encrypted at rest and no vault is claimed.

**Operator token.**

One token per install, spanning every receptionist by design, kept off any visitor-facing route. Constant-time compare; failed auth is logged without the token; `rotate` replaces it.

**Connectors and adapters.**

Superseded by D16 and D17 and revised by D20 to D23; the design is in sections 9.2 to 9.6 and 9.11. The foundation delivers the adapter mechanism (in the engine package), not only a secrets connector. Real in this epic: the `secrets` capability with the `secrets.local` adapter (environment and 0600 files, per receptionist with an install default), `Secret`, and a no-tools marker type for the future `llm` contract (a documented invariant: an LLM call that reads untrusted text has no tools and no internal records; the contract itself waits for epic 2). `TemplateReply` and `renderTemplate` move to epic 2's screening slice. Contracts for `numbers`, `calls`, `meetings`, `stt`, `tts`, `llm`, `calendar` and `email` land with the epic that implements their first adapter (section 9.5). Telemetry, notifications and approvals are not capabilities of this epic. A Pantheon seam is a documentation point, not code (P1, P2).

**Knowledge seam (V1, H8, P3).**

The seam is the `memory` capability (D18, section 9.7). Its contract is `put`, `get` and `public()`, marked unstable until epic 2 defines the engine's memory needs and epic 4 builds the graph, with one adapter, `memory.builtin`, stored in the receptionist's own file through `ScopeStorage`; entries are `public` or `private`, default `private`. `PublicKnowledgeReader` returns an allowlisted projection with no edges from public to private nodes and no neighbour properties. FTS is a leak path (matching and snippets), so epic 4 needs a separate public index or a filter before matching, with a test. "Works" here means: default is private; a missing or tampered visibility reads as private; the public projection of A never includes B or private entries; the guarded reader strict-parses every result and fails closed. A passing test entitles the graph epic to the pattern, not to any claim about FTS or recursive CTEs over SQLite.

**Listeners and trust boundary.**

One process, two listeners, each its own Fastify instance. The operator listener binds `CARDEA_HOST` (default `127.0.0.1`; the container sets `0.0.0.0` inside and is run with no published port, phase F3b; a loopback-only publish and hosting are epic 2) and serves `/health` (fixed shape, version read from `package.json`), `GET /api/v1/status` and the operator API; all but `/health` need the bearer token. The public listener is off unless `CARDEA_PUBLIC_PORT` is set, has no shared decorators, connectors or store, cannot import them, and serves no routes. Startup refuses one port for both. The binding rule (a receptionist is derived server-side from the route plus a credential resolved through the registry, never from a body or client claim; a signature for A fails against B) and the decision whether ids sit in paths or headers (B1) arrive with epic 2's first public route, because no route exists here to test them. Enabling the public listener writes a system audit row and a startup log line.

**Logging and data hygiene.**

One `redact()` serves the logger, `last_error` and audit writes; Pino redacts authorization, `x-*-signature` and cookie; bodies are never logged. `audit_log` columns are fixed (actor, kind, from_state, to_state, rule_id, ref_id, ts) with opaque ids only; there is no `lane` column. The personal-data scan covers the whole tracked tree (`git ls-files`): emails outside `example.com`, `example.org` and `.test`, URL hosts outside an allowlist, `home`, `Users` and calendar-URL patterns, token prefixes. Host paths (`$PANTHEON_ROOT/`, `home`, `mnt`, `srv`, drive letters, `tilde-slash`) fail the scan everywhere. D15 decided that `.pHive/` and the Pantheon notes in `CLAUDE.md` ship, so the scrub runs in F1, once, with no allowlist, and a pre-commit check stops new host paths in `.pHive/` (9.11). An operator-local denylist outside the repo (`CARDEA_SCAN_DENYLIST`) catches names the rules cannot know. It runs in `scripts/verify`, CI and pre-commit.

**Container, CI, release (D11).** The Dockerfile, `.dockerignore` and a local container run stay in this epic, phase F3b, with the hardening list (digest-pinned base, numeric non-root user, read-only root, dropped capabilities, no published port); the compose file, hosting guide and image publishing move to epic 2's hosting slice (amendment, section 9.12).
`ci.yml` (it runs `scripts/verify`, so CI and the local gate are one list): one job named `ci`, on `pull_request` to `dev` and `main`, on `push` to `dev` and `main` (read-only, no secrets) and `workflow_dispatch`, `permissions: contents: read` at workflow level, `persist-credentials: false`, every action pinned by full SHA with Dependabot for actions, never `pull_request_target`, no secrets in PR workflows; steps are `npm ci`, lint, typecheck, build, tests, the scan, the docs-check and `npm audit` (a gate with a documented exception path; the only step needing the network). CI is the gate of record; pasted local output is a convenience.
`scripts/release-gate`, the package check, SECURITY.md, the history scan and `release.yml` move to epic 2's first-release slice (D23): none is needed before a release exists. What stays here is `release-dry-run.yml` (`workflow_dispatch`, `contents: read` only, no release permission), which runs `verify`, packs both packages, checks their contents and uploads them as an artifact, so the first real tag is not the first run of the YAML.
`scripts/verify` runs the same commands plus, from F2, a fresh-clone smoke (the README commands: `init --yes`, `receptionist add`, `doctor`, `start`, status, assert isolation). Its output goes in every PR description (U6).

D11 without branch protection is an interim, and the document says so: the pre-push hook is bypassable and not installed on clones; a `guard.yml` on pushes to `dev` and `main` fails and opens an issue when a commit has no merged PR, so it detects and cannot block. It also checks that the PR head SHA had a green `ci`, and counts a commit as merged when the API associates it with a merged PR (squash commits are not merge commits). Compensating controls are the release gate (epic 2), 2FA and no long-lived tokens. The operator accepted the interim as a risk until the repository is public (D14), so no date is set. 
Before the repository is ever public (epic 2's release slice): scan all history (every branch and tag) for secrets and personal data, and fix author emails (noreply, `.mailmap`, or a fresh squashed history). The F1 scrub fixes the current tree only; earlier commits on `dev` keep host paths, so a history scan cannot pass on current history and going public needs a fresh squashed or filtered history. LICENSE (F1) and SECURITY.md (epic 2) precede any visibility change.

**PR shape (U5).** Superseded: one PR per slice, each tested locally and in CI, not one epic PR (section 9.1 and the vertical plan). After the first code slice a PR proves Actions runs on this account; if it does not, work stops for the operator (A4).

**Vertical slices.** Superseded by `vertical-plan.md`, which cuts eight slices (F0 to F7) from `horizontal-plan.md`: F0 workspaces, package boundary, walking skeleton and CI; F1 guards, scan, scrub, licence and docs; F2 home, registry, receptionist store, `init`, `receptionist add|list`; F3 `start`, auth, listeners, `doctor`, token; F4 adapter mechanism and secrets capability (security audit before merge); F5 settings, memory interface, built-in adapter and the swap proof; F6 wizard framework and the extension proof; F7 release dry run and handoff.

Requirements by slice are listed in the vertical plan; the PRD (S0) carries R0.14 to R0.17 for the mechanism, settings, wizard and package boundary.

**Definition of done.** Epic: every slice merged to `dev` by its own PR with CI green on the PR head SHA; `scripts/verify` green on `dev`; every remaining R0 requirement has a passing BDD spec; the engine's import-boundary test passes; the wizard extension test (a test-only `numbers` adapter is set up with no change to wizard, settings, CLI or HTTP code) passes; the fresh-clone walkthrough passes; docs reconciled; the scrub done and the scan strict; the handoff document written. There is no `dev` to `main` PR, no tag and no GitHub release (D12, D23). The full definition is in the vertical plan.

## 4. What Could Go Wrong

- **High: D11 is a convention, not a control.** A direct push to `dev` or `main` is possible; the guard detects after the fact. Decision A4.
- **Resolved: a release with no graph.** D23 replaces the question: the first release is cut when a wizard-set-up receptionist can take and screen a real call (epic 2). The risk that remains is a long-lived `dev` that nobody can pull as a release; the walkthrough and the `scripts/verify` smoke cover it.
- **High: the repository is private.** A release or a clone cannot be pulled by anyone but the operator until it is public, and nothing here scans history. The history scan, SECURITY.md and the fresh-history decision are in epic 2's first-release slice; decision A5.
- **High: scope growth.** D16 and D17 added the adapter mechanism, settings and wizard, and D22 added a second package. The plan answers by cutting everything that neither epic 2 nor install safety needs: eight slices, one PR each, down from thirteen.
- **Medium: first-run friction.** More than a name, a brand and a blurb defeats "easy". The fresh-clone smoke is the guard, timed by someone who did not write it.
- **Medium: `node:sqlite` still moves.** The adapter, `sqlite_version()` and CI on the image's Node contain it.
- **Medium: secrets on disk.** Plain 0600 files; a backup of the home copies them. Backup excludes `secrets.env`.
- **Medium: CI availability.** If Actions cannot run, the local `scripts/verify` stays the gate but the guard and CI cannot be shown to work; the epic stops after F0 (U6).
- **Medium: public docs expose the host.** `.pHive/` and `CLAUDE.md` ship (D15) and named this host and sibling private repos. The F1 scrub fixes the current tree; the pre-commit check and the strict scan guard new files. History keeps the old paths until the fresh-history step in epic 2.
- **Medium: the mechanism is built before most of its capabilities exist.** The contract map has placeholders for everything except `secrets` and `memory`. Section 9.5 and 9.11 explain why this does not force rework and what would: a capability that needs a different lifecycle (`calls`), which is why `lifecycle` and `routes` are reserved as types now.
- **Low: unverified versions** of Biome and vitest; pin what `npm view` shows. **Low: personal data** in the repo; the scan and a value-free `.env.example`.

## 5. Dependencies and Constraints

External: Node 24, Fastify 5, zod, vitest, Biome, `tsc`; no network at test time except `npm audit`. Internal: the slice order and dependencies are in the vertical plan. S1 later needs this epic's receptionist model, secrets resolution and raw-body path (added then); S2 needs the listener decision and the graph's public projection. No tag exists and this epic cuts none (D12). Environment: agent scratch lives under `$PANTHEON_ROOT/scratch/cardea/`; tests set `CARDEA_HOME` to a temp directory and never touch a real home. Concerns on every story: documentation, generic-core, receptionist scoping, easy-standalone-setup (C3), pr-and-release-process (C3). Trust-boundary and guest-leak-prevention attach to F3 to F5. For connectors with no caller here, "real and tested" is deferred to the epic of the first caller, and `standalone-and-pantheon-modes` applies from then. Pantheon work is separate and not tracked here.

## 6. Open Questions

Each has the team's recommendation first, then the alternative. A1 to A5 are closed: A1 by D12 and then amended by D23 (the first release follows epic 2, not the graph), A2 and A3 by D13, A4 by D14, A5 by D15.

**A. Answered by the operator (D12 to D15); kept for the record. See section 9.**
- A1. Where the knowledge graph lands and what the first release is. Recommended: (B1) the foundation releases as 0.1.0 with no graph, and the graph epic is next as 0.2.0. A user pulls 0.1.0, creates receptionists, sees them listed with name, mode and state, and can back up and remove them; they do not see any knowledge, offers, FAQs, contacts or visitor chat. This follows D11 (every epic ends in a release). Alternative (B2): the foundation merges to `dev` as a milestone with no release, and the first release to `main` is cut after the graph epic, so the first thing anyone pulls down has a working graph. A user of `main` sees nothing until then; a user of `dev` sees what B1 shows. It needs D11 amended to allow a milestone without a release. Alternative (A): the graph inside this epic. A user sees a receptionist that knows its brand, offers and FAQs, with a contact import and a public projection; the epic roughly doubles in risk and takes the longest to ship.
- A2. Isolation: a file per receptionist plus a registry (recommended: structural, per-receptionist backup and deletion) or one database with composite keys and a scoped repository (one backup, discipline instead of structure).
- A3. Stack: confirm Node `>=24.15` with `node:sqlite`, Fastify 5, Zod, Biome, vitest, npm, a Dockerfile here and two listeners with the public one off (recommended), or change an item (better-sqlite3, `node:http`, ESLint plus Prettier).
- A4. D11 enforcement while branch protection is unavailable. Recommended: accept the interim controls (convention, pre-push hook, guard workflow, release gate, 2FA) as a recorded risk, with a date before the first release to `main` by which A4's alternatives are chosen. Alternatives: upgrade the GitHub plan (real protection, a cost); make the repository public after the history scan (free protection, and the repo is meant to be open source, but all history is exposed).
- A5. Whether `.pHive/` planning files and the Pantheon-specific instructions in `CLAUDE.md` ship in the public repository, and the licence. Recommended: neither ships (keep them on a private branch or remove them before going public; the scan allowlist is temporary), and MIT as assumed. Alternative: ship them and scrub host paths and sibling repo names. MIT also lets anyone host a competing service, which bears on the later wrapper product; that is a business decision.

**B. Decisions for later epics that this one surfaces**
- B1. How a public route names its receptionist and carries session ids against D5 and R2.1: paths (recommended) or a header or body. Decide against a standalone install's needs before S2 planning (P1).
- B2. Google Calendar watch needs a third public path (`POST /webhooks/v1/gcal`) against "only two paths cross the edge". Decide at S1 planning (P1).
- B3. Where self-hosting lands: epic 2's hosting slice, before the first release, because a real call needs a reachable instance (D23). Compose and the hosting guide move there; the Dockerfile stays here (section 9.12).
- B4. Shared signals across receptionists: an operator-owned read-only seed list copied into each, never learned data. Decide in the graph epic.
- B5. Pantheon mode: a separate later epic; its known obstacles belong to that epic's research.
- B6. Retention, deletion by person and export for third-party personal data in the graph. Graph epic.
- B7. Whether the names contacts, memory and pipeline context survive as connectors once the graph exists. Graph epic.

**C. Assumptions this epic proceeds on unless told otherwise**
- C1. `Store` methods return Promises; the driver stays synchronous.
- C2. A slug is immutable; a brand is a property and receptionists may share one.
- C3. The home defaults to an XDG data directory (`/data` in the container); tests use a temp directory.
- C4. One operator token per install, retrievable with `token show`.
- C5. No LLM key is needed to start; the install runs in deterministic mode.
- C6. Receptionist YAML seeds once; the database is authoritative afterwards.
- C7. Distribution is `git clone` plus the GitHub release tarball; npm publish is out.
- C8. D3 order applies per receptionist: `shadow` first, then `hold`, then `active`.
- C9. If Actions cannot run on this account, work stops at F0 for the operator's call.
- C10. The `ci` job name is stable so it can become a required check.

## 7. Verification Strategy

```
VERIFICATION PLAN:
  Tools: vitest (BDD names mirroring PRD R0.x), tsc -b, Biome, npm audit, the personal-data scan, a first-run smoke script
  Platforms: Node 24.15+ on Linux (dev host and CI image); no browser or mobile
  Automated (per-slice lists are in the vertical plan): engine import-boundary test and reuse proof; health shape and version; migrations per receptionist, one failure not blocking others; sqlite_version and FTS5 doctor warning; two-receptionist isolation by id; slug attack inputs; wrong-file guard; `http/` cannot import SystemStore; 404 on the wrong listener and refusal of a shared port; bearer token, failed-auth logging, token rotate; init and receptionist add (flags, answers file, wizard), idempotence; doctor pass and failure cases; secret scoping, reserved token name, install-default rule; guarded public reader (per-request, strict parse, fail closed, hostile adapter, tampered visibility); swap on a running service; settings confirmation and audit; the `numbers` extension test; secret redaction grep; workflow lint, guard script with a stubbed `gh`, pack contents; whole-tree scan with the scrub
  Manual: a fresh clone followed from the README by a person who did not write it; the dry-run release job run once
  Not verifying: any Pantheon service; real LLM, voice, phone, calendar or email providers; load; the public listener beyond "off, empty, 404"; the container beyond the local check in F3b (hosting is epic 2)
```

Tests are written first for each acceptance criterion. Every PR passes `scripts/verify` locally before it opens, and the output is pasted in the description.

## 8. Scale Assessment

Large for one epic, and not a single-session piece of work: eight slices, the first code in the repository, two packages with an enforced boundary, the adapter mechanism, settings, wizard, CI and a branch guard. It is not multi-epic because the conversation, phone and graph work are separate epics (D23). It stays one epic with one PR per slice because the slices share one set of conventions and the cost of review is dominated by F2, F4 and F6. I recommend the H/V path (a structured outline, then vertical slices) rather than straight to stories, because the package boundary, the descriptor shape and the isolation rules need to be fixed before stories are written.

SCOPE_CLASS: single-epic

## 9. Amendments after the gate (D12–D19)

This section records what the operator's gate answers (D12 to D15), further direction (D16 to D19) and the newest direction (D20 to D23, 9.11) change. Where 9.11 and 9.1 to 9.10 disagree, 9.11 wins; the sentences it makes false are corrected in place below. D16 and D17 are the main change: the foundation now delivers the adapter mechanism, the settings model and the wizard framework. Nothing here brings telephony, voice, calendar or email implementation into the epic.

### 9.1 Gate answers D12 to D15

**D12, knowledge graph is its own epic and the first release follows it (A1).** The graph epic is planned and built next. This epic merges to `dev` as a milestone with no release.
- `package.json` carries `0.1.0-dev.0`. `GET /health` reports it. The graph epic bumps to `0.1.0` when it releases.
- No `dev` to `main` PR, no tag, no GitHub release in this epic. The "release" lines in the definition of done and the `v0.1.0-rc.1` dry run are gone (PRD R0.11, R0.12).
- Decision on the release workflow, as the operator asked (revised by D23 and the plan review): `release.yml`, `scripts/release-gate`, the pack-contents gate for a real release, SECURITY.md and the history scan all move to epic 2's first-release slice, where they can be proven by the first release. This epic keeps only a dry-run job (`release-dry-run.yml`, `workflow_dispatch`, read-only) and a pack-contents test, so the first real tag is not the first run of the YAML. A `-dev` version is never releasable; that rule is the gate's and arrives with it.

**D13, build choices confirmed (A2, A3).** No change to the stack or to the file-per-receptionist layout. Zod now also validates settings and adapter settings.

**D14, branch rule enforcement (A4).** Interim controls accepted as a risk until the repository is public: convention, a pre-push hook, `guard.yml`, the release gate. No date is set. Two consequences. First, the guard lands early (F1) so every later PR is under it. Second, "one PR for the whole epic" is dropped: each slice is a PR to `dev` (vertical plan, PR strategy). "Fully tested locally" is defined as `npm run verify` passing, with its output in the PR description.

**D15, MIT and what ships (A5).** MIT, `LICENSE` lands in F1. `.pHive/` and the Pantheon notes in `CLAUDE.md` ship in the public repository, so host paths (`$PANTHEON_ROOT/...`, `home/...`) are scrubbed to placeholders in F1 by `scripts/scrub-host-paths`, the scan is strict with no allowlist from then on, and a pre-commit check stops new ones in `.pHive/`. The all-history scan, SECURITY.md and the decision to publish from a fresh squashed or filtered history stay gates before the repository goes public; they move to epic 2's first-release slice, and going public is not in this epic.

### 9.2 What D16 and D17 change

A person sets up a receptionist through a simple wizard and changes the choices later; every external capability sits behind a wrapper layer with interchangeable adapters. So the foundation delivers three things and proves them with real adapters of the two capabilities that need no outside service (secrets and memory):

1. **The adapter mechanism.** A closed list of capabilities, an adapter descriptor, a registry, a per-receptionist resolver, a conformance harness.
2. **The settings model.** What a receptionist records: type, capability level, response rules, and the adapter and settings it uses for each capability.
3. **The wizard framework.** One flow assembled from steps that adapters contribute, used by `init`, `receptionist add` and `settings wizard`.

This replaces the earlier rule "an interface lands in the epic of its first caller" for the mechanism. It keeps the rule for capability contracts (section 9.5).

### 9.3 The capability registry

Capability ids are a closed list in code. The engine package declares the ids it consumes; the application reserves the rest and passes all ten to the registry (9.11). A registry accepts whatever closed list its consumer gives it.

| Capability id | What it wraps | Id declared by | Scope | Adapters in this epic |
|---|---|---|---|---|
| `secrets` | where secret values come from | engine | install-wide | `secrets.local` (in the application) |
| `memory` | what a receptionist knows | engine | per receptionist | `memory.builtin` (in the engine) |
| `llm` | language model calls | engine | per receptionist | none |
| `stt` | speech to text | engine | per receptionist | none |
| `tts` | text to speech | engine | per receptionist | none |
| `numbers` | find, buy, release and bind a phone number (setup time) | application | per receptionist | none |
| `calls` | inbound call, media, transfer, hang-up (runtime, session-scoped) | application | per receptionist | none |
| `meetings` | join a meeting | application | per receptionist | none |
| `calendar` | availability and booking | application | per receptionist | none |
| `email` | sending and reading mail | application | per receptionist | none |

`secrets` is install-wide because a receptionist's other adapters need it to resolve their own secrets, so it cannot depend on them. In this epic its choice is fixed to `secrets.local`; storing a choice waits for a second secrets adapter. Every other capability is chosen per receptionist. The earlier single `telephony` id is split into `numbers` and `calls` now, because a settings migration later would cost more than one id. Epic 2 may move the `calls` and `meetings` contracts into the engine if its turn loop needs a channel contract.

The registry is a pure function of the code: a static array of descriptors in `apps/receptionist/src/adapters/index.ts`. There is no dynamic loading of adapters from disk or the network: loading arbitrary code into a process that holds secrets is a trust decision for a later epic, and "third party" means a pull request or a fork for now. Tests build a registry from an array, so a test-only adapter can be injected without touching the real list.

### 9.4 What an adapter declares

The descriptor, the scope, the registry and the resolver live in `@cardea/conversation` (9.11).

```ts
interface AdapterDescriptor<C extends string> {
  id: `${C}.${string}`;              // e.g. "memory.builtin"; unique, stable, never renamed
  capability: C;
  title: string; summary: string;    // shown in the wizard and in `adapters list`
  firstParty: boolean;               // only first-party adapters may set needsStorage
  needsStorage?: boolean;            // gets Scope.storage, a key-value port; never the store
  lifecycle?: "singleton" | "session";   // reserved hint for `calls`; no behaviour in this epic
  routes?: unknown;                  // reserved: adapter-contributed routes mounted by the core; no behaviour
  settingsVersion: number;
  settingsSchema: ZodObject<...>;    // strict; every field has a default or is required
  secrets: SecretSpec[];             // { name, purpose, required, receptionistOnly? }
  wizardSteps: WizardStep[];         // data only (section 9.8)
  doctor(ctx: DoctorContext): Promise<DoctorFinding[]>;   // offline
  create(scope: Scope, settings: Settings<C>): Promise<CapabilityContracts[C]>;
}
```

- **The factory takes a scope, not the store.** `Scope` carries an id (a receptionist's id in the application), a display name, a secret resolver limited to the adapter's own declared names, a private directory, and for a first-party adapter with `needsStorage` a `ScopeStorage` port. The application backs `ScopeStorage` with the `adapter_kv` table of that receptionist's file. Nothing handed to `create` or to `doctor` exposes the registry, the resolver, another capability or another scope.
- **Adapters cannot reach each other.** A call that needs speech, a model and memory is composed in the layer above adapters (the application or the engine's turn loop), never by one adapter resolving another.
- **Secrets are declared, never stored in settings.** A `SecretSpec` names a logical secret. Storage key: `<scope>/<adapter-id>/<NAME>`, with an install-level default under the reserved scope `_install`. Resolution is the scope's own key, then the install default unless the spec says `receptionistOnly`. A name not declared by that adapter is refused; the operator token's name is reserved and no spec can resolve it. `doctor` lists every use of an install default.
- **`doctor` checks.** Each returns findings `{ level: ok | note | warn | fail, message, fix? }`, offline. A thrown error becomes a `warn`. There is no timeout machinery and no `--online` in this epic. A failed required secret is `fail`; an optional one is `note`.
- **Failure shape.** `create` may reject; the resolver turns that into `unavailable` with a reason, never an exception to the caller.
- **No adapter without a wizard story.** The registry refuses to build if an adapter has settings or secrets but no wizard steps, or no `doctor`. This is how "easy setup is a requirement of every capability" (D16) is enforced.
- **Conformance.** The engine exports `runMemoryConformance(factory)` from `@cardea/conversation/testing`; every memory adapter must pass it, a reusing product's too. There is no separate suite for `secrets` (one adapter, tested directly).
- Dropped from the first descriptor: the `features` list, the per-adapter `migrateSettings` hook (the version number stays), the `fallbackToInstall` flag (the key format replaces it) and the doctor timeout and `--online`.

The resolver, `createResolver({ registry, choose, scopeFor })`, reads the scope's chosen adapter and settings through `choose`, validates, calls `create`, caches the instance with the settings revision and rechecks the revision on each call (one-row read in the application), so a CLI change is seen by a running service without a restart. It calls `dispose()` on a replaced instance.

### 9.5 Which contracts are fixed now and which are left

`CapabilityContracts` is a TypeScript map from capability id to the interface a created instance implements. In this epic:

- **Fixed now:** `secrets` (resolve a logical name to a `Secret`, set, delete, list names, scoped) and `memory` (`put`, `get`, `public(): PublicKnowledgeReader`; the minimum, marked unstable). Both are proven by real adapters.
- **Left to the epic that implements the first adapter:** `llm`, `stt`, `tts`, `numbers`, `calls`, `meetings`, `calendar`, `email`. Their entries in the map are `unknown`. The `llm` contract is explicitly open: a voice turn needs streaming and latency budgets, so `completeStructured(schema, prompt)` is not fixed now. What is fixed is the trust rule: a documented invariant that an LLM call that reads untrusted text has no tools and no internal records, and a branded no-tools marker type in the engine that the epic 2 contract must use.

Why that does not force rework. The registry, the settings model, the wizard and `doctor` never call a contract method. They use the capability id, the descriptor's schema, steps and checks, and the instance as an opaque value. Settings are a map keyed by capability id, so adding or splitting a capability needs no schema change. When an epic replaces `unknown` with an interface it adds one type, one conformance suite and its adapters; no settings migration, no wizard change, no registry change. What would force rework is a capability that needs a different lifecycle than create-once-per-receptionist (a live inbound call). That is why `create` returns a factory-owned instance, the resolver supports `dispose()`, and the descriptor reserves `lifecycle` and `routes` as types now.

### 9.6 The settings model

A receptionist's settings are one validated document, stored in a `settings` table in its own file (one row per top-level key, plus a `settings_revision` counter in `meta`). The database is authoritative; there is no YAML seed.

```yaml
settings_version: 1
type: incoming-calls          # a string checked against the type-preset table in code
level: basic                  # basic | responding   (D19)
response_rules:               # D19; its own version, unknown keys preserved
  version: 1
  may_respond: false
adapters:                     # a map keyed by capability id (every id except secrets)
  memory:    { id: memory.builtin, settings: {} }
  llm:       null
  stt:       null
  tts:       null
  numbers:   null
  calls:     null
  meetings:  null
  calendar:  null
  email:     null
```

- **Level.** `basic`: take or join a call, find out what the caller needs, forward to the operator if it fits, otherwise book on the calendar. `responding`: may also answer from knowledge within `response_rules`. A level is a setting, so it can be raised later.
- **Type.** A preset in code, not a closed enum in the stored document, so adding a type is a code change and not a migration. A preset sets the default level, the capabilities the wizard asks about and the capabilities the type requires (`requires(type)`, code data, never stored per receptionist). `incoming-calls`: basic; numbers, calls, stt, tts, llm, calendar, memory. `full`: responding; the same plus email and meetings. `internal-call-centre`: responding; the wizard asks for the memory adapter and does not default it, because this receptionist answers from account information in a different memory system. All three are expressible and storable now. Nothing acts on them yet except the wizard's question list.
- **Response rules are permissive.** They carry their own version and preserve unknown keys, so epic 4 adds fields without a migration. Adapter settings stay strict.
- **Safety.** `may_respond` stays false until set explicitly, whatever the type. Raising `level` or `may_respond` needs an explicit confirmation.
- **Validation.** On every write: the adapter id must belong to that capability in the registry; the adapter's strict `settingsSchema` must accept the settings; response rules must parse. A receptionist whose stored settings name an adapter the running version does not know is `blocked` with a clear message and does not stop the others.
- **Audit.** Every change writes one `audit_log` row: kind `settings_changed` or `adapter_changed`, the key, the from and to values for level, `may_respond`, type and adapter ids, and the actor (the CLI plus the OS user). Setting values and secrets never go to the audit log.
- **Versions.** `settings_version` is migrated forward like the database; each adapter has its own `settingsVersion`.

Changing settings later (CLI now, a UI later calling the same service functions):

```
cardea settings show [<slug>] [--json]
cardea settings set <slug> <key> <value>            # level, type, response_rules.may_respond, adapters.<cap>.settings.<field>
cardea settings adapter <slug> <capability> <adapter-id|none> [--yes]
cardea settings wizard <slug> [<capability>]
cardea adapters list [--capability <id>]
cardea adapters show <adapter-id>
cardea adapters check <slug> [<capability>]         # doctor findings plus a self-test through the resolver
```

Switching an adapter does not move data: the old adapter's data stays where it is, unencrypted at rest, and switching back finds it; the command says so and needs `--yes`. Syncing or adapting between memory systems is a job for a later adapter. Read-only API routes for adapters and settings are not in this epic (UI epic).

### 9.7 What D18 and D19 change

**D18, memory built in and pluggable.** The `memory` capability is the knowledge seam. `memory.builtin` is the adapter that works with nothing installed. It lives in the engine package, stores through `ScopeStorage` (SQLite-backed in the application, in-memory for tests and for products with no database) and reads a missing or tampered visibility as `private`. Epic 4 replaces its body with the real graph while keeping the id, so no receptionist's settings change. The swap is proven with the engine's test-only second adapter; a shipped `memory.file` is cut, and the first real second adapter (the operator's own memory system, then others such as the one GigRadar uses) comes in epic 4 through the same descriptor. Different receptionists can use different memory adapters; the F5 and F6 tests do exactly that. The trust rule is kept: the visitor-facing path receives only the guarded reader; the composition root fetches the memory instance per request and hands over the reader, and the visitor-facing code cannot import the registry, the resolver or the store.

**D19, levels and types.** Section 9.6. The settings can say "incoming calls only", "full" and "internal call centre with a different memory adapter" now. The trust rule for the next levels holds in the model: any LLM turn that reads untrusted text runs through the zero-tool `llm` contract, and `response_rules` can only narrow what a template or the public reader may return.

### 9.8 The wizard framework

A step is data: `{ id, title, help?, fields[], when?(answers), check? }`. A field is `{ key, kind: text | choice | boolean | number | secret, label, help?, default?, schema }`. Adapters contribute steps; they never read stdin or print. The runner does the I/O, so every step can be tested with scripted answers and a UI can render the same plan later.

Assembly, as a pure function `buildWizardPlan(registry, answers)` that returns the next step:
1. **Identity** (core): receptionist name (slug), brand, one-line blurb.
2. **Type** (core): the three types with a line each; sets the default level.
3. **Adapter choice**, one generated step per capability the type asks about, with choices from `registry.adaptersFor(capability)` plus "set up later". A capability with no adapters is shown as one line, "not available in this version", and skipped.
4. **Each chosen adapter's own steps**, in order, filtered by `when`. A `secret` field is read without echo and sent to the `secrets` adapter, never into settings or an answers file; an answers file may name a `*_FILE` instead.
5. **Review** (core): the choices, secrets masked; confirm, or skip with `--yes`.
6. **Apply** (core): one transaction for profile, settings and audit rows, then secrets; on any failure everything this run created is removed.
7. **Verify** (core): offline doctor findings, then the one next command.

Front ends: an interactive prompt on a terminal (Node `readline/promises`, no dependency), `--answers <file>` for scripts and CI, and `--yes` (defaults for everything). `init` is the wizard run for the first receptionist; `receptionist add` is the same wizard; `settings wizard <slug> [capability]` runs steps 3 to 7 for one capability. The very simple path is: name, brand, blurb, accept every default, and a working receptionist exists with the built-in memory.

### 9.9 How the mechanism is proven here

- **Boundary:** the engine's import-boundary test (it imports nothing from the application, HTTP, the CLI or `node:sqlite`; its one dependency is Zod), and a reuse proof: a registry and resolver for a toy capability with a non-receptionist scope, built inside the engine package.
- **Swap:** `memory.builtin` and the engine's test-only second adapter pass the same conformance suite; a test swaps a receptionist from one to the other on a running service while a second receptionist keeps its own choice; the swap-during-an-in-flight-reader-call, hostile-adapter and failed-adapter tests cover the guarded reader.
- **Secrets capability:** `secrets.local` real, with scoped keys; a test-only secret-bearing adapter proves that two adapters cannot read each other's secret and that the install-default and `receptionistOnly` rules hold.
- **Wizard and extension:** a test-only adapter of the reserved capability `numbers`, with a secret field and a conditional step, is set up through the wizard with scripted answers; no code under the wizard, settings, CLI or HTTP names a capability id except through the id list and the preset table. Rollback on failure is tested.
- **Not proven, on purpose:** any adapter that talks to a network service. Those arrive with their capability.

### 9.10 Changes to the PRD and to open questions

PRD S0 gets R0.14 (adapter mechanism), R0.15 (settings model), R0.16 (wizard framework) and, in revision 5, R0.17 (package boundary); ids stay stable and anything cut is marked "moved to <epic>". The earlier open points are closed: `telephony` is split into `numbers` and `calls`; `secrets` stays install-wide; the PR-per-slice recommendation stands.

### 9.11 Amendments after D20 to D23 and the plan review (revision 5)

D20 to D23 (the newest operator direction) override the earlier ordering, and the team review of the first plans changed the design in the ways below. Where this subsection and 9.1 to 9.10 disagree, this one wins.

**Order and purpose.** The core of Cardea is a conversational screener that joins phone calls and meetings (D21). The order is: (1) this foundation, merged to `dev` with no release; (2) the conversation engine with built-in memory plus the phone path, ending in the first release, 0.1.0 (D23); (3) joining meetings as a screener; (4) deeper memory, the knowledge graph, response rules and receptionist types. Only this epic is planned in full. Calendar is a supporting piece, the fallback when a call cannot be forwarded. The foundation is the base epic 2 stands on, not a product milestone, so it is cut down to what epic 2 needs underneath it and what keeps an install safe. The list of what was cut or moved, and where each went, is in the vertical plan, section 1.

**Engine package and who owns the adapter mechanism (D22).** The repository is npm workspaces. `packages/conversation` (`@cardea/conversation`) is the extractable engine: in this epic it holds the adapter mechanism, the memory interface with `memory.builtin`, `Secret`, the guarded public reader, the no-tools marker, the conformance harness and test adapters (export `./testing`); epic 2 adds the turn loop and model adapter contracts. It depends only on Zod, and a boundary test proves it imports nothing from the application, HTTP, the CLI or `node:sqlite`. `apps/receptionist` is the application: CLI, wizard, settings, home, store, `secrets.local`, HTTP, composition root. The engine owns the mechanism because it consumes adapters itself, because a product that reuses it must register its own adapters without a receptionist or a Cardea home (the mechanism is written against a generic `Scope`), and because it must not depend on the application for what it runs on. The wizard's step and field types sit with the descriptor; the plan builder, runner and settings model stay in the application.

**Capability split.** Reserved ids: `secrets`, `memory`, `llm`, `stt`, `tts` (declared by the engine) and `numbers`, `calls`, `meetings`, `calendar`, `email` (reserved by the application). `telephony` is replaced by `numbers` (search, buy, release, bind; setup time) and `calls` (inbound webhook, media, transfer, hang-up; runtime, session-scoped). Only `secrets` and `memory` have contracts and adapters in this epic.

**Composition above adapters.** Adapters cannot resolve other capabilities or other scopes; the scope handed to `create` and `doctor` exposes none of the registry, the resolver or other adapters. Wiring `calls` to `stt`, `tts`, `llm` and `memory` is done in the layer above (the application or the engine's turn loop). This resolves the architect's request for a sanctioned way for one capability to use another against the security reviewer's requirement that adapters cannot reach each other.

**Secret key format.** `<receptionist>/<adapter-id>/<NAME>`, with an install-level default under the reserved scope `_install`. `resolve` rejects names an adapter did not declare; the operator token name is reserved; `receptionistOnly` specs (signing secrets, from epic 2) never read the install default; `doctor` lists install-default use. `fallbackToInstall` is dropped.

**Reader wrapping.** The composition root wraps every public-reader result in a runtime strict parse of the `PublicEntry` schema (`guardedPublicReader`, exported by the engine). The visitor-facing path fetches the reader per request, never holds one from startup, and a failed, unavailable or disposed adapter yields an empty reader, never the previous adapter. An adapter without visibility support returns an empty public reader. Missing or tampered stored visibility reads as `private`.

**Settings.** `response_rules` is permissive (own version, unknown keys preserved); `type` is a string validated against a preset table in code; `requires(type)` is code data; per-capability slots are a map keyed by capability id; `may_respond` stays false until set explicitly, and raising it or the level needs confirmation; audit rows record from and to values and the actor.

**Wizard.** The wizard framework is built so a new capability is set up by registering an adapter with its steps and nothing else; the proof is a test-only `numbers` adapter set up through the wizard with no change to wizard, settings, CLI or HTTP code. Answers files accept secrets only as `*_FILE` references; no CLI flag accepts a secret; a secret-write failure after the database commit deletes the partial secrets.

**CI, guard and hygiene.** `ci.yml` also runs on push to `dev` and `main`; CI is the gate of record and the guard also requires a green `ci` on the PR head SHA; "merged PR" means a commit the API associates with a merged PR; the guard is a script tested with a stubbed `gh`, with minimal permissions and `env`-passed inputs; a workflow-lint test enforces SHA pins, `permissions`, no `pull_request_target`, `persist-credentials: false` and no secrets. The host-path scrub moves into F1 with a pre-commit check and no allowlist; a generic absolute-path rule and an operator-local denylist are added. The release gate, SECURITY.md, history scan and container move to epic 2; a dry-run release job stays.

**Earlier sentences made false and corrected in place:** the revision line; sections 1 (deliverables, the graph-next statement, the self-host order), 2 (F-number, gate of record), 3 (default policy, layout, connectors, knowledge seam, listeners, config and secrets, hygiene, container and release, vertical slices, definition of done), 4 (release, history, scope, scrub, mechanism risks), 5, 6 (A1 note, B3), 7, 8; and 9.1 (release workflow, D15), 9.3 to 9.7, 9.9 and 9.10, and four appendix rows.

### 9.12 Amendment of 2026-12-11: the container stays, and the phase split (D24)

D24 and the structured outline (`structured-outline.md`) correct three statements above. (1) The Dockerfile, `.dockerignore` and a local container run are part of this epic, in phase F3b; only compose, the hosting guide and image publishing move to epic 2. Sections 1, 3 and 6 (B3) and the verification line were corrected in place; where any other line says the container moves to epic 2, this note supersedes it. (2) Phase F1 is split into F1a (scan, scrub, licence, templates) and F1b (guard, hooks, docs reconciliation), and phase F3 into F3a (listeners, auth, doctor, token commands) and F3b (Dockerfile and container check), so the epic has ten phases and ten PRs. (3) The adapter descriptor has no `lifecycle` field: one singleton instance per receptionist owns its sessions and `dispose()` must drain; route templates are types only and the registry rejects them in this epic; the descriptor carries `descriptorVersion`. Taking phone calls is a core requirement and the next epic builds three providers per capability (D24).

## Appendix: grill finding resolution map

The earlier record was superseded when the direction changed, so its ids are not mapped here.

| Id | Resolved in |
|---|---|
| V1 | Section 1 (plain statement); section 4; open question A1 |
| V2 | Section 0 Terms ("operator listener", "private", "library-level"); PRD R0.7, R0.8 |
| V3 | Section 3, receptionist model; C8 |
| H1 | Open question A1 (B1, B2, A) |
| H2 | Section 3, first-run path (what `start` shows, `token show`) |
| H3 | Section 4 (private repo); epic 2 release slice (history gate); open questions A4, A5 |
| H4 | Section 3, first-run path (`npm run cardea --`, tarball commands) |
| H5 | Section 3, first-run path (`engine-strict`, `bin` check, FTS5 as warning) |
| H6 | Section 3, running install and `CARDEA_HOME` or `--home` |
| H7 | Section 3, what connectors may see |
| H8 | Section 3, knowledge seam (`init --example` cut) |
| U1 | Section 1 (local half versus self-hosting); B3 |
| U2 | No `jobs` table or claimer (section 3, model) |
| U3 | `system_audit` in the registry; removal wording |
| U4 | Section 3, configuration and secrets (only the LLM key falls back) |
| U5 | Section 3, PR shape |
| U6 | Section 3, PR shape (draft PR after F0); C9; section 4 |
| U7 | Section 3, first-run path (blocking modes, home rule) |
| C1 | Section 3, hygiene (scrub in F1, no allowlist); open question A5 |
| C2 | Slice F1 lists every doc to reconcile |
| C3 | Section 5 (concerns applied) |
| P1 | Connectors cut; no `lane` column; B1 and B2 decided standalone-first |
| P2 | Section 3 (no wrapper-only choices kept; Promise store stated honestly) |
| P3 | Section 3, adapters and knowledge seam; F4 to F5 |
