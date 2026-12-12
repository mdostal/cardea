# Design Discussion: cardea-s0-foundation (standalone foundation and first-run path)

Status: revision 4, amended after the second gate. Revision 3 applied the team review and the 24 grill findings (appendix) under the operator's direction at the first gate (D8 revised, D9, D10, D11). The operator then answered the gate questions (D12 to D15) and gave further direction (D16 to D19). Section 9 records what each of those changes; sections 1, 3, 4, 5, 6 and 8 are edited only where they would otherwise say something false. Where section 9 and an earlier section disagree, section 9 wins.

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

It delivers a TypeScript service with a health endpoint; a command-line tool (`init`, `doctor`, `start`, `receptionist add|list|remove|backup`, `token show|rotate`, `settings`, `adapters`); a receptionist model with structural isolation; per-receptionist configuration and secrets outside the repo; **the adapter mechanism, the settings model and the wizard framework (D16, D17, section 9)**; the trust-boundary types (`Secret`, `TemplateReply`, a zero-tool LLM type); a smallest-possible memory seam with two adapters; a container for local runs; CI, a release gate that can be proven without releasing, and the local `scripts/verify` gate. Pantheon, accounts, billing, metering, jobs, and every adapter for telephony, voice, calendar and email are out; only their capability names are reserved.

Plainly, because the operator asked for "a full working knowledge graph" per receptionist: this epic does not contain the graph (A1 answered, D12). After it, a receptionist exists, is listed, can be added, backed up and removed, has a name, a brand, a blurb, a type, a capability level and settings that say which adapter serves each capability, and can swap its memory adapter. It does not yet know offers, FAQs or contacts, answer visitors or touch a phone or a calendar. The graph epic comes next and the first release (0.1.0) follows it.

The operator's order is local first, then self-host. "Works locally" is this epic plus the graph epic; self-hosting starts with a later epic (B3). The Dockerfile here is for local container runs and CI, not a deployment (U1).

## 2. What I Found

The repo has docs only: `README.md`, `KICKOFF.md`, `docs/deep-dive/00` to `03`, `.pHive/`. No `package.json`, no LICENSE, no tags. `main` and `dev` exist on the remote, both unprotected, and the repository is private.

The research (`research-raw-knowledge.md`) settles several things. Rolodex and Mnemosyne cannot be embedded (Rolodex is a single-user Electron app with no stable contact REST contract; Mnemosyne is `private: true` and needs Qdrant and Python). So Cardea keeps its own small graph in its own SQLite. On this host (Node 24.18.1, SQLite 3.53.1) `node:sqlite` has FTS5, JSON functions and recursive CTEs compiled in. Its stability label (release candidate from 24.15) and the Node 28 class rename (DEP0210) come from research item 13, which is unverified, so `node:sqlite` stays behind one adapter file and CI asserts `sqlite_version()` and FTS5.

Two doc conflicts: `docs/deep-dive/01` keys data by `brand_id`, says "SQLite v1, Postgres-ready" and shares domain reputation across brands; D10 scopes records to a receptionist and D8 moves hosting out. Several tracked files also read Pantheon-first (grill C2; the list is in F0).

GitHub: `gh api` returns 403 ("Upgrade to GitHub Pro or make this repository public") for branch protection and rulesets, so D11 cannot be enforced server-side. Actions are enabled; whether this account has minutes is unverified (Heimdall's Actions are billing-blocked). Sibling CI to copy: portunus's gate and rolodex's tag-driven release.

From the earlier review, still valid: `engines` `>=24.15`, Promise-returning `Store`, `schema_migrations`, scoped versus system store with an import-boundary test, loopback bind, bearer token, `TemplateReply`, zero-tool LLM type, allowlisted `audit_log`, `Secret` wrapper, config outside the repo, the whole-tree scan, container hardening, `scripts/verify` as the gate of record. Read "account" as "receptionist".

## 3. My Proposed Approach

**Stack (confirmed by the operator, D13).** ESM TypeScript, strict, `NodeNext`, `tsc` to `dist/`. Node 24 in image and CI; `engines` `>=24.15` with `engine-strict` in `.npmrc`. `node:sqlite` behind a Promise-returning `Store` adapter. The Promise return does not make calls non-blocking; it only keeps a worker-thread move possible. Blocking is fine at this scale; the real stalls are FTS rebuilds, imports, VACUUM and backups, which the graph epic chunks. Fastify 5, Zod `strict()`, Biome, vitest with temp-dir SQLite and no network, npm. Alternatives: better-sqlite3, plain `node:http`, ESLint plus Prettier.

**The receptionist model.** A receptionist is a slug, a display name, brands, a persona, a policy, calendar and sender identities (empty until a slice needs them), and its own knowledge. Public fields are display name and blurb only; persona, policy, identities and secret names are private. Default policy (V3): rollout mode `shadow` per D3, with automation for unknown senders off, and `HOLD_FOR_REVIEW` as the verdict fallback whenever a rule does not decide. The mode is set per receptionist; the glossary says per brand, and F0 fixes the glossary. Each epic adds its own forward-only migrations; this one creates `profile`, `audit_log`, `schema_migrations`, `settings` (section 9) and a `meta` row per receptionist, plus the registry. No `jobs` table or worker: no caller exists, and S1's webhook and dedupe shape define it.

*Layout: one SQLite file per receptionist plus a registry (confirmed, D13).* Under the instance home:

```
$CARDEA_HOME/instance.db                      registry: slug, status, path, cached schema level; system_audit; service heartbeat
$CARDEA_HOME/receptionists/<slug>/cardea.db    profile, audit_log, schema_migrations, meta (and later the graph)
$CARDEA_HOME/receptionists/<slug>/receptionist.yaml   seed config
$CARDEA_HOME/receptionists/<slug>/secrets.env  0600
$CARDEA_HOME/secrets.env                       0600: operator token, optional shared LLM key
```

The profile and policy live only in the receptionist's file; the registry holds no secrets and no copy of them. A slug becomes a path only through the registry: `slug -> path` lookup, never built from request input. A process-local map caches open handles, opened lazily. Slug rules: `[a-z0-9-]{1,32}`, no leading hyphen, reserved names rejected, validated at every entry (CLI, YAML, registry read, route parameter) and again before any join; after joining, realpath and assert containment under `$CARDEA_HOME/receptionists/`; symlinks there are refused. Tests: `../x`, `a/b`, `..`, uppercase, unicode, NUL. Each file carries a fixed `application_id` and its own receptionist id in `meta`, checked on open (wrong-file guard). Every connection sets `journal_mode=WAL`, `busy_timeout` and `foreign_keys=ON`; `audit_log.kind` is text checked by a TypeScript enum, not a SQL CHECK. A `SystemStore` serves only the registry and the migration runner and is not importable from `http/`, the public module or `connectors/`. `system_audit` records "receptionist created" and "removed" (opaque id and timestamp) so they outlive the file.

| Concern | File per receptionist (recommended) | One database |
|---|---|---|
| Isolation | Structural: a handle cannot open another file | Query discipline: composite keys, a scoped repository, a lint on raw SQL, leak tests that also cover FTS and recursive CTEs |
| Backup, export | `VACUUM INTO` per receptionist | One backup; export is a filtered dump |
| Deletion | Remove the directory (not secure erase) | `DELETE ... WHERE` across tables, FTS and `VACUUM` |
| Migrations | One run per file; a failure blocks that receptionist | One run; one failure blocks all |
| Cross views | Need `ATTACH`, which we forbid; overview reads the registry | Easy, which is also the risk |

Cost of the recommendation: N connections and N migrations at six receptionists, and shared data (a disposable-domain list) must be copied in (B4). Code goes through one handle type, so the choice stays swappable.

**What connectors may see (H7).** Core services hold a `ReceptionistHandle` (store access). Connectors receive a `ReceptionistRef` (id, display name, a secret resolver scoped to that id), never the store. The visitor-facing path gets only a `PublicKnowledgeReader`, a type whose methods return `PublicEntry`, an allowlisted shape that cannot carry private data (not a filter flag on a general reader). Import-boundary tests cover `http/`, the public module and the visitor-facing module.

**First-run path (H2, H4, H5, H6).** The least a user provides is a receptionist name, a brand name and a one-line blurb; research notes a useful receptionist also wants offers and FAQs, and those arrive with the graph epic. Commands are run as `npm run cardea -- <command>`, a script over `node dist/cli.js`, because `npx cardea` resolution was not verified; F0 tests these exact commands from a clean clone with the network off. The release tarball carries `dist/`, `package.json`, the lockfile and the README; its quickstart is `npm ci --omit=dev` then `node dist/cli.js init`.

```
npm ci && npm run build
npm run cardea -- init                    # interactive; --yes --receptionist studio --brand "Example Studio" --blurb "Design consulting." for CI and Docker
npm run cardea -- init --example          # fake brand, example.com data, a profile only, fresh token, no public listener
npm run cardea -- doctor                  # checks, next-step list, non-zero exit on blocking failures
npm run cardea -- start                   # prints the URL and one line per receptionist (slug, mode, state)
npm run cardea -- receptionist add personal --brand "Example Personal" --blurb "Personal calendar."
npm run cardea -- receptionist list | remove <slug> | backup [<slug>]
npm run cardea -- token show | rotate
```

After `start`, the user sees the URL and their receptionist's name, mode and state; `receptionist list` shows the same without a token, and `token show` (explicit, confirmed) gives the token for the API; in Docker it is `docker compose exec cardea cardea token show`. On Node below 24.15, `npm ci` fails at once on `engine-strict` naming the required version, and the `bin` entry checks `process.versions.node` before importing `node:sqlite`, so `doctor` can still name the problem. FTS5 is a `doctor` warning here and a requirement from the graph epic. Later commands find the home through `CARDEA_HOME` or `--home`, default an XDG data directory (`/data` in the container); `init` prints the resolved path and the line to export.

`init` is idempotent. It sets `umask 077` at process start, creates directories 0700, generates a 256-bit CSPRNG operator token into `secrets.env`, and never prints it.

Secrets are never accepted as flags (shell history, `ps`): stdin, `--*-file`, `*_FILE` variables or environment only, with no echo.

`doctor` checks Node, FTS5, `foreign_keys`, the home writable and not inside this checkout (realpath) nor any git work tree (U7), database and secret file modes (`.db`, `-wal`, `-shm`), the port, each receptionist's migration level, orphans in both directions (registry row without directory, directory without row), and notes (not failures) "no LLM key: deterministic mode" and "no calendar: links only". A loose mode on a secret or database file is a blocking failure at `start` and in `doctor`, never only a warning.

**A running install.**

One service per home, enforced by a heartbeat row; a second `start` refuses. The service reads the registry per request, so `receptionist add` is live without a restart. `backup` uses `VACUUM INTO` and is safe while running; `remove` refuses while the service is running in 0.1.0. 
Removal order: mark `removing` in the registry, close the handle, delete the directory, delete the row, write `system_audit`; it needs the typed slug as confirmation and a containment check. It is not secure erase: `-wal` and `-shm` files, earlier backups, filesystem journals and logs may keep fragments. 
Backups exclude `secrets.env`, are written 0600, are refused inside the repo, and are documented as unencrypted and as containing personal data. One container per `/data` volume, never two on the same volume; NFS breaks SQLite locking; `init` and `backup` run as `compose run` or `exec` against that volume.

**Configuration and secrets.**

Environment variables are listed in `.env.example` without values. Receptionist YAML is validated by Zod `strict()`, and a missing required field fails startup naming it. The YAML seeds a receptionist once; the database is authoritative afterwards, so a reload cannot loosen policy. Config holds secret names, never values; the loader rejects a token-shaped value. A `Secret` wrapper redacts in `toString`, `toJSON` and `inspect`. 
Resolution is per receptionist first; only the LLM key may fall back to the install-wide file, and `doctor` prints each receptionist that uses it (U4). Calendar, sender, webhook and session secrets never fall back. 
Said plainly: 0600 files protect against other local users only, not against the same user, root, a stolen disk or a home-directory backup; environment variables show in `/proc` and `docker inspect`; nothing is encrypted at rest and no vault is claimed.

**Operator token.**

One token per install, spanning every receptionist by design, kept off any visitor-facing route. Constant-time compare; failed auth is logged without the token; `rotate` replaces it.

**Connectors and adapters.**

Superseded by D16 and D17; the design is in section 9.2 to 9.6. The foundation now delivers the adapter mechanism (capability registry, adapter descriptor, settings model, wizard framework), not only a secrets connector. Real in this epic: the `secrets` capability with the `secrets.local` adapter (environment and 0600 files, per receptionist, visible fallback for the LLM key only), `Secret`, `TemplateReply` (produced only by `renderTemplate(id, vars)` over a closed set) and the zero-tool LLM type (a type, no adapter: `completeStructured` accepts no tool definitions and no secret). Contracts for telephony, speech-to-text, text-to-speech, calendar and email land with the epic that implements their first adapter (section 9.5). Telemetry, notifications and approvals are not capabilities of this epic. A Pantheon seam is a documentation point, not code (P1, P2).

**Knowledge seam (V1, H8, P3).**

The seam is now the `memory` capability (D18, section 9.7). A `KnowledgeStore` of two methods (put, get by key), marked unstable until the graph epic, with an in-memory implementation (adapter `memory.builtin`) and a file-backed second adapter (`memory.file`); entries are `public` or `private`, default `private`. `PublicKnowledgeReader` returns an allowlisted projection with no edges from public to private nodes and no neighbour properties. FTS is a leak path (matching and snippets), so the graph epic needs a separate public index or a filter before matching, with a test. "Works" here means: default is private; the public projection of A never includes B or private entries; the type cannot return private data. A passing in-memory test entitles the graph epic to the pattern, not to any claim about FTS or recursive CTEs over SQLite.

**Listeners and trust boundary.**

One process, two listeners, each its own Fastify instance. The operator listener binds `CARDEA_HOST` (default `127.0.0.1`; the Dockerfile sets `0.0.0.0` and compose publishes only `127.0.0.1:8752`) and serves `/health` (fixed shape, version read from `package.json`), `GET /api/v1/status` and the operator API; all but `/health` need the bearer token. The public listener is off unless `CARDEA_PUBLIC_PORT` is set, has no shared decorators, connectors or store, cannot import them, and serves no routes. Startup refuses one port for both. Binding rule, an acceptance item now and routes later: a receptionist is derived server-side from the route plus a credential resolved through the registry, never from a body or client claim; webhook and session secrets are per receptionist, and a signature from A fails against B. Whether ids sit in paths or headers is B1.

**Logging and data hygiene.**

One `redact()` serves the logger, `last_error` and audit writes; Pino redacts authorization, `x-*-signature` and cookie; bodies are never logged. `audit_log` columns are fixed (actor, kind, from_state, to_state, rule_id, ref_id, ts) with opaque ids only; there is no `lane` column. The personal-data scan covers the whole tracked tree (`git ls-files`): emails outside `example.com`, `example.org` and `.test`, URL hosts outside an allowlist, `/home/`, `/Users/` and calendar-URL patterns, token prefixes. The `/pantheon/` and `/home/` host-path pattern is excused only for the paths in `scripts/scan-allow.txt` while the scrub is pending; D15 decided that `.pHive/` and the Pantheon notes in `CLAUDE.md` ship, so the scrub is a slice (F12) that empties the allowlist and turns the rule strict (section 9.1). It runs in `scripts/verify`, CI and pre-commit.

**Container, CI, release (D11).** Dockerfile in this repo: base pinned by digest, multi-stage, `npm ci --omit=dev --ignore-scripts` unless a dependency needs scripts, numeric non-root user, `/data` owned by it, `HEALTHCHECK`, no secrets in build args, `.dockerignore` for `.env*`, `.git`, `.pHive`, read-only root with tmpfs `/tmp`. 
`ci.yml` (it runs `scripts/verify`, so CI and the local gate are one list): one job named `ci`, on `pull_request` to `dev` and `main` plus `workflow_dispatch`, `permissions: contents: read` at workflow level, `persist-credentials: false`, every action pinned by full SHA with Dependabot for actions, never `pull_request_target`, no secrets in PR workflows; steps are `npm ci`, lint, typecheck, build, tests, the scan, a Docker build and `npm audit` (a gate with a documented exception path; the only step needing the network). 
The release gate is a tested script, `scripts/release-gate` (annotated tag, commit on `main`, merge commit of a merged PR, green `ci` check, tag equals `v` plus the `package.json` version, and a `-dev` version is never releasable), with a `npm pack` tarball allowlist check. `release.yml`, the workflow that calls the gate and `gh release create --generate-notes --verify-tag`, moves to the graph epic (D12; section 9.1): it cannot be proven without cutting a release, and this epic cuts none.
`scripts/verify` runs the same commands plus a fresh-clone smoke (`init --yes --example`, `doctor`, `start`, add a second receptionist, assert isolation) and is the gate of record; its output goes in every PR description (U6).

D11 without branch protection is an interim, and the document says so: the pre-push hook is bypassable and not installed on clones; a `guard.yml` on pushes to `dev` and `main` fails and opens an issue when a commit has no merged PR, so it detects and cannot block. Compensating controls are the release gate above, 2FA and no long-lived tokens. The operator accepted the interim as a risk until the repository is public (D14), so no date is set. 
Before the repository is ever public: scan all history (every branch and tag) for secrets and personal data, and fix author emails (noreply, `.mailmap`, or a fresh squashed history). LICENSE and SECURITY.md precede any visibility change.

**PR shape (U5).** Superseded: one PR per slice, each tested locally and in CI, not one epic PR (section 9.1 and the vertical plan). After the first code slice a PR proves Actions runs on this account; if it does not, work stops for the operator (A4).

**Vertical slices.** Superseded by `vertical-plan.md`, which cuts thirteen slices (F0 to F12) from `horizontal-plan.md`. Summary: F0 walking skeleton and CI; F1 process guards, docs and tree scan; F2 home, registry, receptionist store and `init`; F3 `start`, auth, listeners, `doctor`; F4 container; F5 capability registry and secrets capability; F6 settings model and built-in memory adapter; F7 second memory adapter and swap; F8 wizard framework; F9 more receptionists; F10 trust-boundary types; F11 release readiness without a release; F12 host-path scrub and handoff.

Requirements by slice are listed in the vertical plan; the PRD (S0) now carries R0.14 to R0.16 for the mechanism, settings and wizard.

**Definition of done.** Epic: every slice merged to `dev` by its own PR with CI green; `scripts/verify` green on `dev`; every R0 requirement has a passing BDD spec; the fresh-clone walkthrough passes; docs reconciled; the scrub done and the scan strict; the handoff document written. There is no `dev` to `main` PR, no tag and no GitHub release (D12). The full definition is in the vertical plan.

## 4. What Could Go Wrong

- **High: D11 is a convention, not a control.** A direct push to `dev` or `main` is possible; the guard detects after the fact. Decision A4.
- **Resolved: a release with no graph.** D12 means nothing is released until the graph epic is done. The risk that remains is a long-lived `dev` that nobody can pull as a release; the walkthrough and `scripts/verify` smoke cover it.
- **High: the repository is private.** A release or a clone cannot be pulled by anyone but the operator until it is public, and nothing here scans history. F7 carries the history gate; decision A5.
- **High: scope growth.** D16 and D17 added the adapter mechanism, settings and wizard to this epic. It is now thirteen slices. Each is a PR; slices F9 and F10 may merge into a neighbour if small.
- **Medium: first-run friction.** More than a name, a brand and a blurb defeats "easy". The fresh-clone smoke is the guard, timed by someone who did not write it.
- **Medium: `node:sqlite` still moves.** The adapter, `sqlite_version()` and CI on the image's Node contain it.
- **Medium: secrets on disk.** Plain 0600 files; a backup of the home copies them. Backup excludes `secrets.env`.
- **Medium: CI availability.** If Actions cannot run, the local `scripts/verify` stays the gate but the guard and CI cannot be shown to work; the epic stops after F0 (U6).
- **Medium: public docs expose the host.** `.pHive/` and `CLAUDE.md` ship (D15) and name this host and sibling private repos until slice F12 scrubs them; Hive keeps writing host paths into `.pHive/` during execution, so the scrub runs last and the strict scan then guards it.
- **Medium: the mechanism is built before three of its capabilities exist.** The contract map has placeholders for telephony, speech, calendar and email. Section 9.5 explains why this does not force rework and what would.
- **Low: unverified versions** of Biome and vitest; pin what `npm view` shows. **Low: personal data** in the repo; the scan and a value-free `.env.example`.

## 5. Dependencies and Constraints

External: Node 24, Fastify 5, zod, vitest, Biome, `tsc`, Docker; no network at test time except `npm audit`. Internal: the slice order and dependencies are in the vertical plan. S1 later needs this epic's receptionist model, secrets resolution and raw-body path (added then); S2 needs the listener decision and the graph's public projection. No tag exists and this epic cuts none (D12). Environment: agent scratch lives under `/pantheon/scratch/cardea/`; tests set `CARDEA_HOME` to a temp directory and never touch a real home. Concerns on every story: documentation, generic-core, receptionist scoping, easy-standalone-setup (C3), pr-and-release-process (C3). Trust-boundary and guest-leak-prevention attach to F4 to F6. For connectors with no caller here, "real and tested" is deferred to the epic of the first caller, and `standalone-and-pantheon-modes` applies from then. Pantheon work is separate and not tracked here.

## 6. Open Questions

Each has the team's recommendation first, then the alternative. A1 to A5 are closed: A1 by D12 (graph epic next, no release now), A2 and A3 by D13, A4 by D14, A5 by D15.

**A. Answered by the operator (D12 to D15); kept for the record. See section 9.**
- A1. Where the knowledge graph lands and what the first release is. Recommended: (B1) the foundation releases as 0.1.0 with no graph, and the graph epic is next as 0.2.0. A user pulls 0.1.0, creates receptionists, sees them listed with name, mode and state, and can back up and remove them; they do not see any knowledge, offers, FAQs, contacts or visitor chat. This follows D11 (every epic ends in a release). Alternative (B2): the foundation merges to `dev` as a milestone with no release, and the first release to `main` is cut after the graph epic, so the first thing anyone pulls down has a working graph. A user of `main` sees nothing until then; a user of `dev` sees what B1 shows. It needs D11 amended to allow a milestone without a release. Alternative (A): the graph inside this epic. A user sees a receptionist that knows its brand, offers and FAQs, with a contact import and a public projection; the epic roughly doubles in risk and takes the longest to ship.
- A2. Isolation: a file per receptionist plus a registry (recommended: structural, per-receptionist backup and deletion) or one database with composite keys and a scoped repository (one backup, discipline instead of structure).
- A3. Stack: confirm Node `>=24.15` with `node:sqlite`, Fastify 5, Zod, Biome, vitest, npm, a Dockerfile here and two listeners with the public one off (recommended), or change an item (better-sqlite3, `node:http`, ESLint plus Prettier).
- A4. D11 enforcement while branch protection is unavailable. Recommended: accept the interim controls (convention, pre-push hook, guard workflow, release gate, 2FA) as a recorded risk, with a date before the first release to `main` by which A4's alternatives are chosen. Alternatives: upgrade the GitHub plan (real protection, a cost); make the repository public after the history scan (free protection, and the repo is meant to be open source, but all history is exposed).
- A5. Whether `.pHive/` planning files and the Pantheon-specific instructions in `CLAUDE.md` ship in the public repository, and the licence. Recommended: neither ships (keep them on a private branch or remove them before going public; the scan allowlist is temporary), and MIT as assumed. Alternative: ship them and scrub host paths and sibling repo names. MIT also lets anyone host a competing service, which bears on the later wrapper product; that is a business decision.

**B. Decisions for later epics that this one surfaces**
- B1. How a public route names its receptionist and carries session ids against D5 and R2.1: paths (recommended) or a header or body. Decide against a standalone install's needs before S2 planning (P1).
- B2. Google Calendar watch needs a third public path (`POST /webhooks/v1/gcal`) against "only two paths cross the edge". Decide at S1 planning (P1).
- B3. Where self-hosting lands: a small epic after the graph and before S1 goes live (deploy guide, reverse proxy, TLS, backups).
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
  Tools: vitest (BDD names mirroring PRD R0.x), tsc --noEmit, Biome, npm audit, docker build, the personal-data scan, a first-run smoke script
  Platforms: Node 24.15+ on Linux (dev host and CI image); no browser or mobile
  Automated (adapter mechanism, settings and wizard tests are in section 9.9): health shape and version; migrations on empty and re-run no-op per receptionist, one failure not blocking others; sqlite_version and FTS5 doctor warning; two-receptionist isolation including after remove; slug attack inputs; wrong-file guard; import-boundary tests for http/, the public module, connectors/ and the visitor-facing module; PublicKnowledgeReader projection; 404 on the wrong listener and refusal of a shared port; binding rule (signature from A fails against B); bearer token, failed-auth logging, token rotate; init (scripted input, flags, example) and idempotence; doctor pass and failure cases including file modes and orphans; home inside the checkout or a git tree rejected; secret redaction grep test; audit rows for create, seed and remove; start with nothing configured and no network; the exact README commands on a clean clone with Node below 24.15 failing clearly; whole-tree scan; release gate checks on an rc tag
  Manual: a fresh clone followed from the README by a person who did not write it; first Docker run with compose
  Not verifying: any Pantheon service; real LLM, calendar or email providers; load; the public listener beyond "off, empty, 404"
```

Tests are written first for each acceptance criterion. Every PR passes `scripts/verify` locally before it opens, and the output is pasted in the description.

## 8. Scale Assessment

Large for one epic, and not a single-session piece of work: thirteen slices, the first code in the repository, plus the adapter mechanism, settings, wizard, CI, a release gate and an open-source gate. It is not multi-epic because the graph stays out (D12). It stays one epic with one PR per slice because the slices share one set of conventions and the cost of review is dominated by F2, F5 to F8. I recommend the H/V path (a structured outline, then vertical slices as above) rather than straight to stories, because the slice order, the isolation rules and the release gate need to be fixed before stories are written. 

SCOPE_CLASS: single-epic

## 9. Amendments after the gate (D12–D19)

This section records what the operator's gate answers (D12 to D15) and further direction (D16 to D19) change. D16 and D17 are the main change: the foundation now delivers the adapter mechanism, the settings model and the wizard framework. Nothing here brings telephony, voice, calendar or email implementation into the epic.

### 9.1 Gate answers D12 to D15

**D12, knowledge graph is its own epic and the first release follows it (A1).** The graph epic is planned and built next. This epic merges to `dev` as a milestone with no release.
- `package.json` carries `0.1.0-dev.0`. `GET /health` reports it. The graph epic bumps to `0.1.0` when it releases.
- No `dev` to `main` PR, no tag, no GitHub release in this epic. The "release" lines in the definition of done and the `v0.1.0-rc.1` dry run are gone (PRD R0.11, R0.12).
- Decision on the release workflow, as the operator asked: the gate logic and the package check can be proven without releasing, so they stay here as `scripts/release-gate` with temp-git-repo tests and an `npm pack` allowlist test, run by `scripts/verify` and CI. `release.yml` itself (the part that calls `gh release create`) cannot be proven without making a release, so it moves to the graph epic. That epic's first tag is the first real run of it; the gate it calls has already been tested here. A `-dev` version is never releasable (tested).

**D13, build choices confirmed (A2, A3).** No change to the stack or to the file-per-receptionist layout. Zod now also validates settings and adapter settings.

**D14, branch rule enforcement (A4).** Interim controls accepted as a risk until the repository is public: convention, a pre-push hook, `guard.yml`, the release gate. No date is set. Two consequences. First, the guard lands early (F1) so every later PR is under it. Second, "one PR for the whole epic" is dropped: each slice is a PR to `dev` (vertical plan, PR strategy). "Fully tested locally" is defined as `npm run verify` passing, with its output in the PR description.

**D15, MIT and what ships (A5).** MIT, `LICENSE` lands in F1. `.pHive/` and the Pantheon notes in `CLAUDE.md` ship in the public repository, so the temporary scan allowlist is replaced by a scrub: slice F12 rewrites host paths (`/pantheon/...`, `/home/...`) to placeholders and the scan becomes strict with an empty allowlist. Hive keeps writing into `.pHive/` while the epic runs, so the scrub is the last code-adjacent slice. The all-history scan stays a gate before the repository goes public; the script lands in F11, going public is not in this epic.

### 9.2 What D16 and D17 change

A person sets up a receptionist through a simple wizard and changes the choices later; every external capability sits behind a wrapper layer with interchangeable adapters. So the foundation delivers three things and proves them with real adapters of the two capabilities that need no outside service (secrets and memory):

1. **The adapter mechanism.** A closed list of capabilities, an adapter descriptor, a registry, a per-receptionist resolver, a conformance harness.
2. **The settings model.** What a receptionist records: type, capability level, response rules, and the adapter and settings it uses for each capability.
3. **The wizard framework.** One flow assembled from steps that adapters contribute, used by `init`, `receptionist add` and `settings wizard`.

This replaces the earlier rule "an interface lands in the epic of its first caller" for the mechanism. It keeps the rule for capability contracts (section 9.5).

### 9.3 The capability registry

Capabilities are a closed list in code, in one file (`src/capabilities/ids.ts`):

| Capability id | What it wraps | Scope | Adapters in this epic |
|---|---|---|---|
| `secrets` | where secret values come from | install-wide | `secrets.local` |
| `memory` | what a receptionist knows | per receptionist | `memory.builtin`, `memory.file` |
| `llm` | language model calls | per receptionist | none |
| `stt` | speech to text | per receptionist | none |
| `tts` | text to speech | per receptionist | none |
| `telephony` | phone numbers and call carriage | per receptionist | none |
| `calendar` | availability and booking | per receptionist | none |
| `email` | sending and reading mail | per receptionist | none |

`secrets` is install-wide because a receptionist's other adapters need it to resolve their own secrets, so it cannot depend on them. Its choice is stored once in the registry database. Every other capability is chosen per receptionist. `telephony` may split later into number provisioning and call carriage; adding an id to the closed list is a one-line change and the settings shape already allows a new slot to be `null`.

The registry is a pure function of the code: a static array of descriptors in `src/adapters/index.ts`. There is no dynamic loading of adapters from disk or the network in this epic: loading arbitrary code into a process that holds secrets is a trust decision for a later epic. Tests build a registry from an array, so a test-only adapter can be injected without touching the real list.

### 9.4 What an adapter declares

```ts
interface AdapterDescriptor<C extends CapabilityId> {
  id: `${C}.${string}`;              // e.g. "memory.file"; unique, stable, never renamed
  capability: C;
  title: string; summary: string;    // shown in the wizard and in `adapters list`
  firstParty: boolean;               // only first-party adapters may set needsStorage
  needsStorage?: boolean;            // gets a ReceptionistStorage grant; never the store or SystemStore
  settingsVersion: number;
  settingsSchema: ZodObject<...>;    // strict; every field has a default or is required
  migrateSettings?(from: number, raw: unknown): unknown;
  secrets: SecretSpec[];             // { name, purpose, required, fallbackToInstall? }
  features?: string[];               // optional abilities the adapter offers beyond the minimum contract
  wizardSteps: WizardStep[];         // data only (section 9.8)
  doctor(ctx: DoctorContext): Promise<DoctorFinding[]>;   // offline by default
  create(ref: ReceptionistRef, settings: Settings<C>): Promise<CapabilityContracts[C]>;
}
```

- **The factory takes a receptionist handle.** `ReceptionistRef` carries the receptionist's id, slug, display name, brand, a secret resolver scoped to that id and a private directory for the adapter's own files (`adapters/<adapter-id>/` under that receptionist's directory). It never carries the store. An adapter that sets `needsStorage` (first-party only, enforced when the registry is built) also gets a `ReceptionistStorage` that opens only that receptionist's file. The real built-in memory adapter in the graph epic will use it.
- **Secrets are declared, never stored in settings.** A `SecretSpec` names a logical secret, for example `memory.file.TOKEN`. The `secrets` adapter maps it to a storage key. `fallbackToInstall` is allowed only on the `llm` capability and every use is listed by `doctor` (U4 stays true).
- **`doctor` checks.** Each returns findings `{ level: ok | note | warn | fail, message, fix? }`. A check is offline unless `doctor --online` is given, has a five-second limit, and a thrown error becomes a `warn`. A failed required secret is `fail`; an optional one is `note`.
- **Failure shape.** `create` may reject; the resolver turns that into `unavailable` with a reason, never an exception to the caller, so a down adapter degrades to `HOLD_FOR_REVIEW` (R0.6).
- **No adapter without a wizard story.** The registry refuses to build if an adapter has settings or secrets but no wizard steps, or no `doctor`. This is how "easy setup is a requirement of every capability" (D16) is enforced.
- **Conformance.** Each capability with a contract has a test suite exported as `runConformance(descriptor)`. Every adapter of that capability must pass it, third-party ones too later. For memory it covers: default visibility is private; receptionist A never reads B; the public projection returns only `PublicEntry` values; a swap leaves the other adapter's data untouched.

The resolver, `getCapability(receptionistId, capability)`, reads the receptionist's settings, finds the descriptor, validates settings, calls `create`, and caches the instance with the settings revision. It re-checks the revision on each call (one-row read), so a CLI change is seen by a running service without a restart.

### 9.5 Which contracts are fixed now and which are left

`CapabilityContracts` is a TypeScript map from capability id to the interface a created instance implements. In this epic:

- **Fixed now:** `secrets` (resolve a logical name to a `Secret`, set, delete, list names), `memory` (`put`, `get`, `public(): PublicKnowledgeReader`, and `features`; the minimum, marked unstable until the graph epic, which adds methods under `features` such as `graph` or `search`), and `llm` (`completeStructured(schema, prompt)`, no tool definitions, no secrets in the call). The first two are proven by real adapters. The `llm` shape is fixed because the trust boundary requires it (a turn that reads untrusted text has no tools); a streaming or voice-turn method would be added next to it.
- **Left to the epic that implements the first adapter:** `telephony`, `stt`, `tts`, `calendar`, `email`. Their entries in the map are `unknown` placeholders. Guessing them now would be wrong: the voice pipeline's frame and latency needs (`docs/deep-dive/03`) and the calendar's watch, free-busy and booking semantics are only settled by building the first adapter.

Why that does not force rework. The registry, the settings model, the wizard and `doctor` never call a contract method. They use the capability id, the descriptor's schema, steps and checks, and the instance as an opaque value. Settings already have a slot for every capability, set to `null` now. So when an epic replaces `unknown` with an interface it adds one type, one conformance suite and its adapters; no settings migration, no wizard change, no registry change. What would force rework: a capability that needs a different lifecycle than create-once-per-receptionist (a long-lived inbound call session, say). That is why `create` returns a factory-owned instance and the resolver supports an optional `dispose()`; the telephony epic can add a session type without touching the mechanism.

### 9.6 The settings model

A receptionist's settings are one validated document, stored in a `settings` table in its own file (one row per top-level key, plus a `settings_revision` counter in `meta`). The database is authoritative; YAML only seeds it (C6).

```yaml
settings_version: 1
type: incoming-calls          # incoming-calls | full | internal-call-centre
level: basic                  # basic | responding   (D19)
response_rules:               # D19; minimal shape now, fields added by later epics
  may_respond: false
adapters:                     # one slot per capability except secrets
  memory:    { id: memory.builtin, settings: {} }
  llm:       null
  stt:       null
  tts:       null
  telephony: null
  calendar:  null
  email:     null
```

- **Level.** `basic`: take or join a call, find out what the caller needs, forward to the operator if it fits, otherwise book on the calendar. `responding`: may also answer from knowledge within `response_rules`. A level is a setting, so it can be raised later.
- **Type.** A preset that sets the default level and which capabilities the wizard asks about. `incoming-calls`: basic; telephony, stt, tts, llm, calendar, memory. `full`: responding; the same plus email. `internal-call-centre`: responding; the wizard asks for the memory adapter and does not default it, because this receptionist answers from account information in a different memory system. The three types are expressible and storable now. Nothing acts on them yet except the wizard's question list and `doctor`.
- **Requirements.** `requires(type)` is data. A required capability with no adapter in this version is a `doctor` note ("not available in this version"), not a failure. The first adapter of a capability turns that into a warning for receptionists whose type requires it. A capability with zero registered adapters can never block `start`.
- **Validation.** On every write: the adapter id must belong to that capability in the registry; the adapter's `settingsSchema` (strict) must accept the settings; response rules must parse. A receptionist whose stored settings name an adapter the running version does not know is `blocked` with a clear message and does not stop the others, the same isolation as a failed migration.
- **Audit.** Every change writes one `audit_log` row: kind `settings_changed`, `ref_id` the capability or key, `to_state` the adapter id or the new level. Values never go to the audit log.
- **Versions.** `settings_version` is migrated forward like the database; each adapter has its own `settingsVersion` and optional `migrateSettings`.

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

Switching an adapter does not move data: the old adapter's data stays where it is and switching back finds it; the command says so and needs `--yes`. Syncing or adapting between memory systems is a job for a later adapter, not the mechanism. Read-only API routes expose the same information to the operator (`GET /api/v1/adapters`, `GET /api/v1/receptionists/:slug/settings`); write routes wait for a UI.

### 9.7 What D18 and D19 change

**D18, memory built in and pluggable.** The `memory` capability is the knowledge seam. `memory.builtin` is the adapter that works with nothing installed; in this epic it is the in-memory seam implementation, and the graph epic replaces its body with the real graph while keeping the id, so no receptionist's settings change. `memory.file` is a second adapter (a JSON file in the adapter's own directory) that exists to prove swapping and to be the worked example in `docs/adapters.md`. Adapters for the operator's own memory system and others (Mnemosyne-style backends, the one GigRadar uses) come later through the same descriptor. Different receptionists can use different memory adapters; the F9 tests do exactly that. The trust rule is kept: the visitor-facing path receives only the `PublicKnowledgeReader` that `memory.public()` returns; the composition root hands it over, and the public module cannot import the registry, the resolver or the store.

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

- **Swap:** `memory.builtin` and `memory.file`, both passing the same conformance suite; a test and a CLI demo swap a receptionist from one to the other while the service runs, and a second receptionist keeps its own choice.
- **Secrets capability:** `secrets.local` real, with the scoped resolver and the visible LLM fallback rule tested against a test-only adapter declaring a secret.
- **Wizard:** a test-only adapter with a secret field and a conditional step proves step contribution, secret handling and rollback on failure, with scripted answers.
- **Boundaries:** import-boundary tests (`adapters/` cannot import `store/`, `settings/`, `http/` or each other; `public/` cannot import `capabilities/`, `adapters/` or `store/`); the registry refuses a non-first-party adapter that asks for storage.
- **Not proven, on purpose:** any adapter that talks to a network service. Those arrive with their capability.

### 9.10 Changes to the PRD and to open questions

PRD S0 gets R0.14 (adapter mechanism), R0.15 (settings model), R0.16 (wizard framework); R0.2, R0.3, R0.6, R0.8, R0.9, R0.11, R0.12 are adjusted; ids stay stable. New open points for the operator are in the vertical plan: whether `telephony` is one capability or two, whether `secrets` stays install-wide, and the PR-per-slice recommendation.

## Appendix: grill finding resolution map

The earlier record was superseded when the direction changed, so its ids are not mapped here.

| Id | Resolved in |
|---|---|
| V1 | Section 1 (plain statement); section 4; open question A1 |
| V2 | Section 0 Terms ("operator listener", "private", "library-level"); PRD R0.7, R0.8 |
| V3 | Section 3, receptionist model; C8 |
| H1 | Open question A1 (B1, B2, A) |
| H2 | Section 3, first-run path (what `start` shows, `token show`) |
| H3 | Section 4 (private repo); F7 history gate; open questions A4, A5 |
| H4 | Section 3, first-run path (`npm run cardea --`, tarball commands) |
| H5 | Section 3, first-run path (`engine-strict`, `bin` check, FTS5 as warning) |
| H6 | Section 3, running install and `CARDEA_HOME` or `--home` |
| H7 | Section 3, what connectors may see |
| H8 | Section 3, knowledge seam and `init --example` (profile only) |
| U1 | Section 1 (local half versus self-hosting); B3 |
| U2 | No `jobs` table or claimer (section 3, model) |
| U3 | `system_audit` in the registry; removal wording |
| U4 | Section 3, configuration and secrets (only the LLM key falls back) |
| U5 | Section 3, PR shape |
| U6 | Section 3, PR shape (draft PR after F0); C9; section 4 |
| U7 | Section 3, first-run path (blocking modes, home rule) |
| C1 | Section 3, hygiene (`scan-allow.txt`); open question A5 |
| C2 | Slice F0 lists every doc to reconcile |
| C3 | Section 5 (concerns applied) |
| P1 | Connectors cut; no `lane` column; B1 and B2 decided standalone-first |
| P2 | Section 3 (no wrapper-only choices kept; Promise store stated honestly) |
| P3 | Section 3, connectors and knowledge seam; F4 to F6 |
