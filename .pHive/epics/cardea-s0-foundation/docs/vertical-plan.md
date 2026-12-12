# Vertical Plan: cardea-s0-foundation

> **Amended by D44 (2026-12-12).** No GitHub Actions: no workflows, no CI checks and nothing that depends on Actions. Every statement below about a CI workflow, a workflow lint, the branch guard workflow, the dry-run release workflow, SHA-pinned actions, a green `ci` check or a squash merge by the operator is superseded. `scripts/verify` is run locally before the PR; the Pantheon gate re-runs it on merge and writes the gate summary into the PR body; the review closer merges with a merge commit; the operator never merges (D43, D44). See the structured outline.

> **Amended by the structured outline (2026-12-11, D24).** Phase F1 is split into F1a (personal-data scan, host-path scrub, licence, templates) and F1b (guard, hooks, docs reconciliation), and phase F3 into F3a (listeners, auth, doctor, token commands, start and status) and F3b (Dockerfile, container check, CI environment), so the epic has ten phases and ten PRs. The Dockerfile and a local container run are in this epic, phase F3b; only compose, the hosting guide and image publishing move to the next epic. Where this document and `structured-outline.md` differ, the outline wins. The text below is left as approved.

Input: `horizontal-plan.md` (layers L1 to L14), `design-discussion.md` revision 5 (section 9, including 9.11), PRD S0 (R0.1 to R0.17), decisions D8 to D23, the team review of the first plans. This is the single revision of the plan after the operator's newest direction (D20 to D23): the core purpose is a conversational screener on calls and in meetings, the conversation engine must be extractable, calendar is secondary, and only this foundation is planned in full. Slice ids F0 to F7 are this plan's; earlier F-numbers are superseded.

Conventions: `$H` means `CARDEA_HOME` set to a fresh directory made with `mktemp -d` under `TMPDIR`; `cardea` means `npm run cardea --`; `HDR` means `-H @"$H/auth.hdr"`, a header file written by `cardea token show --header-file "$H/auth.hdr"` (from F3) so the token never appears in a process listing. Commands are run from a clean clone after `npm ci && npm run build`.

## 1. Slicing Strategy

```
STRATEGY:
  Total horizontal items: about 95 across 14 layers, in 2 packages
  Planned slices: 8 (F0 to F7) plus one planning PR (P0). Previous revision: 13. Architect's cut: 9.
  First slice goal: two packages with an enforced import boundary, a built and tested service that
                    answers /health, and a CI run that proves Actions works on this account and
                    node:sqlite has FTS5 on the CI Node
  Final slice goal: a foundation that epic 2 builds on by adding adapters, plus a written handoff

  Slicing rationale:
    - The package boundary comes first (F0). Every later line of code lands on one side of it.
    - Riskiest assumptions first: Actions availability, node:sqlite and FTS5, workspaces (F0).
    - Safety rails next (F1): the scan, hooks, guard and licence before there is much to scan.
    - The store and registry seam comes before anything that needs a receptionist (F2).
    - The service, auth and listeners come before the adapter mechanism, so the mechanism is
      exercised through a running service (F3 before F4). The Dockerfile lands with the service
      it runs (F3).
    - The mechanism is cut in two: registry, scope, secrets (F4, security audit before merge),
      then settings, memory and the swap proof (F5). The wizard (F6) consumes descriptors and
      settings, so it comes after both.
    - Release readiness (F7) is a dry run only; the gate and the real release are epic 2's.
```

The first slice is thin and real: it is not setup only. It builds both packages, enforces the boundary, runs the service, answers `/health` with the real version, proves the SQLite adapter and the CI run. Slices F2 to F6 each leave something a person can run.

### What was cut or moved, and why

Every item was tested against two questions: does epic 2 (wizard binds a number, receptionist takes a call) need it to exist first, and does the safety of an install need it. Neither: cut or moved.

| Item (previous slice) | Verdict | Where it went |
|---|---|---|
| Container: Dockerfile, compose, image tests (F4) | Split by the operator at the slice-plan gate. The Dockerfile, `.dockerignore` and a local container run stay in the foundation (D13), now in F3. Compose, image publishing and the hosting guide move. | Dockerfile: F3. Compose file, hosting guide, image publishing: epic 2, the hosting slice before the first release (a real call needs a reachable instance) |
| `memory.file` and the shipped second memory adapter, CLI-visible swap (F7) | Cut. Swap is proven with a test-only adapter exported by the engine. | Epic 4 (memory), when a real second adapter is needed |
| `TemplateReply`, `renderTemplate`, four booking templates (F10) | Moved. No route renders them; the call screener's replies are designed in epic 2. | Epic 2 (screening); web-chat templates to the web chat epic |
| Zero-tool LLM type with `completeStructured` (F10) | Reduced to a no-tools marker plus a documented invariant. The contract needs streaming and latency budgets. | Epic 2 defines the `llm` contract |
| Visitor-facing module, its boundary test, receptionist-binding helper, `:slug` route test (F3, F10) | Moved. No route exists. | Epic 2, its first public route |
| `scripts/release-gate`, release tests, history scan, SECURITY.md, `docs/releasing.md`, fresh-history decision (F11) | Moved. Needed at the first release, not before. | Epic 2, the first-release slice |
| Host-path scrub as a last slice with an allowlist and a ratchet (F12) | Merged into F1. Scrub once, strict scan from the start, pre-commit check for new `.pHive/` files. No allowlist to maintain. | F1 |
| Receptionist YAML seed, `--example`, default policy row (`shadow`, `HOLD_FOR_REVIEW`) (F2) | Cut. The wizard and the answers file are the one scripted path. Policy belongs with screening rules. | Policy: epic 2 (screening rules) |
| `receptionist backup`, `remove`, `removing` state, removal audit (F9) | Moved. Neither test. | Epic 4 (receptionist lifecycle with export and deletion by person, B6) |
| Heartbeat row and single-service refusal (F3) | Cut. A second `start` on one port fails on the bind. | Not needed |
| `install_settings` and the stored secrets adapter choice (F5) | Cut. One secrets adapter exists. | With the second secrets adapter (Pantheon mode, D9) |
| Read-only routes `adapters` and `settings`, `docs/first-run.md` (F5, F6, F8) | Cut. No UI caller; the README carries first run. | UI epic |
| `features` list, `migrateSettings`, doctor timeouts and `--online`, a secrets conformance suite, `requires(type)` doctor note (F5) | Cut by the architect's review. | Added when a caller exists |
| Old F1 to F12 as thirteen PRs | Eight PRs. | This plan |

What was added, because epic 2 or safety needs it: the package boundary and its test (D22); the engine owning the adapter mechanism; the key format and secret scoping; the guarded public reader; the settings rules from the security review; the extension test for `numbers`; the dry-run release job; the guard hardening; the Dockerfile with a local container check (F3, the operator's one change at the slice-plan gate).

### How work reaches `dev` (D11, D14)

One pull request per slice, to `dev`, merged in order. Not one epic PR: one PR for first code would be unreviewable and one CI failure would hide which slice caused it. Without branch protection (D14), small PRs also make a direct push to `dev` easy to see.

- **P0** (planning PR) uses the existing branch `feat/cardea-s0-foundation`: `.pHive/` planning files, PRD, decisions D8 to D23, the CLAUDE.md and KICKOFF.md changes in the working tree. Docs only; CI does not exist yet, so the PR description says so.
- Each slice branches from `dev` after the previous slice merged: `feat/cardea-s0-f<nn>-<name>`. Squash merge, one commit on `dev` per slice, the commit message is the slice's COMMIT REPRESENTS line. Merged by the operator after CI is green. The squash author email must be the noreply address (checked in F1).
- Slices are sequential. If a slice is waiting for review, the next branch may start from it and is rebased after the merge with `git rebase --onto dev <old-base> <branch>`, because a squash merge leaves different commits.
- F7 may fold into the F6 PR if it is under about 300 changed lines. No other merging.
- No `dev` to `main` PR, no tag, no release in this epic (D12, D23). The future `dev` to `main` PR uses a merge commit, not a squash.

"Fully tested locally" means exactly this, run on the slice branch before the PR opens, with the tail of the output pasted in the PR description:

```
npm run verify
```

`scripts/verify` runs, in order, stopping at the first failure: `npm ci`; `npm run lint` (Biome); `npm run typecheck` (`tsc -b`); `npm run build`; `npm test` (vitest over all workspaces, no network, temp-directory SQLite); `npm run scan` (personal-data scan over `git ls-files`); the docs-check grep; `npm audit --omit=dev`; from F2 `scripts/smoke` (a fresh clone of `HEAD` running the README commands), and from F3 `scripts/container-check` (runs when a container engine is present; CI sets `CARDEA_REQUIRE_CONTAINER=1`, so a missing engine fails there). It ends with `VERIFY OK <commit> <date>`. The PR description also carries the slice's demo commands and their output. **CI is the gate of record**: `ci.yml` runs the same script on the PR and on every push to `dev` and `main`; a check added to one is added to both (concern `pr-and-release-process`). The merge guard also requires a green `ci` on the PR head SHA. Pasted local output is a convenience and proof of the local half of D11. Before F0 exists, P0 is checked by `git diff --check` and a manual read.

### Release position (D12, D23)

- No release from this epic. `package.json` files carry `0.1.0-dev.0`; `GET /health` reports it; nothing in this epic changes it.
- A dry-run release job lands in F7 (`release-dry-run.yml`, `workflow_dispatch`, `contents: read` only): it runs `verify`, packs both packages, checks the tarball contents and uploads them as a workflow artifact. It cannot create a release because it has no write permission. The first real tag is therefore not the first run of that YAML.
- Not in this epic: `release.yml`, `scripts/release-gate`, SECURITY.md, the history scan and the decision on fresh history for going public, the compose file and hosting guide (the Dockerfile itself is in F3), `0.1.0`, the tag, the `dev` to `main` PR. They belong to epic 2's last slices (D23: the first release is cut when a receptionist set up through the wizard can take a real phone call).

### Repository layout and who owns the adapter mechanism

```
packages/conversation/   @cardea/conversation: engine package. Holds in this epic: the adapter
                         mechanism, the memory interface, memory.builtin, Secret, the no-tools
                         marker, the guarded public reader, the conformance harness and test
                         adapters (./testing). Epic 2 adds the turn loop and model contracts.
apps/receptionist/       @cardea/receptionist: the application. CLI, wizard, settings, home,
                         store, secrets.local, HTTP, composition root.
```

The engine package owns the adapter mechanism. Reasons: the engine itself consumes adapters (memory now; `llm`, `stt`, `tts` in epic 2), so it cannot depend on the application for what it runs on; a product that reuses the engine has no receptionist and no Cardea home, and must be able to register its own adapters against the same descriptor, registry and resolver with its own scope; and the mechanism is written against a generic `Scope`, so no receptionist concept leaks into the engine. The application owns what depends on its own world: the settings model, the wizard plan builder and runner, the store, `secrets.local`, the CLI, HTTP, and the list of adapters it registers. The reserved capability ids are split by the same rule: the engine declares `secrets`, `memory`, `llm`, `stt`, `tts` (what its loop consumes); the application reserves `numbers`, `calls`, `meetings`, `calendar`, `email` and passes all ten to the registry. Only `secrets` and `memory` have contracts and adapters in this epic. Epic 2 may move the `calls` and `meetings` contracts into the engine if its turn loop needs a channel contract.

## 2. Vertical Slice Plan

Notation: CLOSES lists PRD requirements (or the specific bullets) the slice completes; CONCERNS are the ids from `.pHive/cross-cutting-concerns.yaml` that bite. Every slice also carries `documentation`, `generic-core` and `pr-and-release-process`; only the ones that add something are listed. DEFERRED names what the slice leaves out and where it goes.

---

## Step P0: Planning PR

WHAT WORKS AFTER THIS STEP:
  `dev` holds the decisions D8 to D23, the PRD, the design discussion, the plans and the project config. Nothing runs yet.

LAYERS TOUCHED: L14 only (docs and `.pHive/`).

COMMANDS: `git diff --check`; read the diff.

NOT YET: any code, CI, scan.

VERIFIED BY: manual read; markdown renders; no secret or personal address in the diff (by hand until F1).

COMMIT REPRESENTS: Plan the standalone foundation: decisions D8 to D23, PRD S0, design discussion, horizontal and vertical plans.

---

## Step F0: Workspaces, package boundary, walking skeleton and CI proof

BUILDS ON: P0

WHAT WORKS AFTER THIS STEP:
  A person builds the repository, starts the service and gets `/health` with the real version. Two packages exist, the engine has an import-boundary test that proves it imports nothing from the application, HTTP or the CLI, and the same checks run in Actions on a draft PR. This proves the toolchain, workspaces, `node:sqlite` with FTS5 on the CI Node, and that Actions runs on this account.

COMMANDS:
```
npm ci && npm run build
cardea version                                   # 0.1.0-dev.0
cardea start &                                   # binds 127.0.0.1:8752; no home needed in this slice
curl -s http://127.0.0.1:8752/health             # {"status":"ok","service":"cardea","version":"0.1.0-dev.0"}
npm test -w @cardea/conversation -- boundary     # the engine imports nothing it must not
npm run verify                                   # VERIFY OK <commit> <date>
```
On Node below 24.15: `npm ci` fails at once naming the required version.

LAYERS TOUCHED:
  Boundary (L1): root `package.json` with workspaces, `tsconfig.base.json`, both package manifests, project references, the engine boundary test, the application's engine-entry test
  Engine (L3): `packages/conversation/src/secret.ts` (`Secret`), `src/index.ts`
  Tooling (L12): `.npmrc`, `biome.json`, `vitest.workspace.ts`, `scripts/verify`, `.gitignore`
  CLI (L4): `apps/receptionist/src/cli/main.ts` with the Node check, `version` and a bare `start`
  HTTP (L10): `src/http/operator.ts` with `/health`, `src/core/main.ts`
  Store (L8): `src/store/sqlite.ts`, the only `node:sqlite` import; reports `sqlite_version()` and FTS5
  Logging (L11): `redact()` and the Pino logger
  CI (L13): `.github/workflows/ci.yml` (PR to `dev` and `main`, push to `dev` and `main`, `workflow_dispatch`) running `scripts/verify`
  Docs (L14): README quickstart for exactly these commands

NOT YET: any home, receptionist or token; `doctor`; auth; the public listener; guard; scan; any adapter. `start` ignores the home (F3 changes that and says so in the README). DEFERRED: all of it to F1 to F7.

VERIFIED BY:
  - vitest, engine boundary test: every import specifier in `packages/conversation/src` is relative, `zod` or an allowlisted Node built-in; the engine's dependency list is exactly `["zod"]`; a planted import of `fastify`, `node:sqlite`, `apps/` or `node:readline` in a temp copy fails the test
  - vitest, application: imports the engine only through its package entries; health shape and version equals `package.json`; default bind is `127.0.0.1`; the Node-version check function; `sqlite_version()` and FTS5 present; `Secret` reads `[redacted]` in `toString`, `JSON.stringify` and `util.inspect`; `redact()` removes a fake secret and body from a log line
  - `npm run verify` locally
  - A draft PR shows `ci` green. If Actions cannot run, work stops and the operator decides (assumption C9).

CLOSES: R0.1 (all three bullets); R0.17 bullets 1 and 2 (layout, engine imports nothing from the application, HTTP or CLI); R0.9 first bullet; R0.11 first bullet (CI on PRs and pushes) and the Actions proof.
CONCERNS: easy-standalone-setup (Node check names the version), generic-core, pr-and-release-process (verify and CI are one script).

COMMIT REPRESENTS: Walking skeleton: workspaces with an enforced engine boundary, TypeScript service with /health, SQLite adapter proof, redaction, verify script and CI.

---

## Step F1: Process guards, scan, scrub, licence and docs reconciliation

BUILDS ON: F0

WHAT WORKS AFTER THIS STEP:
  What a newcomer reads matches the product (standalone, receptionists, no Pantheon-first text, the D20 to D23 order). A pre-push hook and a guard workflow protect `dev` and `main` as far as D14 allows. The personal-data scan runs on every tracked file with no allowlist, because the host paths in `.pHive/` and `CLAUDE.md` are scrubbed in this slice (D15) and a pre-commit check stops new ones.

COMMANDS:
```
npm run scrub:host-paths -- --check              # exits 0 after the scrub; lists files before
npm run scan                                     # strict; exits 0
npm run hooks:install
git push origin HEAD:dev                         # the hook refuses
npm test -- workflows guard                      # workflow lint and the guard script with a stubbed gh
```
Read `README.md`, `KICKOFF.md`, `CLAUDE.md`.

LAYERS TOUCHED:
  Docs (L14): README, KICKOFF.md (order per D20 to D23, tack-on checklist marked deferred), CLAUDE.md Pantheon wording, `docs/deep-dive/01` (`brand_id`, Postgres-ready, shared domain reputation, adapter section), `docs/deep-dive/03` (hosted multi-tenant as the wrapper product), `.pHive/CONTEXT.md`, project profile, team config (build, lint, test commands), `LICENSE` (MIT), `.env.example`
  Scan and scrub (L14): `scripts/scan` and its rules (emails, URL hosts, calendar URLs, token prefixes, host paths, a generic absolute-path rule, `CARDEA_SCAN_DENYLIST` outside the repo), `scripts/scrub-host-paths`, the scrub applied to `.pHive/`, `CLAUDE.md` and docs, tests with fixtures that must pass and must fail
  Tooling (L12): `scripts/hooks/pre-push`, `scripts/hooks/pre-commit` (scan and host-path check on staged files), `npm run hooks:install`; `scan` and the docs-check grep added to `verify`
  CI and guard (L13): `guard.yml`, `scripts/guard`, workflow-lint test, `.github/pull_request_template.md`, Dependabot for actions; the squash author-email check; contributor notes (merge commit for `dev` to `main`, `git rebase --onto`)

NOT YET: `docs/adapters.md` (F4, F5), the history scan, SECURITY.md and the fresh-history decision (epic 2's release slice). History on `dev` keeps host paths until then; this is recorded. DEFERRED: history scan, SECURITY.md, going public to epic 2's first-release slice.

VERIFIED BY:
  - vitest on the scan: a planted address, a calendar URL, a token prefix, a `/home/` path, a `/mnt/` path and a denylist entry each fail; `example.com`, `example.org` and `.test` pass; the scan passes on the repository with an empty allowlist
  - Scrub tests on fixtures: each known host prefix maps to a placeholder; nothing else changes; running twice changes nothing; `--check` fails on a planted path
  - Workflow-lint test over every workflow: SHA-pinned actions, `permissions` present, no `pull_request_target`, `persist-credentials: false`, no secrets
  - Guard tests with a stubbed `gh`: a commit with no merged PR fails and opens an issue; a merged squash commit passes; a PR head SHA without a green `ci` fails; commit message and author name are read from `env`, never interpolated
  - A throwaway push to `dev` from a test branch makes `guard.yml` fail and open an issue (checked once by hand, then the issue is closed)
  - Docs-check grep in `verify`: the stale strings ("Postgres-ready", "queued to tack into") are gone
  - Manual: the diff of `.pHive/` read by a person, as a checklist item

CLOSES: R0.9 second bullet; R0.11 guard, workflow and PR-description bullets; R0.12 LICENSE part and the shipping-decision bullet; R0.13 docs bullet.
CONCERNS: documentation, generic-core, pr-and-release-process.

COMMIT REPRESENTS: Align the docs with the standalone product, add the personal-data scan with host-path scrub, MIT licence, hooks and branch guard.

---

## Step F2: Instance home, registry, receptionist store, `init` and `receptionist add|list`

BUILDS ON: F1

WHAT WORKS AFTER THIS STEP:
  A person runs one command and gets an instance home with a registry, a first receptionist in its own SQLite file and an operator token; adds a second; lists both. Running `init` again changes nothing. Nothing is started yet. `init` here is flag-driven (the wizard in F6 wraps the same function; flags become answers).

COMMANDS:
```
export CARDEA_HOME="$(mktemp -d)"
cardea init --yes --receptionist studio --brand "Example Studio" --blurb "Design consulting."
cardea init --yes --receptionist studio --brand "Example Studio" --blurb "Design consulting."   # says it exists, changes nothing
cardea receptionist add personal --yes --brand "Example Studio" --blurb "Personal calendar."    # same brand, separate receptionist
cardea receptionist list                         # slug, brand, state
ls -l "$CARDEA_HOME" "$CARDEA_HOME/receptionists/studio"      # 0700 directories, 0600 files
CARDEA_HOME=./inside-checkout cardea init --yes ...           # refused: home inside a git work tree
```

LAYERS TOUCHED:
  Home (L7): `src/home/*`: resolution, realpath guards, modes, `umask 077`
  Store (L8): `instance.db` (`receptionists`, `system_audit`, `schema_migrations`); per-receptionist file with slug rules, `application_id` and `meta` guard, migration runner with per-receptionist failure isolation, `profile`, `audit_log`, `schema_migrations`, `meta`
  Secrets (L9): operator token generated (256-bit) into the install `secrets.env`, 0600, not printed
  Logging (L11): audit writer; `receptionist_created` in both audits
  CLI (L4): `init` (flag-driven, `--yes`), `receptionist add|list`

NOT YET: `start` loading receptionists, `doctor`, `token show|rotate`, settings, adapters, the interactive wizard, `remove`, `backup`. DEFERRED: wizard to F6; `remove` and `backup` to epic 4.

VERIFIED BY:
  - vitest, BDD names mirroring R0.2: migrations on an empty home and a re-run no-op; two receptionists cannot read each other, including by id; two receptionists with one brand name each see only their own; slug attack inputs (`../x`, `a/b`, `..`, uppercase, unicode, NUL, symlink) rejected and no path built; wrong-file guard; one failed migration blocks only that receptionist; audit rows typed only, no secret or body
  - A test that no CLI flag accepts a secret
  - `scripts/smoke` added to `verify`: fresh clone, build, `init --yes`, `receptionist add`, `receptionist list`
  - Tests set `CARDEA_HOME` to a temp directory and clean it up

CLOSES: R0.2 (all bullets except default policy, moved to epic 2, and removal, moved to epic 4); R0.3 bullets on `init` creation, idempotence and secrets-not-flags; R0.4 bullets on `add` and a shared brand; R0.5 bullet on a home inside a git tree.
CONCERNS: receptionist-scoping, easy-standalone-setup, generic-core, standalone-and-pantheon-modes (nothing Pantheon).

COMMIT REPRESENTS: Add the instance home, registry and per-receptionist SQLite store with migrations, init and receptionist add and list.

---

## Step F3: Start, status, auth, listeners, `doctor`, token and the Dockerfile

BUILDS ON: F2

WHAT WORKS AFTER THIS STEP:
  `start` loads every healthy receptionist, `/api/v1/status` lists them behind the operator token, the public listener exists but is off and empty, `doctor` names every blocking problem, and the token can be shown and rotated. The same service runs from a container built by the repository's Dockerfile on a local machine: `init` runs against a named volume, `start` runs against the same volume with a read-only root and no published port, and the container's own healthcheck reports healthy. This is a local container run, not a deployment.

COMMANDS:
```
cardea doctor                                    # ok; notes "no LLM key", "no calendar"; non-zero on a bad mode
cardea token show --header-file "$CARDEA_HOME/auth.hdr"
cardea start &                                   # prints the URL and one line per receptionist
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8752/api/v1/status          # 401
curl -s -H @"$CARDEA_HOME/auth.hdr" http://127.0.0.1:8752/api/v1/status               # lists studio, personal, state ready
cardea start                                     # second start: refuses, port in use
CARDEA_PUBLIC_PORT=8752 cardea start             # refuses: one port for both listeners
CARDEA_PUBLIC_PORT=8753 cardea start &; curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8753/health   # 404; startup log line and system audit row
cardea token rotate                              # the old token stops working
chmod 644 "$CARDEA_HOME/secrets.env"; cardea doctor    # fails with the fix
docker build -t cardea:dev .                     # multi-stage, base pinned by digest
docker volume create cardea-data
docker run --rm -v cardea-data:/data cardea:dev init --yes --receptionist studio --brand "Example Studio" --blurb "Design consulting."
docker run -d --name cardea --read-only --tmpfs /tmp -v cardea-data:/data cardea:dev     # no -p: nothing is published
npm run container:check                          # does all of the above, checks health and status from inside, tears down
```

LAYERS TOUCHED:
  Container (L12, L13): `Dockerfile` (digest-pinned base, multi-stage, `npm ci --omit=dev` in the runtime stage, numeric non-root user, read-only root with tmpfs `/tmp`, `/data` volume as the instance home, `HEALTHCHECK` through the container's own node fetch, `0.0.0.0` bind set only in the image environment), `.dockerignore` (`.env*`, `.git`, `.pHive`), `scripts/container-check`, the Dockerfile lint test, Dependabot for the Docker base image; one container per volume, documented in the README
  HTTP (L10): operator listener auth, `/api/v1/status`, public listener off and empty, port refusal, 404 rules, the composition root; `CARDEA_HOST=0.0.0.0` accepted, `doctor` notes any non-loopback bind
  CLI (L4): `start`, `doctor`, `token show|rotate`; `start` now requires an initialized home
  Home and secrets (L7, L9): mode checks, orphan checks, token rotate, `--header-file`
  Store (L8): the boundary test that `http/` and `adapters/` cannot import `SystemStore`
  Logging (L11): failed-auth logging without the token; `token_rotated` audit kind; public-listener system audit

NOT YET: adapters or settings in `doctor` or status; any public route; any route that renders a template; a compose file, a hosting guide, image publishing, a published port. DEFERRED: public routes, receptionist-binding helper and the visitor-facing module to epic 2's first public route; compose, hosting guide and image publishing to epic 2's hosting slice; read-only adapters and settings routes to the UI epic.

VERIFIED BY:
  - Dockerfile lint test (no container engine needed): base image carries a `@sha256:` digest; more than one `FROM`; the runtime stage runs `npm ci --omit=dev`; `USER` is numeric and not 0; a `HEALTHCHECK` using `node` and `fetch`; no `EXPOSE`-based publishing in any documented command; `.dockerignore` lists `.env*`, `.git` and `.pHive`
  - `scripts/container-check` (needs a container engine and network for the base image): builds the image, runs `init` and `start` on one named volume with `--read-only --tmpfs /tmp` and no `-p`, runs the healthcheck command inside the container, calls `/api/v1/status` from inside with and without the token (200, 401), checks that the files in `/data` belong to the numeric user and the modes hold, that `.env*`, `.git` and `.pHive` are absent from the image, then removes the container and volume. `verify` runs it when a container engine is present and CI requires it
  - vitest with Fastify `inject`: 401 without token; constant-time compare helper; failed auth log contains no token; 404 on the wrong listener; one-port refusal; bearer token not accepted on a public route; the public listener file imports no store, registry or adapter module; enabling it writes a system audit row and a log line
  - `doctor` cases: Node version, FTS5 warning, `foreign_keys`, home in the checkout, loose modes on `.db`, `-wal`, `-shm`, `secrets.env`, port in use, orphan row and orphan directory; absent optional items are notes
  - Start with nothing configured and the network off
  - `scripts/smoke` now also starts the service and curls `/health` and `/api/v1/status`

CLOSES: R0.3 (doctor, start, Node check, token, port-in-use bullets); R0.5 (no receptionists healthy; loose-mode blocking); R0.7 (all bullets); R0.6 first bullet (starts healthy with nothing configured); R0.10 reduced to the Dockerfile, `.dockerignore` and the local container run (compose and the hosting guide stay with epic 2).
CONCERNS: trust-boundary and guest-leak-prevention (listener separation), receptionist-scoping (the service resolves one receptionist at a time), conservative-automation (a blocked receptionist degrades alone), easy-standalone-setup.

COMMIT REPRESENTS: Run the service: start and status behind a bearer token, an empty public listener that is off, doctor and token commands, and a hardened Dockerfile with a local container check.

---

## Step F4: The adapter mechanism and the secrets capability

BUILDS ON: F3. **Gate: `security:plan-audit` is complete before this slice merges** (widened to adapter secret scoping, reader wrapping and adapter-contributed routes).

WHAT WORKS AFTER THIS STEP:
  The adapter mechanism exists in the engine and is visible in the application. The capabilities are listed, the secrets capability has its first real adapter (`secrets.local`), adapters get a scoped handle and never the store, and `doctor` runs adapter checks. Another product can build its own registry on the engine, shown by a test that imports nothing from `apps/`.

COMMANDS:
```
cardea adapters list                             # ten capabilities; secrets.local; the rest "not available in this version"
cardea adapters show secrets.local               # settings schema, secrets declared, wizard steps, doctor
cardea adapters check studio secrets             # doctor findings plus a self-test resolve/set/delete of a probe name
cardea doctor                                    # now includes adapter findings and install-default secret use
npm test -w @cardea/conversation                 # mechanism, key format, scope isolation, reuse proof
```

LAYERS TOUCHED:
  Engine mechanism (L2): `ids.ts`, `descriptor.ts` (including the reserved `lifecycle` and `routes` types and the wizard step and field types), `scope.ts` (`Scope`, `ScopeStorage` port), `secret-keys.ts`, `registry.ts`, `resolver.ts`, conformance harness skeleton, test-only adapters (secret-bearing, failing), the reuse proof
  Application (L9): `src/capabilities.ts` (the ten ids and their owners), `adapters/secrets-local.ts`, `adapters/index.ts`; the application builds the registry and the scope for each receptionist
  CLI (L4): `adapters list|show|check`
  Docs (L14): first part of `docs/adapters.md` (capabilities, descriptor, scope, key format, trusted in-process code, no dynamic loading, import tests are lint not a sandbox)

NOT YET: receptionist settings, wizard steps in use, the memory capability, any adapter other than `secrets.local` (test-only adapters aside). DEFERRED: contracts and adapters for `numbers`, `calls`, `meetings`, `stt`, `tts`, `llm`, `calendar`, `email` to epic 2 (phone path) and epic 3 (meetings).

VERIFIED BY:
  - Registry build tests (R0.14 first bullet): wrong id prefix, duplicate id, settings without wizard steps, missing `doctor`, `needsStorage` on a non-first-party adapter, a spec using the reserved token name are each rejected with the adapter named
  - Secret scoping (security review): keys are `<scope>/<adapter-id>/<NAME>`; `resolve` rejects any name not in the adapter's own specs; two test adapters cannot read each other's secret; a spec asking for the operator token name is refused; install default read only when the spec allows it, and `receptionistOnly` is honoured; `doctor` lists every install-default use
  - Handle exposure: the scope and the `doctor` context expose no registry, resolver, other capability or other scope (type test and a runtime key check); a hostile test adapter that tries to reach them fails
  - Resolver: create once and reuse; revision change rebuilds and disposes the old instance; creation failure returns `unavailable`; two scopes get separate instances
  - Reuse proof: a test inside the engine package builds a registry and resolver for a toy capability with a non-receptionist scope and imports nothing from `apps/`
  - `doctor` aggregation: a check that throws becomes a warning and the run completes
  - A secret never appears in a log, an audit row or the `adapters show` output

CLOSES: R0.14 bullets for registry rules, descriptor, `adapters list`, resolver, per-receptionist isolation, import graph and doctor; R0.6 bullets 2 and 3 (scope handle, redaction); R0.17 bullet 3 (the engine's mechanism usable by another consumer).
CONCERNS: standalone-and-pantheon-modes (the standalone adapter is real and tested; no Pantheon import), trust-boundary (secrets never in LLM context), conservative-automation (unavailable degrades, never throws), easy-standalone-setup.

COMMIT REPRESENTS: Add the adapter mechanism to the conversation engine package and the secrets.local adapter in the application.

---

## Step F5: Settings model, memory interface, built-in adapter and the swap proof

BUILDS ON: F4

WHAT WORKS AFTER THIS STEP:
  Each receptionist records a type, a capability level, response rules and an adapter per capability, and a person can show and change them. Memory is served by `memory.builtin`, persisted in the receptionist's own file. A swap between two memory adapters on a running service is proven by test with the engine's test-only adapter. A home created in F2 is upgraded by the new migration on start.

COMMANDS:
```
cardea settings show studio                      # type, level, response rules, adapter per capability (memory.builtin; others none)
cardea settings set studio level responding      # asks for confirmation; --yes to skip
cardea settings set studio response_rules.may_respond true --yes
cardea settings set studio level nonsense        # fails, names the allowed values, nothing changes
cardea adapters list --capability memory         # memory.builtin
cardea adapters check studio memory              # memory.builtin: doctor ok, self-test put/get/public
npm test -- swap                                 # swap on a running service, in-flight reader call, hostile adapter, tampered visibility
```

LAYERS TOUCHED:
  Engine memory (L3): `MemoryCapability`, visibility, `PublicEntry`, `guardedPublicReader`, `memory.builtin` over `ScopeStorage`, the in-memory `ScopeStorage`, the memory conformance suite, the test-only second memory adapter, the no-tools marker
  Settings (L6): `schema.ts`, `presets.ts` (type preset table with the three types), `service.ts` (`get`, `set`, `setAdapter`, validation, confirmation rules, audit with from and to values and actor, revision bump)
  Store (L8): migration 0002 adds `settings`, `adapter_kv` and `meta.settings_revision`; the SQLite `ScopeStorage`; seeds settings for a new receptionist
  Resolver wiring (L2, L10): the composition root passes `choose` from settings and wraps the public reader with `guardedPublicReader`
  CLI (L4): `settings show|set|adapter`
  Logging (L11): `settings_changed` and `adapter_changed` audit kinds
  Docs (L14): `docs/adapters.md` completed, with the engine's test adapter as the worked example and the swap caveats (old data stays at rest unencrypted and resurfaces on switching back; `memory.builtin` data is in the receptionist's file; data an adapter keeps outside its directory is outside any later removal)

NOT YET: the wizard; `settings wizard`; a second shipped memory adapter; any external memory adapter; sync between memory systems; the knowledge graph. DEFERRED: `memory.file` and other adapters to epic 4; the conversation engine's memory needs to epic 2; the graph to epic 4.

VERIFIED BY:
  - Settings tests (R0.15): defaults for a new receptionist (`may_respond` false whatever the type); invalid key, adapter or settings rejected with nothing changed; one audit row per change with from and to values for level, `may_respond`, type and adapter and the actor, and no setting value; raising `level` or `may_respond` without confirmation is refused; a CLI change is seen by a running service on its next request; `internal-call-centre` has no default memory; an unknown stored adapter makes only that receptionist blocked; `response_rules` keeps unknown keys and carries its own version; `settings show` prints no secret
  - Migration test: a home created with the F2 build upgrades in place and a re-run changes nothing
  - Memory conformance on `memory.builtin` and on the test-only second adapter: default private; A never reads B; the public reader returns only `PublicEntry` values; an injection-string value changes no output field; tampered or missing visibility resolves to private
  - Swap tests: put under builtin, swap to the test adapter, put, swap back, each side's data untouched; a swap during an in-flight reader call does not serve from the disposed adapter; a failed or unavailable adapter yields an empty public reader and never the old adapter; a hostile adapter returning an extra field is stripped by the guarded reader; the visitor path fetches the reader per request, never holds one from startup; receptionist B unchanged when A swaps
  - Smoke extended: `settings show` after `init`

CLOSES: R0.15 (all bullets except the wizard-created internal-call-centre bullet, closed in F6); R0.8 (all bullets); R0.14 swap bullet; R0.13 adapters-doc bullet; R0.4 bullet on different adapters and unchanged neighbours (adapter part).
CONCERNS: receptionist-scoping, trust-boundary and guest-leak-prevention (public reader), conservative-automation, standalone-and-pantheon-modes.

COMMIT REPRESENTS: Add per-receptionist settings and the memory interface with its built-in adapter, and prove adapter swapping with a test adapter.

---

## Step F6: Wizard framework, `receptionist add` through the wizard and the extension proof

BUILDS ON: F5

WHAT WORKS AFTER THIS STEP:
  `init` and `receptionist add` are a wizard. A person answers three questions (name, brand, blurb) and presses Enter through the rest, or feeds an answers file, and gets the same result as the flags. Adapters contribute their own steps. `settings wizard` reconfigures one capability. A test proves that a reserved capability, `numbers`, becomes setup-able by adding an adapter with its steps and nothing else: this is the property epic 2's "bind a phone number" relies on.

COMMANDS:
```
export CARDEA_HOME="$(mktemp -d)"
cardea init                                      # interactive: identity, type, memory adapter, review
printf 'studio\nExample Studio\nDesign consulting.\n\n\n\n\n' | cardea init     # scripted, accepts every default
cardea init --answers ./answers.example.yaml     # non-interactive; same validation
cardea receptionist add personal                 # same wizard; choose type internal-call-centre
cardea receptionist list                         # studio, personal, with type, level, memory adapter, state
cardea settings wizard studio memory             # only the memory steps; other settings unchanged
cardea doctor && cardea start
npm test -- wizard-extension                     # the numbers test adapter contributes a step
```
`answers.example.yaml` is tracked and uses placeholder values; it may name a secret only as a `*_FILE` reference.

LAYERS TOUCHED:
  Wizard (L5): `plan.ts` (pure builder), `runner.ts`, `answers.ts`, core steps, no-echo secret field, `apply.ts` with rollback, verify step
  CLI (L4): `init`, `receptionist add` and `settings wizard` run the wizard; flags map to answers
  Settings and store (L6, L8): apply writes profile, settings and audit in one transaction
  Secrets (L9): a secret field goes to the `secrets` adapter only
  Docs (L14): README first-run section rewritten around the wizard; the contributor note that piping answers puts secrets in shell history

NOT YET: a graphical front end; setup steps for any real `numbers`, `calls`, `llm`, `stt`, `tts`, `calendar` or `email` adapter (shown as "not available in this version"). DEFERRED: those adapters and their steps to epic 2.

VERIFIED BY:
  - Pure tests of `buildWizardPlan`: step order; a capability with no adapter is listed unavailable and skipped; `when` filters; the plan is JSON-serializable
  - **Extension test:** a test-only adapter of the reserved capability `numbers` (settings schema, a secret field, a conditional step, a `doctor` check) is added to a test registry only. The plan includes its steps; apply stores its settings and its secret through `secrets.local` and nowhere else; `settings show` and `doctor` report it; no file under `src/wizard`, `src/settings`, `src/cli` or `src/http` names a capability id except through the id list and the preset table (a grep test)
  - Secret handling: the secret appears in no settings row, answers file, log or audit row; an answers file with an inline secret value is rejected and only `*_FILE` is accepted; the token-shaped-value check runs on answers files; no CLI flag accepts a secret
  - Rollback: a failure injected at apply, and a secret-write failure after the database commit, each leave nothing behind (no receptionist, no partial secrets)
  - Simplest-path test: name, brand, blurb, defaults, then `doctor` and `start` succeed with the built-in memory only
  - `internal-call-centre` type: the plan requires a memory choice and has no default
  - Isolation with adapters: two and then six receptionists with different types and adapters; no cross-read or cross-write by id; `add` is live in a running service without a restart
  - Smoke: README commands use the scripted wizard; manual: a person who did not write the README follows it once from a fresh clone, timed, and the result goes in the PR

CLOSES: R0.16 (all bullets); R0.3 simplest-path bullet; R0.15 internal-call-centre bullet; R0.4 (all bullets that remain); R0.17 bullet 4 (the extension test).
CONCERNS: easy-standalone-setup (the main one), documentation, trust-boundary (secret handling), receptionist-scoping.

COMMIT REPRESENTS: Add the wizard framework: setup assembled from adapter-contributed steps, with interactive and scripted front ends and a test that a new capability is added by an adapter alone.

---

## Step F7: Release dry run, handoff and definition of done

BUILDS ON: F6 (may fold into the F6 PR if under about 300 changed lines)

WHAT WORKS AFTER THIS STEP:
  The release path can be exercised without releasing: a manual job builds and packs both packages, checks their contents and uploads them as a workflow artifact, with no write permission. The next epic has a written handoff, and the source layout is recorded in `.pHive/CONTEXT.md`.

COMMANDS:
```
gh workflow run release-dry-run.yml --ref feat/cardea-s0-f7-handoff     # job succeeds; artifact lists dist/, package.json, LICENSE, README only
npm pack --dry-run -w @cardea/conversation -w @cardea/receptionist
npm test -- pack workflows
npm run verify
```

LAYERS TOUCHED:
  CI (L13): `release-dry-run.yml`, the pack-contents test, `files` allowlists in both package manifests; the workflow-lint test now covers the new workflow
  Docs (L14): `docs/handoff-epic-2.md`, `.pHive/CONTEXT.md` source layout, the last read of `docs/adapters.md` and the README against the code
  Tooling (L12): the fresh-clone walkthrough added to the manual checks

NOT YET: `release.yml`, `scripts/release-gate`, a tag, a GitHub release, `0.1.0`, SECURITY.md, the history scan, the compose file and image publishing. DEFERRED: all of them to epic 2's hosting and first-release slices. Open for epic 2: how a tarball install resolves the workspace dependency between the two packages (bundling or installing both).

VERIFIED BY:
  - Pack test: each tarball file list equals the allowlist; no `.pHive`, `test`, `scripts` or `.env*`
  - Workflow-lint test: the dry-run workflow has `contents: read` only and no `contents: write`, is `workflow_dispatch` only, uses SHA-pinned actions
  - The dry-run job run once by hand on the branch
  - Definition of done checklist below, run in full

CLOSES: R0.11 pack bullet and the version bullet; R0.1 version; R0.13 final check.
CONCERNS: pr-and-release-process, generic-core, documentation.

COMMIT REPRESENTS: Add the release dry-run job, pack-contents check and the handoff for the conversation-engine epic.

---

## 3. Overlay Diagram

```mermaid
graph TD
accTitle: Overlay Diagram
accDescr: Vertical slices F0 to F7 in delivery order, each pointing to the slice it builds on
  P0[P0 planning PR] --> F0[F0 workspaces, boundary, skeleton, CI]
  F0 --> F1[F1 guards, scan, scrub, licence, docs]
  F1 --> F2[F2 home, registry, store, init, add, list]
  F2 --> F3[F3 start, auth, listeners, doctor, token]
  F3 --> F4[F4 adapter mechanism and secrets]
  F4 --> F5[F5 settings, memory, swap proof]
  F5 --> F6[F6 wizard and extension proof]
  F6 --> F7[F7 dry run and handoff]
```

```
VERTICAL SLICE OVERLAY (x = slice builds or changes the layer; X = main work of the slice)
────────────────────────────────────────────────────────────────────────────────────────────
                          F0  F1  F2  F3  F4  F5  F6  F7
L1  Boundary              X                   x
L2  Engine: mechanism                     X   x   x
L3  Engine: memory/Secret x                   X
L4  CLI                   x       X   X   x   x   X
L5  Wizard                                        X
L6  Settings                                  X   x
L7  Config/home                   X   x
L8  Registry DB / store   x       X   x       X   x
L9  Secrets (app)                 x   x   X       x
L10 HTTP                  X           X       x
L11 Logging/audit         X       x   x       x
L12 Tooling               X   x   x   x                x
L13 CI/guards             X   X                        X
L14 Docs/hygiene          x   X   x       x   x   x    X
────────────────────────────────────────────────────────────────────────────────────────────
```

The matrix is an approximation of where the main work lands; the per-slice "LAYERS TOUCHED" lists are the reference. Each column is a commit-worthy, working state.

Requirements by slice: F0 R0.1, R0.17 (1, 2), R0.9a, R0.11a; F1 R0.9b, R0.11 (guard, workflow, PR), R0.12 (licence, shipping), R0.13 (docs); F2 R0.2, R0.3 (init), R0.4 (add), R0.5 (home); F3 R0.3, R0.5, R0.6a, R0.7; F4 R0.14, R0.6 (b, c), R0.17 (3); F5 R0.15, R0.8, R0.14 swap, R0.13 adapters doc; F6 R0.16, R0.3 simplest path, R0.4, R0.17 (4); F7 R0.11 pack, R0.1 version, R0.13 final. Every R0.1 to R0.17 that stays in S0 appears at least once; the rest are marked "moved to" in the PRD.

## 4. Deferred Items

```
DEFERRED (not in this slice plan):
  - Conversation engine turn loop, model adapter contracts (llm, stt, tts), the engine's memory
    needs, a text harness                           -> epic 2, conversation engine and phone calls
  - numbers adapters (first provider, then a second to prove the wrapper), the wizard step to bind
    a number, calls adapter (inbound call), screening rules and their policy defaults, forward to
    the operator, fall back to booking on the calendar (calendar contract and first adapter)
                                                    -> epic 2
  - TemplateReply and guest templates                -> epic 2 (screening); web-chat templates later
  - Visitor-facing module, receptionist-binding helper, first public routes, `:slug` route test
                                                    -> epic 2
  - Compose file, hosting guide, image publishing, release.yml, release-gate, SECURITY.md, history scan,
    fresh-history decision, 0.1.0, tag, dev to main PR, first release
                                                    -> epic 2, hosting and first-release slices (D23)
  - Joining meetings as a screener (meetings contract and adapters) -> epic 3
  - Real knowledge graph behind memory.builtin, FTS5 index, ingest, public index, deletion and
    export by person, receptionist remove and backup, memory.file and external memory adapters
    (the operator's own system first), sync between memory systems, response rules with fields,
    receptionist types beyond the preset table      -> epic 4
  - Calendar briefings for existing bookings (Retrofit Shield) and the web chat front desk
                                                    -> later epics (S1, S2), after epic 4
  - Dynamic loading of third-party adapters         -> a later trust decision
  - Write routes for settings and a UI, read-only adapters and settings routes -> UI epic
  - Pantheon tie-in and a second secrets adapter    -> separate epic (D9)
  - Real branch protection, going public            -> when the repository is public (D14, D15)
  - Accounts, billing, metering, secret injection for customers -> never in this repository (D8)

RATIONALE: each deferred item either has no caller yet (so its contract would be a guess), or is
needed only at the first release, or needs a decision that is not this epic's. Settings and the
descriptor already have a slot for every reserved capability, so none of it forces rework
(design discussion 9.5 and 9.11).
```

## 5. Risk by Slice

```
RISK PER SLICE:
  P0:  Low    docs only
  F0:  High   Actions may be unavailable on this account; node:sqlite or FTS5 may differ on the CI image;
              workspaces and project references can surprise. Mitigation: first thing built; work stops
              for the operator if Actions cannot run.
  F1:  Medium the scan produces false positives; the scrub rewrites many planning files and Hive may
              write new host paths later (the pre-commit check catches them, the strict scan in CI is
              the backstop). Review the diff by hand.
  F2:  Medium slug and path guards are security code; migration isolation per receptionist.
              Attack-input tests first.
  F3:  Medium auth and listener separation; stale state after a crash is avoided by having no heartbeat.
              The container adds a container engine and network to the local gate, a named-volume
              ownership trap for the numeric user, and no bind guard between two containers on one
              volume. Mitigation: the lint test runs everywhere, `container-check` fails in CI if no
              engine, the image creates `/data` owned by the user, the one-container rule is documented.
  F4:  High   the descriptor, scope and secret key format are what epic 2 builds on and what the security
              review escalated. Mitigation: test-only adapters prove each descriptor field is used before
              it is frozen; security:plan-audit before merge; the reuse proof.
  F5:  Medium the first forward migration on an existing file; the revision protocol between CLI and
              service; swap while a reader call is in flight.
  F6:  High   "very simple" is subjective; the plan can grow unwieldy as capabilities arrive; the
              extension test must really fail if a capability id is hard-coded.
              Mitigation: the simplest-path test, the grep test and a timed read-through.
  F7:  Low    one workflow and a doc; the open question is tarball resolution of the workspace dependency.
```

## 6. Moldability Notes

- **Order that can change:** F1 can move after F2 if the docs diff is large, but the scan should exist before the store has much to scan. F6 can swap with F5 only if `settings` is taken out of the wizard's first pass (not recommended).
- **Merge candidates:** F7 into F6; F1 into F0 if the scan and docs diff are small.
- **Split candidates:** F4 splits into the engine mechanism and `secrets.local` if the audit runs long; F6 splits into the framework and `settings wizard`.
- **Droppable if scope shrinks:** `settings wizard` and `--answers` can slip to epic 2 without breaking the rest (the `init` and `add` wizard and the extension test are what matter). The dry-run job can slip to epic 2's release slice. The boundary test, the mechanism, secrets scoping, settings and memory are not droppable.
- **New slices that might be needed:** a slice if the F0 CI proof fails (a local-only gate and a documented stop); a slice for Dependabot on the engine's single dependency if the audit gate flags it.
- **Learning loop:** F4 and F5 may change the descriptor; the design discussion's sections 9.4 and 9.11 are amended in the same PR and later slices' plans are updated, not finished ones.

## 7. Definition of Done and Handoff

### Definition of done for the epic

All of these, checked at F7:

1. Every slice F0 to F7 is merged to `dev` by its own pull request, each with `npm run verify` output in the description and CI green on the PR head SHA; `ci` also ran on the push to `dev`.
2. `npm run verify` is green on `dev` from a fresh clone, including the smoke.
3. Every requirement R0.1 to R0.17 that remains in S0 has at least one passing BDD spec whose name mirrors its Given/When/Then, and the slice list above shows where each closed.
4. The boundary and the mechanism are demonstrated: the engine's import-boundary test passes; a registry built from the engine alone with a non-receptionist scope works; two memory adapters pass one conformance suite; a swap works on a running service; the wizard builds its plan from adapter-contributed steps; a test-only `numbers` adapter is set up by the wizard with no change to wizard, settings, CLI or HTTP code; two receptionists have different adapters and do not affect each other.
5. The security review items are tested: adapter secret scoping and the reserved token name; reader wrapping, fail closed and per-request fetch; the settings confirmation and audit rules; answers files reject inline secrets; secret-write rollback; the public listener's audit row.
6. A person who did not write the README follows it from a fresh clone and has a running receptionist; the timed read-through is recorded in the F6 PR.
7. The docs are reconciled and `docs/adapters.md`, `LICENSE` and `docs/handoff-epic-2.md` exist.
8. The scan is strict with no allowlist and the scrub is done.
9. `package.json` files are `0.1.0-dev.0`; there is no tag, no GitHub release, no `release.yml`; no `dev` to `main` PR was opened; the dry-run job succeeded once.
10. `.pHive/CONTEXT.md` lists the source layout.

### Handoff to the next epic

What epic 2 ("conversation engine and phone calls") can rely on:

- **A package boundary that is already enforced.** `@cardea/conversation` imports nothing from the application, HTTP, the CLI or `node:sqlite`; the test fails the build if that changes. The turn loop, memory use and model adapter contracts go into this package; screening, forwarding and booking go into the application.
- **The adapter mechanism, owned by the engine.** Descriptor, scope, registry, resolver, secret key format, conformance harness and test adapters. A new adapter is a descriptor plus a factory; no registry, settings, wizard or `doctor` change. The reserved `lifecycle` and `routes` fields exist as types only: the `calls` adapter's inbound webhook and per-call state are epic 2's first use of them, and mounting adapter routes is the core's job, never the public module's.
- **Capability ids reserved.** `secrets`, `memory`, `llm`, `stt`, `tts` in the engine; `numbers`, `calls`, `meetings`, `calendar`, `email` in the application. Contracts exist for `secrets` and `memory` only. `llm` must use the no-tools marker for any call that reads untrusted text. Composition (a call using stt, tts, llm, memory and calls together) belongs in the layer above adapters; adapters cannot resolve each other.
- **Secrets.** `secrets.local` with the `<scope>/<adapter-id>/<NAME>` key format, per-receptionist keys with an install default, `receptionistOnly` for signing secrets, the reserved operator-token name, and the rule that an adapter can only resolve names in its own specs.
- **Settings and wizard.** A settings model keyed by capability id, the type preset table (adding a type or a required capability is a code change, not a migration), a permissive versioned `response_rules`, and a wizard that assembles itself from adapter steps. "Bind a phone number" is a `numbers` adapter with its wizard steps; the extension test shows no other code changes.
- **Memory.** The `memory` contract (`put`, `get`, `public()`), visibility defaulting to private, the guarded public reader (per-request, strict parse, fail closed), `memory.builtin` persisted per receptionist through `adapter_kv`, and a conformance harness. Epic 2 defines what the conversation engine needs from memory and may add methods; it must keep the conformance suite and the visibility rules.
- **A service with a boundary.** Operator listener behind a token, an empty public listener that is off (enabling it is audited), the composition root as the one join between registry, resolver, store and reader. Epic 2 adds the first public route and the receptionist-binding rule with it.
- **Tooling and gates.** `npm run verify`, the smoke, the scan and scrub, hooks, `guard.yml`, `ci.yml` on PRs and pushes, the workflow-lint and pack tests, the dry-run job, and the Dockerfile with `container-check` (epic 2 adds compose and the hosting guide on top of it).
- **What it must not assume:** `KnowledgeStore`-style methods beyond `put` and `get`; a jobs table; any public route; an `llm` contract; a compose file, a published image, a release gate or a tag; a second memory or secrets adapter; that `node:sqlite` is imported anywhere except `src/store/sqlite.ts`; that `dev` history is free of host paths.

### Outline of epic 2: conversation engine and phone calls (to be planned in full later)

This is an outline only. It is the first thing planned after this epic merges, using the same horizontal and vertical method. The first release (`0.1.0`) is cut when its last slice is done (D23).

1. Conversation engine turn loop with a text harness: a scripted back-and-forth with memory read and write through the memory interface and a deterministic model stub; no network, no telephone. Defines the engine's memory needs and the turn-level trust rule.
2. `llm`, `stt` and `tts` adapters: contracts defined by their first adapters (streaming, latency budgets, no tools on untrusted text); one provider each; their wizard steps.
3. `numbers` adapter and wizard step with one provider first (search, buy, bind), then the second provider to prove the wrapper; `settings wizard <slug> numbers` binds a number to an existing receptionist.
4. `calls` adapter taking an inbound call: the first public route (adapter-contributed, mounted by the core), receptionist binding from the route and a per-receptionist credential, per-call session lifecycle, media to the engine through stt and tts, hang-up; composition of `calls`, `stt`, `tts`, `llm` and `memory` above the adapters.
5. Screening rules: what the screener asks, the policy defaults (hold for review when a rule does not decide), allowlisted guest templates, injection tests, the visitor-facing module and its boundary test.
6. Forward to the operator: transfer through `calls` when the caller fits; behaviour when the operator cannot be reached.
7. Fall back to booking on the calendar: the `calendar` contract and one adapter, the minimum needed to book a call; calendar stays secondary (D21).
8. Hosting and first release: a compose file on the existing Dockerfile, a self-hosting guide, SECURITY.md, history scan and the fresh-history decision, `scripts/release-gate`, `release.yml`, `0.1.0`, the `dev` to `main` merge-commit PR and the first tag.

Epic 3 (joining meetings as a screener) and epic 4 (knowledge graph, response rules, receptionist types, receptionist remove and backup, further memory adapters) follow.

### Escalation flags

```
ESCALATION_FLAGS:
  - trigger: security:plan-audit
    placement: pre-exec
    severity: major
    stories: [adapter-mechanism-and-secrets, receptionist-store-and-slug-guards, listeners-and-auth]
    reason: "New trust boundaries: adapters receive scoped secrets, slug-to-path handling, bearer token on the operator API, a public listener that must stay empty, the guarded public reader and adapter-contributed routes (types only). Review the descriptor, scope, key format and resolver before F4 merges."
    raised_by: tpm
  - trigger: security:impl-audit
    placement: post-exec
    severity: moderate
    stories: [wizard-framework, settings-and-memory]
    reason: "Secret fields in the wizard, answers files, the settings confirmation and audit rules, and the swap behaviour of the public reader are input-validation and fail-closed surfaces."
    raised_by: tpm
```
