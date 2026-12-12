# Structured Outline: cardea-s0-foundation

Input, all binding: `design-discussion.md` (revision 5, section 9 and 9.11), `research-brief.md`, `grill-record.md` (superseded revision; used only for what still applies), `vertical-plan.md` and `horizontal-plan.md` as approved at the slice-plan gate with one change (the Dockerfile stays, in F3), PRD S0 (R0.1 to R0.17), decisions D1 to D23, the direction file and the two team reviews (design discussion revision 2, horizontal and vertical plans), `.pHive/CONTEXT.md`, `.pHive/cross-cutting-concerns.yaml`, `.pHive/teams/cardea-team.yaml`. This document builds on them and does not repeat their reasoning. Each phase below is one vertical slice and one pull request.

Conventions used in every demonstration command. `cardea` means `npm run cardea --`. `$H` is `CARDEA_HOME`, a fresh directory from `mktemp -d` under `TMPDIR`. `HDR` means `-H @"$H/auth.hdr"`, a header file written by `cardea token show --header-file "$H/auth.hdr"` (from F3), so the token never appears in a process listing. All commands run from a clean clone after `npm ci && npm run build`. Source paths are proposals until the slice creates them; where this outline and the horizontal plan name a path differently, this outline wins (the CLI entry is `apps/receptionist/dist/cli/main.js`, the output of `src/cli/main.ts`).

## Part 1: Executive Summary

**What and why.** Cardea's core is a conversational screener that takes calls and joins meetings (D21), built on an extractable conversation engine (D22). This epic does not take a call. It builds what the next epic ("conversation engine and phone calls", E2) needs underneath it and what keeps an install safe: two npm workspace packages with an enforced import boundary, the adapter mechanism, the settings model, the wizard framework, a memory interface with a built-in adapter, a per-receptionist SQLite store, a service with an operator token and an empty public listener, a hardened container image, and the safety rails (CI, branch guard, personal-data scan, licence). It merges to `dev` with no release (D12, D23).

**How the feedback shaped it.** The first plans were thirteen slices with Pantheon-shaped connectors. D8 to D11 removed accounts and Pantheon. D12 to D19 added the adapter mechanism, settings and wizard. D20 to D23 made the call screener the product, so the plan was cut to eight slices: anything epic 2 does not need underneath it, and install safety does not need, moved out. The team reviews added secret scoping, the guarded public reader, the settings confirmation and audit rules, the workflow-lint test, the guard script, and the scrub moved forward into F1. At the slice-plan gate the operator approved F0 to F7 with one change: the Dockerfile stays in the foundation, in F3, with a local container run. Compose, the hosting guide and image publishing stay in E2.

**Locked decisions this outline rests on** (all from `docs/deep-dive/02-decisions-and-open-questions.md`): D8 (no accounts, billing or metering here), D9 (standalone first, Pantheon later), D10 (several receptionists, each separate), D11 and D14 (feature branch to `dev` by PR, tested locally, CI green, guard because branch protection is unavailable), D12 and D23 (no release from this epic; first release when a wizard-set-up receptionist takes a real call), D13 (stack: Node 24.15+, `node:sqlite` behind one adapter, Fastify 5, Zod, Biome, vitest, npm, a Dockerfile in this repository), D15 (MIT; `.pHive/` ships after the scrub), D16 to D19 (wizard, adapters, built-in pluggable memory, levels and types), D20 to D22 (calls first, screener is the core, engine extractable).

**Strategy.** Put the package boundary first (F0) so every line lands on one side of it, with a real service and a CI proof so the riskiest assumptions (Actions on this account, `node:sqlite` with FTS5 on the CI Node, workspaces) are tested in the first PR. Then the safety rails (F1), then the store (F2), then the running service with its container (F3), then the adapter mechanism behind a security audit (F4), then settings and memory (F5), then the wizard with its extension proof (F6), then the dry-run release and handoff (F7). Each slice leaves something a person can run, and every slice's demonstration commands are listed so a story can be written without further design.

### Product Goals

```
PRODUCT GOALS:
  Success metrics:
    - A person who did not write the README goes from clone to a listed receptionist in under ten minutes,
      timed once (F6), with three answers (name, brand, blurb) and no account, key or network after install.
    - The next epic adds a phone-number provider with no change to the registry, settings, wizard,
      doctor, CLI or HTTP code (the `numbers` extension test, F6).
    - `npm run verify` is green on `dev` from a fresh clone; CI ran on every PR head and every push to `dev`.
    - The engine package imports nothing from the application, HTTP, the CLI or node:sqlite (boundary test, F0 on).
  Non-goals: taking a call, any voice, LLM, calendar or email adapter, any public route, the knowledge graph,
             receptionist removal and backup, a UI, Pantheon, accounts, a release, a tag, compose, going public.
  Stakeholders: the operator (merges every PR and accepts the D14 interim risk); the E2 author (consumes the
                handoff); any later product that reuses `@cardea/conversation`.
```

## Part 2: Detailed Approach

### Delivery process (applies to every phase)

**Branches and PRs (D11, D14).** One pull request per slice, to `dev`, in order. The planning PR P0 uses the existing branch `feat/cardea-s0-foundation`: planning files, PRD, decisions D8 to D23, project config. It is docs only and says CI does not exist yet. Each slice branches from `dev` after the previous slice merged, named `feat/cardea-s0-f<n>-<name>`: `f0-skeleton`, `f1-guards`, `f2-home-store`, `f3-service-container`, `f4-adapter-mechanism`, `f5-settings-memory`, `f6-wizard`, `f7-handoff`. Merge is a squash by the operator after CI is green; the squash commit message is the slice's COMMIT REPRESENTS line; the squash author email must be the noreply address (checked in F1). If a slice waits for review, the next branch may start from it and is rebased after the merge with `git rebase --onto dev <old-base> <branch>`. F7 may fold into the F6 PR if it is under about 300 changed lines. There is no `dev` to `main` PR, no tag and no release in this epic; the future `dev` to `main` PR uses a merge commit, not a squash.

**"Fully tested locally" means exactly this**, run on the slice branch before the PR opens, with the tail of the output pasted in the PR description together with the slice's demonstration commands and their output:

```
npm run verify     # npm ci; lint (Biome); typecheck (tsc -b); build; test (vitest, all workspaces, no network);
                   # scan (from F1); docs-check (from F1); npm audit --omit=dev; smoke (from F2);
                   # container-check (from F3, when a container engine exists); ends VERIFY OK <commit> <date>
```

`scripts/verify` stops at the first failure. Every check added to it is added to CI by construction, because CI runs the same script (concern `pr-and-release-process`). Before F0, P0 is checked by `git diff --check` and a manual read.

**CI (R0.11).** `.github/workflows/ci.yml`, one job named `ci` (stable, so it can become a required check). Triggers: `pull_request` to `dev` and `main`, `push` to `dev` and `main` (read-only, no secrets), `workflow_dispatch`. `permissions: contents: read`, `persist-credentials: false`, every action pinned by full SHA, Node 24, never `pull_request_target`, no secrets. CI is the gate of record; pasted local output is the local half of D11. From F3 the job sets `CARDEA_REQUIRE_CONTAINER=1`, so a missing container engine fails there but only prints a notice on a laptop.

**Guard (F1).** `.github/workflows/guard.yml` runs `scripts/guard.mjs` on every push to `dev` and `main`. It fails and opens an issue when a commit has no merged PR (a commit counts as merged when the API associates it with a merged PR, because squash commits are not merge commits) or when the PR head SHA had no green `ci`. It detects; it cannot block. `issues: write`, `pull-requests: read`, `contents: read` only; commit messages and author names reach the script through `env`. A pre-push hook (`npm run hooks:install`) refuses pushes to `dev` and `main`; it is bypassable and not installed on clones, and the docs say so.

**Gates.** F0 stops for the operator if Actions cannot run on this account (assumption C9). **`security:plan-audit` must be complete before F4 merges**, widened to adapter secret scoping, reader wrapping and adapter-contributed routes (Part 8, decision 1 sets when it runs). `security:impl-audit` runs after F5 and F6 on the secret fields, answers files, settings confirmation and swap behaviour.

**Definition of done** (checked in F7): every slice merged by its own PR with `verify` output in the description and `ci` green on the PR head SHA, and `ci` also green on the push to `dev`; `npm run verify` green on `dev` from a fresh clone including smoke and container check; every requirement R0.1 to R0.17 that stays in S0 has a passing BDD spec whose name mirrors its Given/When/Then; the engine boundary test, the registry reuse proof, the two-adapter memory conformance, the swap on a running service and the `numbers` extension test pass; the security review items are tested (Part 3); a person who did not write the README follows it from a fresh clone, timed, recorded in the F6 PR; docs reconciled and `LICENSE`, `docs/adapters.md`, `docs/handoff-epic-2.md` exist; the scan is strict with no allowlist and the scrub is done; package files are `0.1.0-dev.0`, there is no tag, no GitHub release, no `release.yml`, no `dev` to `main` PR, and the dry-run job succeeded once.

**Test naming (BDD).** Every behaviour below is written Given/When/Then and becomes a vitest `it(...)` whose name mirrors it, in a `describe` named for the PRD requirement (`describe("R0.7 listeners and trust boundary", ...)`). A behaviour is written as a failing test first. In each phase the line `[file > test name]` is the test's home and name.

---

### Phase P0: Planning PR (no code)

**Goal:** put decisions D8 to D23, the PRD, the design discussion, the plans, this outline and the project config on `dev`. **Depends on:** nothing. **Slice:** P0. **Files:** the existing `.pHive/` planning files, `docs/deep-dive/02-decisions-and-open-questions.md`, `CLAUDE.md` and `KICKOFF.md` changes already in the tree. **Checks:** `git diff --check`; a manual read for secrets and personal addresses. **Before opening:** amend the stale container statements (PRD S0 intro and R0.10, design discussion sections 1, 3 and 9.11) so they say the Dockerfile is in F3 (Part 8, decision 6). **Commit:** Plan the standalone foundation: decisions D8 to D23, PRD S0, design discussion, plans and structured outline.

---

### Phase F0: Workspaces, package boundary, walking skeleton and CI proof

**Slice F0.** Branch `feat/cardea-s0-f0-skeleton`. **Depends on:** P0. **Goal:** a person builds the repository, starts the service and gets `/health` with the real version; the engine boundary is a failing test if broken; Actions runs the same checks on a draft PR. **Closes:** R0.1 (all), R0.17 bullets 1 and 2, R0.9 first bullet, R0.11 first bullet and the Actions proof.

**Concerns here.** `easy-standalone-setup`: the Node check names the version; README quickstart is exactly these commands. `generic-core`: fixtures use placeholder values only. `pr-and-release-process`: `verify` and `ci.yml` are one script. `engine-boundary`: the boundary test exists before any engine code beyond `Secret`. `documentation`: README quickstart. Others do not apply yet.

**Files (CREATE).**
- `package.json` root: private, workspaces `["packages/*","apps/*"]`, version `0.1.0-dev.0`, `engines.node >=24.15`; scripts `build`, `lint`, `typecheck`, `test`, `verify`, `cardea` (`node apps/receptionist/dist/cli/main.js`); `package-lock.json`.
- `.npmrc` (`engine-strict=true`), `tsconfig.base.json` (strict, `NodeNext`, composite), `tsconfig.json` (solution file with references), `biome.json`, `vitest.workspace.ts` (three projects: engine, application, root `test/`).
- `scripts/verify` (bash, stops at first failure, ends `VERIFY OK <commit> <date>`).
- `packages/conversation/package.json` (name `@cardea/conversation`, one dependency `zod`, exports `.` and `./testing`, `engines`), `tsconfig.json`, `src/index.ts`, `src/testing/index.ts` (empty entry so the second export resolves from day one), `src/secret.ts` (`Secret`).
- `packages/conversation/test/boundary.test.ts`, `test/secret.test.ts`.
- `apps/receptionist/package.json` (name `@cardea/receptionist`, dependencies `@cardea/conversation` (workspace), `fastify`, `pino`; `bin.cardea`), `tsconfig.json` (references the engine).
- `apps/receptionist/src/cli/main.ts` (checks Node before importing anything that needs `node:sqlite`; `version`, bare `start`), `src/cli/node-version.ts`, `src/core/main.ts` (composition root), `src/core/version.ts` (reads the app `package.json`), `src/http/operator.ts`, `src/http/routes/health.ts`, `src/store/sqlite.ts` (the only `node:sqlite` import), `src/log/redact.ts`, `src/log/logger.ts`.
- `apps/receptionist/test/{boundary/engine-entry,cli/node-version,http/health,store/sqlite,log/redact}.test.ts`.
- `.github/workflows/ci.yml`. **MODIFY:** `.gitignore` (add `coverage/`, `*.tsbuildinfo`), `README.md` (quickstart for exactly the demonstration commands).

**Interfaces.**

```ts
// @cardea/conversation
export class Secret { static of(v: string): Secret; reveal(): string }   // toString, toJSON, inspect -> "[redacted]"
// application
checkNodeVersion(actual: string, min: string): { ok: true } | { ok: false; message: string }
openSqlite(path: string): { sqliteVersion: string; hasFts5: boolean; exec/prepare/close }   // sync driver, Promise Store comes in F2
createOperatorServer(opts: { version: string; host: string; port: number; logger: Logger }): FastifyInstance
redact(value: unknown): unknown      // removes Secret values, authorization, cookie, x-*-signature, bodies
```

`GET /health` returns `{"status":"ok","service":"cardea","version":"<app package.json version>"}` with no token. `start` ignores any home in this slice (F3 changes that and the README says so). Env: `CARDEA_PORT` (8752), `CARDEA_HOST` (127.0.0.1).

**Behaviours and tests.**
- B0.1 Given Node below 24.15, when `npm ci` or the `cardea` command runs, then it fails at once naming the required version. [`cli/node-version.test.ts` > "names the required version when Node is below the minimum"; one manual run under an older Node]
- B0.2 Given the service is started, when `GET /health` is called, then it returns the fixed shape with the version equal to `package.json`. [`http/health.test.ts` > "returns status ok, service cardea and the package version"]
- B0.3 Given no `CARDEA_HOST`, when the service starts, then it binds `127.0.0.1`; given `CARDEA_PORT`, it uses it. [`http/health.test.ts` > "binds loopback by default"]
- B0.4 Given the engine source, when the boundary test runs, then every import specifier is relative, `zod` or an allowlisted built-in (`node:crypto`, `node:path`), and nothing names `apps/`, `@cardea/receptionist`, `fastify`, `pino`, `node:sqlite`, `node:http`, `node:readline` or `node:fs`. [`conversation/test/boundary.test.ts` > "engine imports only relative, zod and allowlisted built-ins"]
- B0.5 Given a temp copy of the engine with a planted import of each banned specifier, when the test runs on the copy, then each plant fails it. [same file > "fails on a planted banned import" (parameterised)]
- B0.6 Given the engine source text, when scanned, then it uses no `process.env`, `fetch(`, `require(` or dynamic `import(`, because a global is not an import (strengthens the plan's test, see Part 7). [same file > "engine source uses no ambient globals for I/O"]
- B0.7 Given the engine `package.json`, then its dependency list is exactly `["zod"]`. [same file > "engine dependencies are exactly zod"]
- B0.8 Given the application source, when imports are checked, then the engine is reached only through `@cardea/conversation` or `@cardea/conversation/testing`, never a deep path. [`boundary/engine-entry.test.ts` > "application reaches the engine only through its entries"]
- B0.9 Given a `Secret`, when stringified, JSON-serialised or inspected, then it reads `[redacted]`. [`secret.test.ts` > "reads redacted in toString, toJSON and inspect"]
- B0.10 Given a log record holding a fake secret, an authorization header and a body, when it passes `redact()` and the logger, then none appears in the output. [`log/redact.test.ts` > "fake secret and body never reach the log"]
- B0.11 Given `openSqlite`, then `sqlite_version()` and FTS5 (`pragma_compile_options`) are reported, and the same assertion passes on the CI Node. [`store/sqlite.test.ts` > "reports sqlite version and FTS5"]
- B0.12 Given a draft PR, when CI runs, then `ci` runs `verify` and goes green; if Actions cannot run, work stops for the operator. [manual evidence: the green check URL in the PR]

**Demonstrate.**

```
npm ci && npm run build
cardea version                                   # 0.1.0-dev.0
cardea start &                                   # 127.0.0.1:8752
curl -s http://127.0.0.1:8752/health             # {"status":"ok","service":"cardea","version":"0.1.0-dev.0"}
npm test -w @cardea/conversation -- boundary     # passes; plant a banned import in a scratch copy and it fails
npm run verify                                   # VERIFY OK <commit> <date>
```

**Deferred.** Any home, receptionist, token, `doctor`, auth, public listener (F1 to F3); guard, scan (F1); every adapter (F4 on).

**Commit (squash message).** Walking skeleton: workspaces with an enforced engine boundary, TypeScript service with /health, SQLite adapter proof, redaction, verify script and CI.

**Suggested stories.**
- `workspaces-and-engine-boundary`: root and package manifests, `tsconfig`, `Secret`, boundary tests (B0.4 to B0.9).
- `health-service-and-node-check`: `start`, `/health`, version, Node check, bind default (B0.1 to B0.3).
- `sqlite-adapter-and-redaction`: `openSqlite`, `redact`, logger (B0.10, B0.11).
- `verify-script-and-ci`: `scripts/verify`, `ci.yml`, README quickstart, draft PR proof (B0.12).

---

### Phase F1: Process guards, scan, scrub, licence and docs reconciliation

**Slice F1.** Branch `feat/cardea-s0-f1-guards`. **Depends on:** F0. **Goal:** what a newcomer reads matches the product; the guard and hook protect `dev` and `main` as far as D14 allows; the personal-data scan is strict with no allowlist because host paths are scrubbed here. **Closes:** R0.9 second bullet, R0.11 guard, workflow and PR-description bullets, R0.12 licence and shipping bullets, R0.13 first bullet.

**Concerns here.** `generic-core`: the scan rules and the scrub are this concern made executable; fixtures use `example.com`, `example.org`, `.test`. `documentation`: every stale statement is listed below with its file. `pr-and-release-process`: guard, template, hooks, workflow lint. `standalone-and-pantheon-modes`: Pantheon wording becomes "optional later tie-in".

**Files (CREATE).**
- `scripts/scan.mjs` and `scripts/scan-rules.mjs` (rules `email`, `url-host`, `calendar-url`, `token-prefix`, `host-path`, `abs-path`, `denylist`; reads `git ls-files`; output `path:line rule`; exit 1 on a hit).
- `scripts/scrub-host-paths.mjs` (deterministic map of known host prefixes to placeholders; `--check` mode).
- `scripts/docs-check.mjs` (required statements present: "not secure erase", "unencrypted at rest", "trusted in-process code", "no dynamic loading", "bypassable"; stale strings absent: "Postgres-ready", "queued to tack into").
- `scripts/guard.mjs` (takes `gh` as an injectable function), `scripts/hooks/pre-push`, `scripts/hooks/pre-commit` (scan and host-path check on staged files); `npm run hooks:install` sets `core.hooksPath` to `scripts/hooks`.
- `.github/workflows/guard.yml`, `.github/pull_request_template.md`, `.github/dependabot.yml` (ecosystem `github-actions`), `LICENSE` (MIT), `.env.example` (names only, no values), `docs/contributing.md` (merge-commit rule for `dev` to `main`, `git rebase --onto`, noreply squash email, piping answers puts secrets in shell history, hook is bypassable, the manual checks list).
- `test/scripts/{scan,scrub,guard,docs-check}.test.ts`, `test/workflows/lint.test.ts`, `test/fixtures/scan/pass/*`, `test/fixtures/scan/fail/*`.

**MODIFY.** `README.md`, `KICKOFF.md` (order per D20 to D23, tack-on checklist marked deferred), `CLAUDE.md` (Pantheon wording), `docs/deep-dive/01-architecture-and-contracts.md` (`brand_id`, "Postgres-ready", shared domain reputation, adapter section), `docs/deep-dive/03-oss-voice-telephony-and-cost-model.md` (hosted multi-tenant read as the wrapper product), `.pHive/CONTEXT.md` (rollout mode per receptionist, package layout), `.pHive/project-profile.yaml`, `.pHive/teams/cardea-team.yaml` (build, lint, test commands), `hive.config.yaml` (only if stale), `scripts/verify` (adds `scan` and `docs-check`), and every file under `.pHive/`, `CLAUDE.md` and `docs/` that the scrub rewrites.

**Interfaces.**

```
node scripts/scan.mjs [--denylist <file>]         # CARDEA_SCAN_DENYLIST names the file; exit 0 or 1
node scripts/scrub-host-paths.mjs [--check]       # --check lists offending files and exits 1; default rewrites
node scripts/guard.mjs --sha <sha>                # env: GITHUB_REPOSITORY, GH_TOKEN; stubbed gh in tests
```

**Behaviours and tests.**
- B1.1 Given a planted address, calendar URL, token prefix, host path, `/mnt` path and a denylist entry, when the scan runs, then each fails; `example.com`, `example.org` and `.test` pass. [`scan.test.ts` > "each planted value fails and placeholders pass"]
- B1.2 Given the repository after the scrub, when `npm run scan` runs with an empty allowlist, then it exits 0. [`scan.test.ts` > "repository passes with no allowlist"]
- B1.3 Given fixtures with each known host prefix, when the scrub runs, then each maps to its placeholder, nothing else changes, and a second run changes nothing; `--check` fails on a planted path. [`scrub.test.ts` > "maps known prefixes, is idempotent and --check fails on a planted path"]
- B1.4 Given every workflow file, when linted, then actions are pinned by full SHA, `permissions` is present, there is no `pull_request_target`, `persist-credentials` is false and no secret is referenced. [`lint.test.ts` > "every workflow passes the hardening rules"]
- B1.5 Given a stubbed `gh`, when a commit has no merged PR, then the guard fails and opens an issue; a merged squash commit passes; a PR head SHA with no green `ci` fails. [`guard.test.ts` > three tests with those names]
- B1.6 Given a commit message or author name containing shell syntax, when the guard workflow runs it, then it arrives through `env` and is never interpolated into `run`. [`lint.test.ts` > "guard passes untrusted fields through env only"]
- B1.7 Given the docs, when docs-check runs, then the required statements are present and the stale strings are gone. [`docs-check.test.ts` > "required statements present, stale strings absent"]
- B1.8 Given a staged new `.pHive/` file with a host path, when the pre-commit hook runs, then it refuses. [`scrub.test.ts` > "pre-commit check refuses a staged host path"]
- B1.9 Given a push to `dev` from the hook-enabled clone, then the pre-push hook refuses. [manual once, plus `scan.test.ts` > "pre-push hook script exits non-zero for dev and main"]
- B1.10 Given a throwaway direct push to `dev` from a test branch, when `guard.yml` runs, then it fails and opens an issue; the issue is closed afterwards. [manual, once, recorded in the PR]
- B1.11 Given the `.pHive/` diff produced by the scrub, then a person has read it (checklist item in the PR template).

**Demonstrate.**

```
npm run scrub:host-paths -- --check              # lists files before the scrub; exit 0 after
npm run scan                                     # strict; exit 0
npm run hooks:install && git push origin HEAD:dev   # the hook refuses
npm test -- workflows guard scan scrub docs-check
```

**Deferred.** History scan, SECURITY.md, the fresh-history decision for going public (E2 first-release slice); `dev` history keeps host paths until then. `docs/adapters.md` (F4, F5).

**Commit (squash message).** Align the docs with the standalone product, add the personal-data scan with host-path scrub, MIT licence, hooks and branch guard.

**Suggested stories.**
- `docs-reconciliation`: every MODIFY doc above, docs-check (B1.7); one story, not spread across slices.
- `personal-data-scan-and-scrub`: scan rules, scrub, pre-commit check, applying the scrub (B1.1 to B1.3, B1.8, B1.11).
- `branch-guard-and-hooks`: `guard.mjs`, `guard.yml`, hooks, template, contributing notes (B1.5, B1.9, B1.10).
- `workflow-lint-and-licence`: lint test, Dependabot, `LICENSE`, `.env.example` (B1.4, B1.6).

---

### Phase F2: Instance home, registry, receptionist store, `init` and `receptionist add|list`

**Slice F2.** Branch `feat/cardea-s0-f2-home-store`. **Depends on:** F1. **Goal:** one command creates an instance home, a registry, a first receptionist in its own SQLite file and an operator token; a second can be added; both are listed; re-running `init` changes nothing. `init` here is flag-driven; the F6 wizard wraps the same functions. **Closes:** R0.2 (all but default policy and removal), R0.3 creation, idempotence and secrets-not-flags bullets, R0.4 add and shared brand, R0.5 home-in-git-tree bullet.

**Concerns here.** `receptionist-scoping`: a handle opens only its own file, two receptionists with one brand each see only their own, a slug becomes a path only through a registry row. `easy-standalone-setup`: next command printed, every error names the fix. `generic-core`: tests use a temp `CARDEA_HOME`. `conservative-automation`: a failed migration blocks one receptionist and the others start. `standalone-and-pantheon-modes`: nothing Pantheon. `documentation`: README first-run section for `init`.

**Files (CREATE).**
- `apps/receptionist/src/home/resolve.ts` (`--home`, `CARDEA_HOME`, XDG data dir), `src/home/guards.ts` (realpath not inside this checkout or any git work tree, modes 0700 and 0600, `umask 077`), `src/home/token.ts` (256-bit CSPRNG, atomic 0600 write, never printed).
- `src/store/system-store.ts` (registry and migration runner only), `src/store/receptionist-store.ts` (handle per receptionist, lazy map), `src/store/slug.ts`, `src/store/migrate.ts` (forward-only, per receptionist, failure isolated), `src/store/migrations/registry/0001_registry.sql` (`receptionists`, `system_audit`, `schema_migrations`), `src/store/migrations/receptionist/0001_core.sql` (`profile`, `audit_log`, `schema_migrations`, `meta`).
- `src/log/audit.ts` (typed writer; kinds `receptionist_created`), `src/core/init.ts` (`initInstance`, `createReceptionist`), `src/cli/commands/{init,receptionist}.ts`, `src/cli/output.ts`.
- `scripts/copy-assets.mjs` (copies `.sql` into `dist/` during `build`), `scripts/smoke` (fresh clone of `HEAD` in a temp dir, `npm ci`, build, README commands, assert isolation, tear down).
- Tests under `apps/receptionist/test/{home,store,core,cli}/`. **MODIFY:** `src/store/sqlite.ts` (Promise-returning `Store`; WAL, `busy_timeout`, `foreign_keys=ON` on every connection), `src/cli/main.ts`, `scripts/verify` (adds smoke), `package.json` (`build` runs `copy-assets`), `README.md`.

**Interfaces.**

```ts
type Slug = string & { __brand: "Slug" };                         // [a-z0-9-]{1,32}, no leading hyphen, not reserved
parseSlug(input: string): { ok: true; slug: Slug } | { ok: false; reason: string }
resolveHome(opts: { flag?: string; env: NodeJS.ProcessEnv }): HomePath       // refuses unsafe homes
createReceptionist(home, input: { slug; brand; blurb }, faults?: FaultPoints): Promise<CreateResult>
```

Commands: `cardea init --yes --receptionist <slug> --brand <name> --blurb <text>`, `cardea receptionist add <slug> --yes --brand ... --blurb ...`, `cardea receptionist list` (slug, brand, state). No flag accepts a secret. Layout: `instance.db`, `secrets.env`, `receptionists/<slug>/{cardea.db, secrets.env, adapters/}`. Per-receptionist file: fixed `application_id`, `meta` with its own receptionist id checked on open. **Create order** (answers "what if `init` fails half-way", Part 7): build under `receptionists/.tmp-<slug>-<random>/`, migrate there, `rename` to `receptionists/<slug>/`, then insert the registry row and the `system_audit` row in one transaction; if the insert fails remove the renamed directory. A leftover `.tmp-*` directory is removed by the next run; a slug directory with valid `application_id` and `meta` but no row is adopted (row written, output says "recovered"); any other orphan is refused naming the path.

**Behaviours and tests.**
- B2.1 Given an empty home, when migrations run, then registry and receptionist databases exist and a second run changes nothing. [`store/migrate.test.ts` > "empty home migrates; re-run is a no-op"]
- B2.2 Given receptionists A and B, when records are read or written through A's handle, then no record of B is returned or changed, including by id. [`store/isolation.test.ts` > "A cannot read or write B by id"]
- B2.3 Given two receptionists with one brand name, when records are written to each, then each sees only its own. [`isolation.test.ts` > "shared brand, separate records"]
- B2.4 Given a migration failure for one receptionist, when the service loads them, then that one is blocked and the others start. [`migrate.test.ts` > "one failed migration blocks only that receptionist"]
- B2.5 Given any state change, when it commits, then an `audit_log` row records it with typed columns only and no secret or body, and creation also writes a `system_audit` row (opaque id, timestamp). [`core/audit.test.ts` > "typed rows only; creation in both audits"]
- B2.6 Given slug inputs `../x`, `a/b`, `..`, uppercase, unicode, NUL, a symlink and a reserved name, when they enter through the CLI or a registry read, then each is rejected and no path is built; a slug not in the registry is never turned into a path. [`store/slug.test.ts` > "attack inputs are rejected" (parameterised)]
- B2.7 Given a receptionist file with a wrong `application_id` or receptionist id, when opened, then the open fails. [`store/receptionist-store.test.ts` > "wrong-file guard"]
- B2.8 Given a home whose realpath is inside this checkout or any git work tree, when `init` runs, then it is refused. [`home/guards.test.ts` > "refuses a home inside a git work tree and through a symlink"]
- B2.9 Given a clean home, when `init` runs with a name, brand and blurb, then the home is 0700, files 0600, a 256-bit token exists in the install `secrets.env`, the output names what was created, the resolved home and one next command, and does not print the token. [`cli/init.test.ts` > "creates the instance and never prints the token"]
- B2.10 Given an existing home, when `init` runs again, then nothing is overwritten and it says what exists. [`cli/init.test.ts` > "second init changes nothing"]
- B2.11 Given a crash injected before the rename, after the rename and before the registry row, and at the registry insert, when `init` is re-run, then the first leaves nothing, the second is adopted, the third is rolled back, and `doctor` (F3) never sees a half-made receptionist. [`core/init-failure.test.ts` > three tests named for the fault points]
- B2.12 Given the CLI, then no flag accepts a secret. [`cli/no-secret-flags.test.ts` > "no command declares a secret-valued flag"]
- B2.13 Given a fresh clone, when the README commands run, then `init`, `receptionist add` and `receptionist list` work and isolation holds. [`scripts/smoke` (part of `verify`)]

**Demonstrate.**

```
export CARDEA_HOME="$(mktemp -d)"
cardea init --yes --receptionist studio --brand "Example Studio" --blurb "Design consulting."
cardea init --yes --receptionist studio --brand "Example Studio" --blurb "Design consulting."   # exists, changes nothing
cardea receptionist add personal --yes --brand "Example Studio" --blurb "Personal calendar."
cardea receptionist list                         # studio, personal: slug, brand, state
ls -l "$CARDEA_HOME" "$CARDEA_HOME/receptionists/studio"    # 0700 dirs, 0600 files
CARDEA_HOME=./inside-checkout cardea init --yes --receptionist x --brand B --blurb b   # refused
```

**Deferred.** `start` loading receptionists, `doctor`, `token show|rotate` (F3); settings, adapters (F4, F5); the interactive wizard (F6); `receptionist remove` and `backup` (E4); the default policy row (E2); `jobs` table (E2).

**Commit (squash message).** Add the instance home, registry and per-receptionist SQLite store with migrations, init and receptionist add and list.

**Suggested stories.** `receptionist-store-and-slug-guards` (B2.1 to B2.7, carries `security:plan-audit` scope per the vertical plan); `instance-home-and-token` (B2.8, B2.9); `init-and-receptionist-commands` (B2.9, B2.10, B2.12); `init-failure-recovery` (B2.11); `smoke-script` (B2.13).

---

### Phase F3: Start, status, auth, listeners, `doctor`, token and the Dockerfile

**Slice F3.** Branch `feat/cardea-s0-f3-service-container`. **Depends on:** F2. **Goal:** `start` loads every healthy receptionist; `/api/v1/status` lists them behind the operator token; the public listener exists but is off and empty; `doctor` names every blocking problem; the token can be shown and rotated; the same service runs from a container built by the repository's Dockerfile on a local machine, with no published port. **Closes:** R0.3 (doctor, start, Node check, token, port-in-use), R0.5 (zero receptionists healthy; loose modes blocking), R0.7 (all), R0.6 first bullet, R0.10 reduced (Dockerfile, `.dockerignore`, local run).

**Concerns here.** `trust-boundary` and `guest-leak-prevention`: operator and public listeners are separate Fastify instances, the public file imports no store, registry or adapter module, nothing is served. `receptionist-scoping`: one receptionist resolved at a time; `SystemStore` unreachable from `http/` and `adapters/`. `conservative-automation`: a blocked receptionist degrades alone. `easy-standalone-setup`: start and doctor errors name the fix; `start` prints "Not connected to any channel yet: this version cannot take calls" so a newcomer is not left wondering. `generic-core`: the image holds no `.env*`, `.git` or `.pHive`. `pr-and-release-process`: `container-check` joins `verify` and CI. `documentation`: README container section, `.env.example` notes.

**Files (CREATE).**
- `apps/receptionist/src/http/public.ts` (separate Fastify, off unless `CARDEA_PUBLIC_PORT`, serves nothing), `src/http/auth.ts` (bearer hook, constant-time compare), `src/http/routes/status.ts`, `src/core/doctor.ts` (checks), `src/cli/commands/{start,doctor,token}.ts`.
- `Dockerfile`, `.dockerignore`, `scripts/container-check`.
- `apps/receptionist/test/{http/{auth,listeners,status},core/doctor,boundary/store-imports,boundary/public-imports,container/dockerfile}.test.ts`.
- **MODIFY:** `src/core/main.ts` (loads receptionists from the registry per request; accepts `CARDEA_HOST=0.0.0.0`), `src/cli/main.ts` (`start` requires an initialized home), `src/home/token.ts` (`rotate`, header file), `src/log/audit.ts` (kinds `token_rotated`; `system_audit` public-listener row), `.github/workflows/ci.yml` (`CARDEA_REQUIRE_CONTAINER=1`), `.github/dependabot.yml` (add `docker` ecosystem), `scripts/verify` (adds `container-check`), `README.md` (container run, one container per volume), `.env.example`.

**Dockerfile requirements (the operator's list).**
- Base image `node:24-slim` pinned by the multi-arch index digest (`@sha256:...`) in both stages; the story records how the digest was obtained and Dependabot refreshes it.
- Multi-stage: a build stage runs `npm ci` and `npm run build`; the runtime stage copies only manifests and `dist/` and runs `npm ci --omit=dev`.
- Explicit numeric non-root user `USER 10001:10001`; `/data` is created and owned by that user in the image so a first-use named volume inherits the owner (a bind mount does not; the README says to use a named volume or `chown 10001`).
- Run with a read-only root and tmpfs `/tmp` (`--read-only --tmpfs /tmp`); `TMPDIR=/tmp`.
- `/data` is the instance home (`CARDEA_HOME=/data`) and a `VOLUME`.
- `HEALTHCHECK` uses the container's own node: `node -e "fetch('http://127.0.0.1:8752/health')..."`, exit code from the response; no curl or wget installed.
- `.dockerignore` excludes `.env*`, `.git`, `.pHive`, `node_modules`, `**/dist`, tests, docs and `.github`.
- `CARDEA_HOST=0.0.0.0` is set only in the image environment; the code default stays `127.0.0.1`. No port is published by default: no `EXPOSE`-driven publishing, no `-p` in any documented command; the check reaches the service from inside the container.
- `PATH` includes `/app/node_modules/.bin`, `ENTRYPOINT ["cardea"]`, `CMD ["start"]`, so `docker run IMAGE init ...` and `docker exec C cardea token show ...` work.
- One container per volume: documented, with `init` run as a separate `docker run --rm` against the same volume. The bind guard does not protect two containers (separate network namespaces); Part 8, decision 3.

**Interfaces.**

```ts
interface DoctorFinding { level: "ok" | "note" | "warn" | "fail"; message: string; fix?: string }
runDoctor(ctx: { home: HomePath; env: NodeJS.ProcessEnv }): Promise<DoctorFinding[]>   // exit non-zero if any fail
// GET /api/v1/status  (bearer)  ->  { receptionists: [{ slug, brand, state: "ready"|"blocked", reason? }] }
// public listener: createPublicServer(): FastifyInstance   // no routes; imports no store, registry or adapter
```

`doctor` checks: Node version; FTS5 (warning); `foreign_keys`; home writable and not in a git tree; modes of `.db`, `-wal`, `-shm`, `secrets.env` (loose is a blocking `fail`, never a warning); port free; orphan registry row and orphan directory; non-loopback bind (note: port must not be published to the internet); missing hooks (note). Absent optional items ("no LLM key", "no calendar") are notes. Commands: `cardea doctor [--json]`, `cardea start`, `cardea token show [--header-file <path>]`, `cardea token rotate`. Env: `CARDEA_PUBLIC_PORT` (unset by default).

**Behaviours and tests.**
- B3.1 Given a request to an operator route other than `/health` without the token, then 401. [`http/auth.test.ts` > "401 without the token"]
- B3.2 Given repeated failed authentication, then the log holds no token, compare is constant-time (helper test) and a bearer token is not accepted on a public route. [`auth.test.ts` > "failed auth is logged without the token"; "bearer is not accepted on the public listener"]
- B3.3 Given `/public/*` or `/webhooks/*` on the operator listener, then 404; operator routes on the public listener, then 404. [`listeners.test.ts` > "wrong listener returns 404"]
- B3.4 Given both listeners set to one port, when the service starts, then it refuses. [`listeners.test.ts` > "refuses one port for both"]
- B3.5 Given `CARDEA_PUBLIC_PORT`, when the service starts, then a `system_audit` row and a startup log line record it, and the public listener's source imports no store, registry or adapter module. [`listeners.test.ts` > "enabling the public listener is audited"; `boundary/public-imports.test.ts` > "public listener imports nothing it must not"]
- B3.6 Given `http/` and `adapters/`, then they cannot import `SystemStore`. [`boundary/store-imports.test.ts` > "http and adapters cannot reach SystemStore"]
- B3.7 Given nothing configured and the network off, when `start` runs, then it starts healthy; with no receptionists it reports zero. [`http/status.test.ts` > "starts healthy with nothing configured"]
- B3.8 Given an initialized home with two receptionists, when `start` runs, then it prints the URL and one line per receptionist and `/api/v1/status` lists both as ready. [`status.test.ts` > "lists every healthy receptionist"]
- B3.9 Given a service already on the port, when `start` runs again, then the bind fails and it refuses. [`listeners.test.ts` > "second start refuses on the bind"]
- B3.10 Given `doctor` cases (Node, FTS5, `foreign_keys`, home in checkout, loose modes on each file kind, port in use, orphan row, orphan directory), then each names the problem and the fix and blocking ones exit non-zero; optional absences are notes. [`core/doctor.test.ts` > one test per case]
- B3.11 Given `token rotate`, then the old token stops working and an audit row is written; given `token show --header-file`, then the file is 0600 and holds an `Authorization` header. [`cli/token.test.ts` > "rotate invalidates the old token"; "header file is 0600"]
- B3.12 Given the Dockerfile, when linted, then the base carries a digest, there is more than one `FROM`, the runtime stage runs `npm ci --omit=dev`, `USER` is numeric and not 0, a `HEALTHCHECK` uses node and fetch, and `.dockerignore` lists `.env*`, `.git`, `.pHive`. [`container/dockerfile.test.ts` > one test per rule; needs no engine]
- B3.13 Given a container engine, when `container-check` runs, then: the image builds; `init` runs against a named volume; `start` runs with `--read-only --tmpfs /tmp` and no `-p`; the healthcheck command succeeds from inside; `/api/v1/status` returns 401 without and 200 with the token from inside; the process uid is 10001 and `/data` files belong to it with modes held; `.env*`, `.git`, `.pHive` are absent from the image; the container and volume are removed. [`scripts/container-check`; fails in CI when no engine]
- B3.14 Given `start` with no channel adapters, then its output says calls are not available yet. [`cli/start.test.ts` > "start says no channel is connected yet"]

**Demonstrate.**

```
cardea doctor                                    # ok; notes "no LLM key", "no calendar"; non-zero on a bad mode
cardea token show --header-file "$CARDEA_HOME/auth.hdr"
cardea start &                                   # URL and one line per receptionist
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8752/api/v1/status       # 401
curl -s -H @"$CARDEA_HOME/auth.hdr" http://127.0.0.1:8752/api/v1/status            # studio, personal: ready
cardea start                                     # refuses: port in use
CARDEA_PUBLIC_PORT=8752 cardea start             # refuses: one port for both
chmod 644 "$CARDEA_HOME/secrets.env"; cardea doctor    # fails with the fix
docker build -t cardea:dev . && docker volume create cardea-data
docker run --rm -v cardea-data:/data cardea:dev init --yes --receptionist studio --brand "Example Studio" --blurb "Design consulting."
docker run -d --name cardea --read-only --tmpfs /tmp -v cardea-data:/data cardea:dev     # no -p
docker exec cardea cardea token show --header-file /tmp/auth.hdr
npm run container:check                          # all of the above, checked from inside, then torn down
```

**Deferred.** Adapters or settings in `doctor` or status (F4, F5); any public route, the receptionist-binding helper and the visitor-facing module (E2 first public route); read-only adapters and settings routes (UI epic); compose, hosting guide, image publishing (E2 hosting slice).

**Commit (squash message).** Run the service: start and status behind a bearer token, an empty public listener that is off, doctor and token commands, and a hardened Dockerfile with a local container check.

**Suggested stories.** `listeners-and-auth` (B3.1 to B3.6, carries `security:plan-audit` scope); `start-status-and-doctor` (B3.7 to B3.10, B3.14); `token-show-and-rotate` (B3.11); `dockerfile-and-container-check` (B3.12, B3.13, README, Dependabot, CI env).

---

### Phase F4: The adapter mechanism and the secrets capability

**Slice F4.** Branch `feat/cardea-s0-f4-adapter-mechanism`. **Depends on:** F3. **Gate:** `security:plan-audit` complete before merge. **Goal:** the mechanism exists in the engine and is visible in the application: ten capability ids, a descriptor, a scoped handle, a registry with build rules, a resolver, the secret key format, `secrets.local` as the first real adapter, adapter checks in `doctor`, and a reuse proof that imports nothing from `apps/`. **Closes:** R0.14 (registry rules, descriptor, `adapters list`, resolver, per-receptionist isolation, import graph, doctor), R0.6 bullets 2 and 3, R0.17 bullet 3.

**Concerns here.** `engine-boundary`: mechanism written against a generic `Scope`; no receptionist word in the engine. `trust-boundary`: secrets never in LLM context; the scope exposes no registry, resolver, other capability or scope. `receptionist-scoping`: per-scope instances and keys. `standalone-and-pantheon-modes`: `secrets.local` real and tested, nothing Pantheon. `conservative-automation`: `unavailable` instead of a throw. `easy-standalone-setup`: every adapter must have wizard steps and a `doctor` check or the registry refuses to build. `documentation`: first part of `docs/adapters.md`.

**Files (CREATE).**
- Engine: `packages/conversation/src/capabilities/{ids,descriptor,scope,secret-keys,registry,resolver}.ts`, `src/testing/{test-adapters,conformance}.ts` (secret-bearing adapter, failing adapter, a toy capability), `test/{registry,secret-scope,handle-exposure,resolver,reuse-proof}.test.ts`. **MODIFY** `src/index.ts`, `src/testing/index.ts`.
- Application: `src/capabilities.ts` (the five application ids and the combined ten), `src/adapters/secrets-local.ts`, `src/adapters/index.ts` (the static list), `src/core/scopes.ts` (builds a `Scope` per receptionist), `src/cli/commands/adapters.ts`, `test/adapters/{secrets-local,doctor-aggregation,adapters-cli}.test.ts`.
- `docs/adapters.md` (first part: capabilities, descriptor, scope, key format, trusted in-process code, no dynamic loading, boundary tests are lint not a sandbox). **MODIFY:** `src/core/doctor.ts` (adapter findings, install-default use), `src/core/main.ts`, `README.md`.

**Interfaces.**

```ts
interface AdapterDescriptor<C extends string> {
  id: `${C}.${string}`; capability: C; title: string; summary: string; firstParty: boolean; needsStorage?: boolean;
  lifecycle?: "singleton" | "session";  routes?: unknown;                  // reserved, no behaviour
  settingsVersion: number; settingsSchema: ZodObject<any>;                // strict
  secrets: { name: string; purpose: string; required: boolean; receptionistOnly?: boolean }[];
  wizardSteps: WizardStep[];  doctor(ctx: DoctorContext): Promise<DoctorFinding[]>;
  create(scope: Scope, settings: unknown): Promise<unknown>;
}
interface Scope { id: string; displayName: string; secrets: ScopedSecrets; dir: string; storage?: ScopeStorage }
createRegistry(opts: { capabilities: readonly string[]; adapters: readonly AdapterDescriptor<string>[] }): Registry   // throws naming the adapter
createResolver(opts: { registry; choose(scopeId, cap): { adapterId; settings; revision } | null; scopeFor(scopeId): Scope }): Resolver
// resolver.get(scopeId, cap): Promise<{ ok: true; instance } | { ok: false; reason: string }>   never throws
// secret key: `<scope-id>/<adapter-id>/<NAME>`; install default under scope `_install`
```

Commands: `cardea adapters list`, `adapters show <adapter-id>`, `adapters check <slug> <capability>`. `secrets` is install-wide and fixed to `secrets.local`; the choice is not stored.

**Behaviours and tests.**
- B4.1 Given the registry, when built with a wrong id prefix, a duplicate id, settings with no wizard steps, no `doctor`, `needsStorage` on a non-first-party adapter, or a spec using the reserved operator-token name, then each is rejected naming the adapter. [`registry.test.ts` > six tests, one per rule]
- B4.2 Given two test adapters, when one resolves the other's secret name, then it is refused; a name not in the adapter's own specs is refused; the operator-token name is refused. [`secret-scope.test.ts` > "adapter reads only its declared names"; "operator token name is reserved"]
- B4.3 Given a spec without `receptionistOnly`, when the receptionist has no own key, then the install default is read; with `receptionistOnly` it is never read; `doctor` lists every install-default use. [`secret-scope.test.ts` > "install default only when allowed"; `adapters-cli.test.ts` > "doctor lists install-default use"]
- B4.4 Given the scope and the `doctor` context, then they expose no registry, resolver, other capability or other scope, and a hostile adapter that tries to reach them fails (type test and runtime key check). [`handle-exposure.test.ts` > "scope and doctor context expose nothing else"; "hostile adapter cannot reach the registry"]
- B4.5 Given a resolver, then it creates once and reuses; a revision change rebuilds and disposes the old instance; a creation failure returns `unavailable` with a reason; two scopes get separate instances. [`resolver.test.ts` > four tests with those names]
- B4.6 Given a registry built inside the engine package for a toy capability with a non-receptionist scope, then it works while importing nothing from `apps/`. [`reuse-proof.test.ts` > "another product can build its own registry"]
- B4.7 Given `adapters list`, then ten capabilities appear, `secrets.local` is listed, and each other capability says "not available in this version". [`adapters-cli.test.ts` > "lists all ten capabilities"]
- B4.8 Given an adapter `doctor` that throws, when `doctor` runs, then it is a warning and the run completes; no adapter check uses the network. [`doctor-aggregation.test.ts` > "a throwing check becomes a warning"]
- B4.9 Given `secrets.local`, then it resolves from environment, `*_FILE` and 0600 files, refuses a loose-mode file, and no secret reaches a log, audit row or `adapters show` output. [`secrets-local.test.ts` > "never leaks a secret"; "refuses loose modes"]
- B4.10 Given `adapters check studio secrets`, then it runs the adapter's doctor plus a resolve, set and delete of a probe name through the resolver. [`adapters-cli.test.ts` > "check performs a probe round trip"]

**Demonstrate.**

```
cardea adapters list                             # ten capabilities; secrets.local; the rest "not available in this version"
cardea adapters show secrets.local               # schema, declared secrets, wizard steps, doctor
cardea adapters check studio secrets             # doctor findings and a probe round trip
cardea doctor                                    # now includes adapter findings and install-default use
npm test -w @cardea/conversation                 # mechanism, key format, scope isolation, reuse proof
```

**Deferred.** Settings, memory capability and any adapter but `secrets.local` (F5); contracts and adapters for `numbers`, `calls`, `stt`, `tts`, `llm`, `calendar`, `email` (E2) and `meetings` (E3). The `lifecycle` and `routes` fields stay types only.

**Commit (squash message).** Add the adapter mechanism to the conversation engine package and the secrets.local adapter in the application.

**Suggested stories.** `adapter-mechanism-and-secrets` (B4.1 to B4.6, the story the audit reviews, engine package only); `secrets-local-adapter` (B4.9); `adapters-cli-and-doctor` (B4.7, B4.8, B4.10); `adapters-doc-part-one`.

---

### Phase F5: Settings model, memory interface, built-in adapter and the swap proof

**Slice F5.** Branch `feat/cardea-s0-f5-settings-memory`. **Depends on:** F4. **Goal:** each receptionist records a type, a level, response rules and an adapter per capability; a person can show and change them; memory is served by `memory.builtin` persisted in the receptionist's own file; a swap between two memory adapters on a running service is proven; an F2 home is upgraded in place. **Closes:** R0.15 (all but the wizard-created `internal-call-centre` bullet), R0.8 (all), R0.14 swap bullet, R0.13 adapters-doc bullet, R0.4 different-adapters bullet.

**Concerns here.** `receptionist-scoping`: settings, `adapter_kv` and memory per file; swap on A leaves B unchanged. `trust-boundary` and `guest-leak-prevention`: the guarded public reader strict-parses `PublicEntry`, fails closed, is fetched per request. `conservative-automation`: `may_respond` false by default, confirmation to raise, unknown stored adapter blocks only that receptionist. `engine-boundary`: memory contract, `PublicEntry`, `memory.builtin` and the in-memory `ScopeStorage` live in the engine; SQLite-backed storage lives in the application. `standalone-and-pantheon-modes`: builtin is real. `documentation`: `docs/adapters.md` completed.

**Files (CREATE).**
- Engine: `src/memory/{contract,public-entry,public-reader,builtin}.ts`, `src/trust/no-tools.ts`, `src/testing/{memory-conformance,memory-test-adapter,storage}.ts`, `test/{memory-conformance,public-reader,no-tools}.test.ts`.
- Application: `src/settings/{schema,presets,service}.ts`, `src/store/storage.ts` (SQLite `ScopeStorage` over `adapter_kv`), `src/store/migrations/receptionist/0002_settings.sql` (`settings`, `adapter_kv`, `meta.settings_revision`), `src/cli/commands/settings.ts`, `test/{settings,store,swap}/*.test.ts`.
- **MODIFY:** `src/adapters/index.ts` (registers `memory.builtin`), `src/core/main.ts` (`choose` from settings; wraps the reader with `guardedPublicReader`), `src/core/init.ts` (seeds settings), `src/log/audit.ts` (`settings_changed`, `adapter_changed`), `src/cli/commands/adapters.ts` (`--capability`), `docs/adapters.md`, `scripts/smoke` (adds `settings show`), `README.md`.

**Interfaces.**

```ts
interface MemoryCapability { put(key: string, value: unknown, visibility?: "public" | "private"): Promise<void>;
                             get(key: string): Promise<unknown | undefined>; public(): PublicKnowledgeReader }   // unstable
guardedPublicReader(getMemory: () => Promise<MemoryCapability | undefined>): PublicKnowledgeReader   // per request, strict parse, fail closed
type NoToolsMarker = { readonly __noTools: true }     // epic 2's llm contract must take this for untrusted text
// settings document: { settings_version, type, level: "basic"|"responding", response_rules: { version, may_respond, ...unknown },
//                      adapters: Record<capabilityId, { id, settings } | null> }
```

Commands: `cardea settings show <slug> [--json]`, `settings set <slug> <key> <value> [--yes]`, `settings adapter <slug> <capability> <adapter-id|none> [--yes]`. Type presets (code data): `incoming-calls` (basic), `full` (responding), `internal-call-centre` (responding, memory asked and not defaulted).

**Behaviours and tests.**
- B5.1 Given a new receptionist, then `level`, `type` and rules come from its type, `may_respond` is false whatever the type, `memory` is `memory.builtin` and every other capability is `null`. [`settings/defaults.test.ts` > "defaults for a new receptionist"]
- B5.2 Given `settings set` with an unknown key, an adapter not in that capability, or settings the schema rejects, then it fails naming the problem and nothing changes. [`settings/validation.test.ts` > three tests]
- B5.3 Given a change raising `level` or setting `may_respond` true without confirmation, then it is refused. [`settings/confirmation.test.ts` > "raising level or may_respond needs confirmation"]
- B5.4 Given any settings change, then one `audit_log` row records the key, from and to values for level, `may_respond`, type and adapter ids and the actor (`cli` plus OS user), and no setting value or secret. [`settings/audit.test.ts` > "one typed row per change; no values"]
- B5.5 Given a CLI change while the service runs, then the next request for that receptionist sees it. [`swap/revision.test.ts` > "running service sees a CLI change"]
- B5.6 Given stored settings naming an unknown adapter, when the service starts, then only that receptionist is blocked. [`settings/blocked.test.ts` > "unknown adapter blocks only that receptionist"]
- B5.7 Given `response_rules` with an unknown key, then it is preserved and carries its own version. [`settings/response-rules.test.ts` > "unknown keys survive a round trip"]
- B5.8 Given `settings show`, then it prints every setting and the adapter per capability and no secret. [`settings/show.test.ts` > "prints no secret"]
- B5.9 Given a home created by the F2 build, when F5 starts, then migration 0002 upgrades it in place and a re-run changes nothing. [`store/migration-0002.test.ts` > "upgrades an F2 home"]
- B5.10 Given both memory adapters, when the conformance suite runs, then each passes: default private; A never reads B; the public reader returns only `PublicEntry`; an injection-string value changes no output field; tampered or missing visibility is private. [`memory-conformance.test.ts` > "memory.builtin passes"; "test adapter passes"]
- B5.11 Given a swap, then put under builtin, swap to the test adapter, put, swap back leaves each side's data untouched; receptionist B is unchanged when A swaps. [`swap/swap.test.ts` > "swap leaves both sides' data untouched"; "neighbour unchanged"]
- B5.12 Given a swap during an in-flight reader call, then nothing is served from the disposed adapter; a failed or unavailable adapter yields an empty reader and never the old adapter; a hostile adapter's extra field is stripped; the visitor path fetches the reader per request. [`swap/in-flight.test.ts`; `public-reader.test.ts` > "fails closed"; "strips extra fields"; "never holds a reader from startup"]
- B5.13 Given the documentation, then it states the no-tools invariant and the engine exports the marker type. [`no-tools.test.ts` > "marker type exported"; docs-check]

**Demonstrate.**

```
cardea settings show studio                      # type, level, response rules, adapter per capability
cardea settings set studio level responding      # asks for confirmation; --yes to skip
cardea settings set studio level nonsense        # fails, names allowed values, nothing changes
cardea adapters list --capability memory         # memory.builtin
cardea adapters check studio memory              # doctor ok, self-test put/get/public
npm test -- swap                                 # swap on a running service, in-flight call, hostile adapter, tampered visibility
```

**Deferred.** The wizard (F6); `memory.file` and every other shipped memory adapter, the knowledge graph, FTS index, ingest, deletion by person (E4); the engine's memory needs (E2); sync between memory systems (later adapter).

**Commit (squash message).** Add per-receptionist settings and the memory interface with its built-in adapter, and prove adapter swapping with a test adapter.

**Suggested stories.** `settings-model-and-commands` (B5.1 to B5.9); `memory-interface-and-builtin` (B5.10, B5.13); `guarded-reader-and-swap` (B5.11, B5.12, carries `security:impl-audit`); `adapters-doc-complete`.

---

### Phase F6: Wizard framework, `receptionist add` through the wizard and the extension proof

**Slice F6.** Branch `feat/cardea-s0-f6-wizard`. **Depends on:** F5. **Goal:** `init` and `receptionist add` are a wizard (three questions, Enter through the rest, or an answers file); adapters contribute their own steps; `settings wizard` reconfigures one capability; a test proves a reserved capability becomes setup-able by adding an adapter and nothing else. **Closes:** R0.16 (all), R0.3 simplest-path bullet, R0.15 `internal-call-centre` bullet, R0.4 remaining bullets, R0.17 bullet 4.

**Concerns here.** `easy-standalone-setup` (the main one): three answers, a timed read-through, README rewritten around the wizard. `trust-boundary`: secret fields go only to `secrets`, never into settings, answers files, logs or audit; answers accept `*_FILE` only. `receptionist-scoping`: add is live without restart; two then six receptionists with different adapters stay separate. `engine-boundary`: step and field types stay in the engine; plan builder, runner and apply are the application's. `generic-core`: `answers.example.yaml` has placeholders only. `documentation`: README, contributor note on shell history.

**Files (CREATE).**
- `apps/receptionist/src/wizard/{plan,runner,answers,apply}.ts`, `src/wizard/steps/core.ts` (identity, type, review, apply, verify), `src/cli/prompt.ts` (`node:readline/promises`, no echo for secrets), `answers.example.yaml` (repo root).
- Tests: `test/wizard/{plan,runner,answers,apply,rollback,simplest-path,isolation}.test.ts`, `test/wizard/extension.test.ts`, `test/wizard/no-capability-ids.test.ts` (grep test), `test/support/numbers-test-adapter.ts`.
- **MODIFY:** `src/cli/commands/{init,receptionist,settings}.ts` (flags map to answers; `settings wizard <slug> [capability]`), `src/core/init.ts`, `docs/adapters.md` (worked example uses the engine test adapter), `docs/contributing.md` (timed read-through procedure), `scripts/smoke` (README commands use the scripted wizard), `README.md` (first run rewritten around the wizard).

**Interfaces.**

```ts
interface WizardStep { id: string; title: string; help?: string; fields: WizardField[]; when?(answers: Answers): boolean; check?(answers: Answers): string | undefined }
interface WizardField { key: string; kind: "text" | "choice" | "boolean" | "number" | "secret"; label: string; help?: string; default?: unknown; schema: ZodTypeAny }
buildWizardPlan(registry: Registry, preset: TypePreset, answers: Answers): { next: WizardStep | null; unavailable: string[] }   // pure, JSON-serialisable
applyWizard(ctx, answers): Promise<ApplyResult>     // one transaction (profile, settings, audit), then secrets; rollback on failure
```

Plan order: identity (slug, brand, blurb), type, one adapter choice per capability the type asks about that has an adapter, the chosen adapters' steps filtered by `when`, review, apply, verify. A capability with no adapter is one line, "not available in this version", and skipped. Front ends: interactive, `--answers <file>`, `--yes`. An answers file rejects an inline value for a secret field and accepts only a `*_FILE` reference, and runs the token-shaped-value check.

**Behaviours and tests.**
- B6.1 Given the wizard, when it builds its plan, then the order is identity, type, adapter choices, adapter steps, review, verify; a capability with no adapter is listed unavailable and skipped; `when` filters; the plan is JSON-serialisable. [`plan.test.ts` > "step order", "unavailable capability is skipped", "when filters", "plan is serialisable"]
- B6.2 Given `--answers` or `--yes`, then nothing is asked on a terminal and the same validation applies; no CLI flag accepts a secret. [`runner.test.ts` > "scripted run asks nothing"; `no-secret-flags.test.ts`]
- B6.3 Given a `secret` field, when answered, then the value is read without echo, stored through `secrets` and appears in no settings row, answers file, log or audit row. [`apply.test.ts` > "secret reaches only the secrets adapter"]
- B6.4 Given an answers file with a missing required field, an inline secret or a token-shaped value, then it is rejected naming the field. [`answers.test.ts` > three tests]
- B6.5 Given a failure injected at apply, and a secret-write failure after the database commit, then nothing remains (no receptionist, no partial secrets) and the message names the step. [`rollback.test.ts` > "apply failure leaves nothing"; "secret-write failure after commit leaves nothing"]
- B6.6 Given the simplest path (name, brand, blurb, defaults), then a working receptionist exists with the built-in memory only, and `doctor` then `start` succeed. [`simplest-path.test.ts` > "three answers give a startable receptionist"]
- B6.7 Given type `internal-call-centre`, then the plan requires a memory choice and has no default. [`plan.test.ts` > "internal-call-centre asks for memory with no default"]
- B6.8 Given `settings wizard studio memory`, then only the memory steps run, other settings are unchanged and the result is audited. [`apply.test.ts` > "single-capability wizard touches only that capability"]
- B6.9 **Extension.** Given a test-only adapter of `numbers` (settings schema, a secret field, a conditional step, a `doctor` check) registered in a test registry only, when the wizard runs with scripted answers, then its steps are in the plan, its settings and secret are stored through `secrets.local` and nowhere else, `settings show` and `doctor` report it, and no change was made to wizard, settings, CLI or HTTP code. [`extension.test.ts` > "numbers adapter is set up by adding an adapter alone"]
- B6.10 Given every file under `src/wizard`, `src/settings`, `src/cli` and `src/http`, then none names a capability id except through the id list and the preset table. [`no-capability-ids.test.ts` > "no hard-coded capability ids"; must fail if one is planted]
- B6.11 Given two and then six receptionists with different types and adapters, then there is no cross-read or cross-write by id, and `add` is live in a running service without a restart. [`isolation.test.ts` > "six receptionists stay separate"; "add is live"]
- B6.12 Given a person who did not write the README and a fresh clone, then they reach a running receptionist; the time and any stumble are recorded in the PR. [manual, once; Part 8, decision 2]

**Demonstrate.**

```
export CARDEA_HOME="$(mktemp -d)"
cardea init                                      # interactive: identity, type, memory adapter, review
printf 'studio\nExample Studio\nDesign consulting.\n\n\n\n\n' | cardea init     # scripted, every default accepted
cardea init --answers ./answers.example.yaml     # non-interactive; same validation
cardea receptionist add personal                 # choose type internal-call-centre; memory is required
cardea receptionist list                         # slug, brand, type, level, memory adapter, state
cardea settings wizard studio memory             # only the memory steps
cardea doctor && cardea start
npm test -- wizard-extension                     # the numbers test adapter contributes a step
```

**Deferred.** A graphical front end (UI epic); setup steps for any real `numbers`, `calls`, `llm`, `stt`, `tts`, `calendar` or `email` adapter (E2).

**Commit (squash message).** Add the wizard framework: setup assembled from adapter-contributed steps, with interactive and scripted front ends and a test that a new capability is added by an adapter alone.

**Suggested stories.** `wizard-plan-and-runner` (B6.1, B6.2, B6.7); `wizard-apply-and-rollback` (B6.3, B6.5, B6.6, B6.8, carries `security:impl-audit`); `answers-file` (B6.4); `numbers-extension-proof` (B6.9, B6.10); `isolation-and-first-run-readthrough` (B6.11, B6.12, README).

---

### Phase F7: Release dry run, handoff and definition of done

**Slice F7.** Branch `feat/cardea-s0-f7-handoff`; may fold into the F6 PR if under about 300 changed lines. **Depends on:** F6. **Goal:** the release path can be exercised without releasing; the next epic has a written handoff; the source layout is recorded. **Closes:** R0.11 pack and version bullets, R0.1 version, R0.13 final check.

**Concerns here.** `pr-and-release-process`: the dry run cannot write (`contents: read` only). `generic-core`: tarballs hold no `.pHive`, tests, scripts or `.env*`. `documentation`: `docs/handoff-epic-2.md`, `.pHive/CONTEXT.md` source layout, a last read of `docs/adapters.md` and the README against the code.

**Files (CREATE).** `.github/workflows/release-dry-run.yml` (`workflow_dispatch` only; runs `verify`, `npm pack` both packages, checks contents, uploads a short-lived artifact), `test/scripts/pack.test.ts`, `docs/handoff-epic-2.md` (what E2 can rely on and must not assume, the E2 outline, the open tarball question). **MODIFY:** `packages/conversation/package.json` and `apps/receptionist/package.json` (`files` allowlists: `dist/`, `package.json`, `LICENSE`, `README.md`), `test/workflows/lint.test.ts` (covers the new workflow), `.pHive/CONTEXT.md` (source layout), `docs/contributing.md` (fresh-clone walkthrough in the manual checks).

**Behaviours and tests.**
- B7.1 Given each tarball, then its file list equals the allowlist and holds no `.pHive`, `test`, `scripts` or `.env*`. [`pack.test.ts` > "tarball contents equal the allowlist"]
- B7.2 Given the dry-run workflow, then it is `workflow_dispatch` only, has `contents: read` and no `contents: write`, and uses SHA-pinned actions. [`lint.test.ts` > "dry-run cannot write"]
- B7.3 Given the dry-run job run once by hand on the branch, then it succeeds and the artifact lists the allowed files. [manual evidence in the PR]
- B7.4 Given the version in all package files, then it is `0.1.0-dev.0` and `GET /health` reports it. [`http/health.test.ts` already; plus `pack.test.ts` > "version is a -dev pre-release"]
- B7.5 Given the definition of done above, then every item is checked in the PR description.

**Demonstrate.**

```
gh workflow run release-dry-run.yml --ref feat/cardea-s0-f7-handoff    # succeeds; artifact: dist/, package.json, LICENSE, README only
npm pack --dry-run -w @cardea/conversation -w @cardea/receptionist
npm test -- pack workflows
npm run verify
```

**Deferred.** `release.yml`, `scripts/release-gate`, tag, GitHub release, `0.1.0`, SECURITY.md, history scan, compose and image publishing, the `dev` to `main` PR (all E2's hosting and first-release slices). Open for E2: how a tarball install resolves the workspace dependency between the two packages (bundle or install both).

**Commit (squash message).** Add the release dry-run job, pack-contents check and the handoff for the conversation-engine epic.

**Suggested stories.** `release-dry-run-and-pack-check` (B7.1 to B7.4); `handoff-and-definition-of-done` (B7.5, `docs/handoff-epic-2.md`, `.pHive/CONTEXT.md`).

## Part 3: Verification Plan

**Per-phase verification.** Every phase runs `npm run verify` locally and in CI. Tests are vitest with temp-directory SQLite and no network; the three network-touching steps are `npm ci`, `npm audit --omit=dev` and `container-check`.

```
F0  Automated: boundary, secret, health, node-version, sqlite, redact (vitest); verify; CI draft PR.   Manual: older-Node run once.
    Tools: vitest, tsc -b, Biome.   Platforms: Node 24.15+ on Linux (dev host, CI image).
F1  Automated: scan, scrub, guard (stubbed gh), workflow lint, docs-check, hook script tests.   Manual: read of the .pHive diff; one throwaway push to dev and the guard issue.
F2  Automated: isolation, slug attacks, wrong-file guard, migrations, crash injection, no-secret-flags; smoke.   Manual: modes with `ls -l`.
F3  Automated: Fastify inject for auth and listeners, doctor cases, token, store-import boundaries, Dockerfile lint.   Container: container-check (engine + network).   Manual: the demonstration commands once on a laptop.
F4  Automated: registry rules, secret scoping, handle exposure, resolver, reuse proof, doctor aggregation.   Gate: security:plan-audit complete.
F5  Automated: settings, migration 0002, memory conformance (two adapters), guarded reader, swap, in-flight, hostile adapter.   Post: security:impl-audit.
F6  Automated: plan, runner, answers, apply, rollback, extension, grep test, isolation at six receptionists.   Manual: timed fresh-clone read-through by a person who did not write the README.   Post: security:impl-audit.
F7  Automated: pack contents, workflow lint.   Manual: the dry-run job once; the definition-of-done checklist.
```

No `<figure>` slots: there is no UI in this epic and no wireframe exists.

**Coverage matrix (PRD requirement to test).**

| Requirement | Test type | Tool | Phase |
|---|---|---|---|
| R0.1 health, bind, no-network tests | unit, integration | vitest | F0 |
| R0.2 store, isolation, audit, slug, wrong-file | integration | vitest | F2 |
| R0.3 init, doctor, start, token, Node check | integration, smoke | vitest, `scripts/smoke` | F0 to F3, F6 |
| R0.4 add, shared brand, different adapters | integration | vitest | F2, F5, F6 |
| R0.5 secrets, home guard, loose modes, answers | unit, integration | vitest | F2, F3, F6 |
| R0.6 Secret, scope handle, no-tools marker | unit, type test | vitest | F0, F4, F5 |
| R0.7 listeners, 401, 404, one port, audit | integration | Fastify inject | F3 |
| R0.8 memory visibility, reader, conformance | conformance, integration | vitest | F5 |
| R0.9 redaction, strict scan | unit, whole-tree | vitest, `scripts/scan.mjs` | F0, F1 |
| R0.10 (reduced) Dockerfile, `.dockerignore`, local run | lint, container | vitest, `container-check` | F3 |
| R0.11 CI, guard, dry run, version | workflow lint, stubbed gh, pack | vitest, Actions | F0, F1, F7 |
| R0.12 licence, shipping decision | docs-check, scan | vitest | F1 |
| R0.13 docs reconciliation | docs-check, manual | grep, review | F1, F5, F7 |
| R0.14 adapter mechanism | unit, reuse proof | vitest | F4, F5 |
| R0.15 settings | unit, integration | vitest | F5, F6 |
| R0.16 wizard, extension | unit, integration | vitest | F6 |
| R0.17 package boundary | boundary, reuse, extension | vitest | F0, F4, F6 |

**Security review items and where each is tested.**

| Review item | Test | Phase |
|---|---|---|
| Secret keys namespaced; undeclared names refused; two adapters cannot read each other | `secret-scope.test.ts` | F4 |
| Operator-token name reserved | `registry.test.ts`, `secret-scope.test.ts` | F4 |
| Scope and doctor context expose no registry, resolver or other scope | `handle-exposure.test.ts` | F4 |
| Reader strict-parsed, fetched per request, fail closed, hostile adapter | `public-reader.test.ts`, `in-flight.test.ts` | F5 |
| `may_respond` false by default; raising level needs confirmation; audit from and to | `confirmation.test.ts`, `audit.test.ts` | F5 |
| Answers files reject inline secrets; secret-write rollback | `answers.test.ts`, `rollback.test.ts` | F6 |
| Public listener enabling is audited; it imports no store, registry or adapter | `listeners.test.ts`, `public-imports.test.ts` | F3 |
| Guard uses `env`, minimal permissions, stubbed `gh`; workflow lint | `guard.test.ts`, `lint.test.ts` | F1 |
| No CLI flag accepts a secret | `no-secret-flags.test.ts` | F2, F6 |
| Container: numeric user, read-only root, no published port, `.dockerignore` | `dockerfile.test.ts`, `container-check` | F3 |

**What is not verified, and why.** No Pantheon service, real LLM, voice, phone, calendar or email provider (none exists here). No load testing (a handful of calls a day per receptionist, E2 owns latency). The public listener is verified only as "off, empty, 404". The container is verified on one engine on the dev host and one in CI; Windows and macOS hosts are not verified. `node:sqlite` behaviour on Node 28 is not verified (DEP0210 is research-brief item 13, unverified). Encryption at rest is not provided and not tested; the docs say so. The user can push back on any of these.

## Part 3b: Cross-Cutting Concerns

**Error handling.** Errors are values at boundaries: the resolver returns `unavailable` with a reason and never throws; an adapter `doctor` that throws becomes a warning; a blocked receptionist is reported and the rest start. Every CLI error names the missing setting or the fix and exits non-zero; `doctor --json` is the machine form. Secrets and bodies pass `redact()` before any log, `last_error` or audit write.

**Migration.** Forward-only SQL migrations per file, tracked in `schema_migrations`. F2 creates the first registry and receptionist migrations; F5's `0002_settings.sql` is the first forward migration on an existing file and has an upgrade test from an F2-built home. A failed migration blocks that receptionist only. `settings_version` and each adapter's `settingsVersion` are numbers now; their migration hooks are cut and arrive when a caller needs them.

**Rollback.** There is no production to roll back in this epic, so the plan is repository-level. A slice is one squash commit on `dev`; reverting it reverts the slice. The wizard's apply is transactional with secret clean-up (F6). `init` uses create-then-rename and adoption on re-run (F2). Removing a receptionist is by hand and documented as not secure erase (E4 builds `remove`).

**Performance.** Not a concern at this scale (one operator, about six receptionists, a handful of calls a day each). The Promise-returning `Store` does not make calls non-blocking; it keeps a worker-thread move possible. Real stalls would come from FTS rebuilds, imports, VACUUM and backups (E4). The resolver caches by revision and reads one row per call. `verify` runtime is the one cost to watch (container build adds minutes); CI caches the npm cache and the base image layer.

**Documentation impact.** README (quickstart F0, first run F2, container F3, wizard F6); KICKOFF.md, CLAUDE.md, `docs/deep-dive/01` and `03`, `.pHive/CONTEXT.md`, project profile and team config (F1); `docs/adapters.md` (F4, F5, F6 worked example); `docs/contributing.md` (F1, F6, F7); `docs/handoff-epic-2.md` (F7); `.env.example` (F1, F3). Stale at this outline's writing and to be amended before P0 opens: PRD S0 intro and R0.10, design-discussion sections 1, 3 and 9.11, which still say the Dockerfile moved to E2.

**Security.** New surfaces and where each is tested: slug to path (F2 attack inputs, containment, wrong-file guard); bearer token and listener separation (F3); the container (F3: numeric user, read-only root, no published port, `.dockerignore`, digest pin); adapter secrets and the scoped handle (F4, audited); the guarded public reader and swap (F5); answers files and secret write rollback (F6); workflows (F1 lint, F7 dry run read-only); personal data (F1 scan, scrub, pre-commit). Stated plainly in the docs: 0600 files protect against other local users only; nothing is encrypted at rest; environment variables show in `/proc` and `docker inspect`; adapters are trusted in-process code; import tests are lint, not a sandbox; the pre-push hook is bypassable and the guard only detects (D14 interim).

## Part 4: File Change Manifest

Every CREATE file is listed with its purpose in its phase's Files list in Part 2; this part lists every MODIFY, DELETE and UNCHANGED-but-affected path, plus a count by directory so a story author can check nothing was missed.

```
CREATE (count by location; details in Part 2):
  root tooling and config ........ 10   package.json, package-lock.json, .npmrc, tsconfig.base.json, tsconfig.json, biome.json,
                                         vitest.workspace.ts, LICENSE, .env.example, answers.example.yaml
  .github/ ........................ 6    workflows ci, guard, release-dry-run; dependabot.yml; pull_request_template.md
  scripts/ ........................ 13   verify, scan.mjs, scan-rules.mjs, scrub-host-paths.mjs, docs-check.mjs, guard.mjs, smoke,
                                         container-check, copy-assets.mjs, hooks/pre-push, hooks/pre-commit
  Dockerfile, .dockerignore ....... 2
  docs/ ........................... 3    adapters.md, contributing.md, handoff-epic-2.md
  packages/conversation/ .......... about 36  src (secret, capabilities x6, memory x4, trust x1, testing x6, index x2), tests x12, manifests x2
  apps/receptionist/ .............. about 85  src (cli, core, home, store, log, http, adapters, settings, wizard), SQL x3, tests, manifests x2
  test/ (root) .................... about 10  workflows lint, scripts tests, fixtures

MODIFY:
  README.md ....................... quickstart (F0), first run (F2), container run (F3), wizard first run (F6)
  KICKOFF.md ...................... order per D20 to D23; tack-on checklist marked deferred (F1)
  CLAUDE.md ....................... Pantheon wording (F1); scrubbed host paths
  docs/deep-dive/01-architecture-and-contracts.md ... brand_id, Postgres-ready, shared domain reputation, adapter section (F1)
  docs/deep-dive/03-oss-voice-telephony-and-cost-model.md ... hosted multi-tenant read as the wrapper product (F1)
  docs/deep-dive/02-decisions-and-open-questions.md ... none planned; the Dockerfile statement in D13 already stands
  .pHive/CONTEXT.md ............... rollout mode per receptionist, package layout (F1), source layout (F7)
  .pHive/project-profile.yaml, .pHive/teams/cardea-team.yaml ... build, lint, test commands; source domains (F1)
  hive.config.yaml ................ only if stale (F1)
  .pHive/** ....................... host-path scrub (F1)
  .pHive/planning/prd.md, .pHive/epics/cardea-s0-foundation/docs/design-discussion.md ... Dockerfile statements (P0, decision 6)
  .gitignore ...................... coverage, tsbuildinfo (F0); keep `.env.*` and `!.env.example`
  .github/workflows/ci.yml ........ container requirement (F3); .github/dependabot.yml docker ecosystem (F3)
  scripts/verify .................. adds scan and docs-check (F1), smoke (F2), container-check (F3)
  package.json (root and both) .... scripts, build copy-assets (F2), files allowlists (F7)

DELETE: none. The repository has docs only; nothing is replaced.

UNCHANGED but affected (re-run or re-read when the listed file changes):
  docs/deep-dive/00-preface.md .... product behaviour that E2 and later epics implement; read-only reference
  .pHive/cross-cutting-concerns.yaml ... the concerns applied per phase; not edited
  .pHive/planning/{discovery,product-brief,architecture}.* ... planning inputs; not edited
```

## Part 5: Risk Registry

| # | Risk | Severity | Likelihood | Mitigation | Owner |
|---|------|----------|------------|------------|-------|
| 1 | Descriptor, scope or secret key shape is wrong and E2's adapters force a rewrite of the mechanism | high | med | Test-only adapters exercise every descriptor field before it is frozen; reserved `lifecycle` and `routes` as types; `security:plan-audit` before F4 merges; reuse proof; the E2 `calls` adapter is the real test | F4 architect, security-reviewer |
| 2 | "Add a phone number by adding an adapter" is overclaimed: `calls` needs route mounting, a binding helper, session lifecycle and media | high | high | State the claim as "numbers by adapter alone; calls needs engine and core work" (Part 7); extension test covers `numbers` only; handoff names the core work E2 must do | F6 tester, F7 writer |
| 3 | GitHub Actions unavailable or no minutes on this account | high | med | F0 draft PR proves it first; work stops for the operator; local `verify` stays the gate meanwhile | F0 backend-developer |
| 4 | D11 is a convention, not a control: a direct push to `dev` or `main` is possible | high | med | Guard detects and opens an issue; pre-push hook; small PRs make a direct push visible; operator accepted the interim (D14) | F1 devops, operator |
| 5 | Secret scoping or the guarded reader has a hole (adapter reads another's secret, a disposed adapter keeps serving, extra field leaks) | high | low | Key format and declared-names rule tested with two hostile adapters; reader fetched per request and strict-parsed; both audited | F4, F5 security-reviewer |
| 6 | Container check differs by engine: this host's `docker` is podman emulation (HEALTHCHECK metadata, volume ownership, uid mapping), CI uses Docker | med | high | Run the healthcheck command itself through `exec` rather than trust image metadata; create `/data` owned by the user in the image; check ownership from inside; run once on both engines | F3 backend-developer |
| 7 | Scope growth: eight slices before any call is taken | med | med | Every item passed the "E2 needs it or safety needs it" test; F7 may fold into F6; droppables named in Part 7 | tpm |
| 8 | The scrub misses or breaks a file, or Hive writes new host paths later | med | med | Strict scan with no allowlist in CI; pre-commit check; human read of the diff; scrub is idempotent and has `--check` | F1 devops |
| 9 | `node:sqlite` moves (stability label, Node 28 rename) | med | med | One adapter file; CI asserts `sqlite_version()` and FTS5 on the CI Node; engines floor 24.15 | F0 architect |
| 10 | First-run friction: more than three answers, or silence after `start` leaves a newcomer thinking it is broken | med | med | Simplest-path test; `start` says no channel is connected yet; timed read-through by someone who did not write the README | F6 technical-writer |
| 11 | Half-failed `init` leaves a receptionist half made | med | med | Create-then-rename, registry row last, adoption on re-run, injected-crash tests | F2 backend-developer |
| 12 | Two containers on one volume start two services (no shared bind) | med | low | One container per volume documented in README and the Dockerfile comments; decision 3 offers a lock | F3 architect |
| 13 | The engine boundary erodes once the turn loop exists (globals, streams, timers) | med | med | Boundary test scans specifiers and ambient globals; allowlist widens only by a reviewed change in the same PR | F0 architect; E2 |
| 14 | `verify` becomes slow or flaky (container build, network steps) | low | med | Container check isolated and skippable locally; CI caches; no network in vitest | F3 tester |
| 15 | Unverified tool versions (Biome, vitest, Fastify 5 minor, action SHAs) | low | med | Pin from `npm view` and `gh api` at install time; Dependabot for actions and the Docker base | F0 backend-developer |
| 16 | A tarball install cannot resolve the workspace dependency | low | med | Dry run packs both; open question recorded for E2 | F7 |

**Detailed mitigation for the high-severity risks.**

Risk 1 (mechanism shape). The mechanism is the one thing E2 builds directly on, and the first real stress on it comes after this epic ends, so the plan front-loads proof rather than hoping. Every descriptor field must be used by a test-only adapter before it is frozen: a secret-bearing adapter proves `secrets`, `settingsSchema` and `doctor`; a failing adapter proves `unavailable` and `dispose`; a toy capability with a non-receptionist scope proves the engine owns the mechanism; the memory conformance suite and the `numbers` extension test prove the contributions to the wizard and settings. The `lifecycle` and `routes` slots are reserved as types because a live inbound call is the one lifecycle that does not fit create-once-per-receptionist, and adding a slot later would be a breaking change. The security plan audit looks at descriptor, scope, key format and resolver before F4 merges. F4 and F5 may still change the descriptor; if they do, the design discussion sections 9.4 and 9.11 are amended in the same PR and later phases' plans are updated, not finished ones.

Risk 2 (overclaim). The honest scope of the property is narrower than "adapters only". A `numbers` adapter is setup-time: it searches, buys and binds, and the wizard, settings, doctor and CLI already carry it. A `calls` adapter is runtime: it needs an inbound webhook, a per-call session, media in and out and a receptionist binding rule, and none of those exist here. The foundation reserves the slot (`lifecycle`, `routes`), keeps the public listener off and empty, and writes the rule that the core mounts adapter routes. The handoff states plainly what E2 must still build in the core: the first public route, the receptionist-binding helper, the visitor-facing module and its import boundary, and the composition of `calls`, `stt`, `tts`, `llm` and `memory` above the adapters. Nothing in the registry, settings, wizard, doctor or CLI should need to change, and the extension test is what would catch it if they did.

Risk 3 (Actions). F0 includes a draft PR whose only purpose is to show `ci` green. If it cannot run, the epic stops at F0 for the operator's decision: pay, make the repository public, or accept local-only gating with the guard unproven. The local `verify` is complete and unchanged either way, so no work is lost.

Risk 4 (D11 interim). The guard is detection, and detection after the fact is weaker than a block. What the plan adds: the guard checks the PR head SHA had a green `ci`, so a squash of an unreviewed branch is caught too; PRs are small, so a direct push stands out in the history; every slice is a squash commit with a recognisable message; the operator is the only merger. The operator accepted the interim until the repository is public (D14); the docs say the hook is bypassable and the guard cannot block.

Risk 5 (secret and reader holes). Secret scoping is tested adversarially, not by a happy path: two adapters, one reads the other's name; a spec asks for the operator token name; an adapter asks for a name it never declared; an install default is read where `receptionistOnly` forbids it. The reader is wrapped by the engine's `guardedPublicReader`, so every consumer gets the same strict parse, and the tests cover a swap during an in-flight call, a hostile adapter, a failed adapter and tampered visibility. `security:plan-audit` gates F4 and `security:impl-audit` runs after F5 and F6.

## Part 6: Dependency Map

```mermaid
graph TD
accTitle: Dependency Map
accDescr: Internal dependencies between planning PR P0 and slices F0 to F7, and the external dependencies each slice needs
  P0[P0 planning PR] --> F0[F0 workspaces, boundary, skeleton, CI]
  F0 --> F1[F1 guards, scan, scrub, licence, docs]
  F1 --> F2[F2 home, registry, store, init, add, list]
  F2 --> F3[F3 start, auth, listeners, doctor, token, Dockerfile]
  F3 --> F4[F4 adapter mechanism and secrets]
  F4 --> F5[F5 settings, memory, swap proof]
  F5 --> F6[F6 wizard and extension proof]
  F6 --> F7[F7 dry run and handoff]
  AUD[security plan-audit] -.gate.-> F4
  ACT[GitHub Actions on this account] -.proof.-> F0
  CE[container engine and network] -.needed by.-> F3
  NODE[Node 24.15+ with node:sqlite] --> F0
```

**Internal dependencies.** F1 follows F0 because the scan should exist before the store has much to scan; F1 may swap after F2 only if its docs diff is large. F2 needs the `Store`, redaction and `Secret` from F0. F3 needs the registry and token from F2. F4 needs a running service (F3) so the mechanism is exercised through it. F5 needs F4's descriptor, scope and resolver. F6 needs F5's settings and the descriptor's wizard steps. F7 needs all of them. F4 may split into mechanism and `secrets.local` if the audit runs long; F6 may split into framework and `settings wizard`.

**External dependencies.** Node 24.15 or newer with `node:sqlite` (stability label unverified; contained in one file). `zod` (engine's only dependency), `fastify` 5, `pino`, `typescript`, `@biomejs/biome`, `vitest`: versions taken from `npm view` at install time and pinned by the lockfile. GitHub Actions and the actions used (pinned by SHA). A container engine and registry access for the `node:24-slim` base image and its digest (F3). The npm registry for `npm ci` and `npm audit`. No Pantheon service, no LLM, no telephony, no calendar.

**Blocking questions.** None block F0. Decisions 1 and 2 in Part 8 should be answered before F4 and F6. Open for E2, not blocking here: how a tarball install resolves the workspace dependency; whether `calls` and `meetings` contracts move into the engine; how a public route names its receptionist (grill B1).

## Part 7: Elicitation: Stress-Testing the Plan

The team's own adversarial answers. Where an answer is weak, it says so.

### 7.1 Why won't this work?

**Failure 1: the mechanism is shaped by two adapters and fails on the third.** *Failure:* `secrets.local` and `memory.builtin` are in-process, singleton, synchronous-feeling adapters. The first real adapters (a phone provider, an STT stream) are network clients with per-call state. *Trigger:* E2 needs a field the descriptor does not have. *Impact:* a breaking change to the descriptor, then to every adapter and the wizard that reads it. *Signal:* the test-only `numbers` adapter in F6 needs something the wizard does not offer, or an F4 reviewer cannot say how `calls` would register a route. *Our answer:* the descriptor reserves `lifecycle` and `routes`, `create` is async and returns a factory-owned instance with `dispose()`, contracts stay `unknown` until their first adapter, and F4 and F5 are allowed to amend the descriptor. This reduces the risk; it does not remove it, because only a real `calls` adapter proves it.

**Failure 2: the engine boundary holds in the test and not in practice.** *Failure:* the boundary test checks import specifiers, but ambient globals (`fetch`, `process.env`, `setTimeout`, `AbortController`, web streams) are not imports. *Trigger:* the turn loop needs streaming and timers and someone reaches for `process.env` or `fetch` in the engine. *Impact:* the engine quietly depends on the host environment and is no longer extractable. *Signal:* the first E2 PR into `packages/conversation` widens the allowlist. *Our answer:* B0.6 adds a source-text check for `process.env`, `fetch(`, `require(` and dynamic `import(` to the plan's test, and widening the allowlist is a reviewed change in the same PR. It is lint, not a sandbox, and a transitive dependency could still reach the network; the engine's dependency list is exactly `zod`, so there is none today.

**Failure 3: Actions is unavailable on this account.** *Failure:* the repository is private on a personal plan and the sibling that copies this pattern, Heimdall, has billing-blocked Actions. *Trigger:* no minutes. *Impact:* CI, the guard and the dry run cannot be demonstrated, and D11's "CI green" cannot be met. *Signal:* the F0 draft PR shows no check. *Our answer:* it is the first thing built, and the epic stops for the operator, whose options are a plan upgrade, going public (protection becomes free but history is exposed) or local-only gating with the guard unproven.

**Failure 4: the container check cannot be trusted on this host.** *Failure:* `docker` here is podman emulating Docker; podman's default OCI format drops `HEALTHCHECK`, rootless uid mapping changes ownership, and a bind-mounted volume does not inherit the image's owner. *Trigger:* the check passes on the host and fails in CI, or the reverse. *Impact:* a slice that "works locally" and breaks in CI, or an image that cannot write `/data`. *Signal:* the first CI run of F3. *Our answer:* the check runs the healthcheck command through `exec` instead of trusting image metadata, checks uid and ownership from inside the container, uses a named volume with `/data` created and owned in the image, and is run once on each engine before the PR opens. The lint test covers the Dockerfile rules with no engine at all.

**Failure 5: the scrub and the scan fight the planning files.** *Failure:* `.pHive/` is regenerated by Hive and will keep writing host paths. *Trigger:* any new planning file. *Impact:* `verify` fails on every planning PR, or someone adds an allowlist and the strict scan is no longer strict. *Signal:* the first post-F1 planning PR. *Our answer:* the pre-commit check catches it at commit time and `scrub-host-paths` fixes it in one command; there is no allowlist to add. This is also why this outline writes no host paths.

### 7.2 What assumptions are we making?

- **VERIFIED:** `node:sqlite` on Node 24.18.1 with SQLite 3.53.1 has FTS5, JSON functions and recursive CTEs (research brief section 4). Branch protection returns 403 on this plan (research brief; D14). The repository has docs only and `dev` exists on the remote. Port 8752 is free in the Pantheon registry (research brief). Rolodex and Mnemosyne cannot be embedded (research brief section 5).
- **VERIFIED by the operator:** the eight slices and the Dockerfile in F3 (slice-plan gate); D8 to D23.
- **ASSUMED:** Actions has minutes on this account (F0 proves it). `node:24-slim` carries `node:sqlite` with FTS5 identical to the host (check asserts it in the image too). npm workspaces bins land in `/app/node_modules/.bin` so `ENTRYPOINT ["cardea"]` works (container-check runs `cardea version`; fall back to the full node path if not). A named volume inherits the image's `/data` owner on first use on both engines. Squash merges are enabled with the noreply author email.
- **ASSUMED:** one registry plus one SQLite file per receptionist is comfortable at six receptionists (N connections, N migrations).
- **RISKY:** the `memory` contract (`put`, `get`, `public`) fits what the turn loop needs; if E2 needs search or conversation-scoped memory, `memory.builtin` and its conformance suite change (marked unstable). The `node:sqlite` stability label on 24.x (unverified) and its Node 28 rename. That a person on the current LTS has Node 24.15 or newer: if many have not, the first-run claim weakens and the README must say how to install it.
- **RISKY:** that adapter-contributed routes can be mounted by the core without the public module seeing adapters. This is a type only here; if E2 finds it does not work, the public listener's import rule changes.

### 7.3 What is the simplest version?

**Must have:** F0 (boundary, service, CI proof), F2 (store and `init`), F3 without the container, F4's mechanism and `secrets.local`, F6's wizard with the extension test, because those are what E2 stands on and what makes "bind a number" an adapter. **Should have:** F1 (scan, scrub, guard, licence: safety and honesty before more code), the container in F3 (the operator's call), F5's settings and `memory.builtin` (E2 needs a memory interface; the swap proof is the cuttable part). **Could cut:** `settings wizard` and `--answers` (E2 can add them), the in-flight swap test (keep the fail-closed reader tests), F7's dry run (slides to E2's release slice), the adoption path for orphan directories (document the manual fix instead), `adapters check`'s probe round trip. What we would lose by cutting: the dry run means the first real tag is the first run of that YAML.

### 7.4 What will we wish we had thought of?

**Technical debt taken on knowingly.** `memory.builtin` stores JSON blobs in `adapter_kv`, which E4 replaces; the id stays so no settings change. The `Store` is Promise-shaped over a synchronous driver; honest about it, cheap to keep. Static adapter registration means "third party" is a pull request. No encryption at rest. `dev` history keeps host paths until the fresh-history decision in E2.

**Edge cases deferred.** Receptionist removal and backup (E4); a second service on one home inside two containers (decision 3); Windows paths and file modes (not tested; the docs say Linux and macOS); a bind-mounted `/data` with the wrong owner (the doctor fix says `chown 10001`).

**Integration points not fully validated.** The CI image's Node versus the host's; podman versus Docker; the first public route (E2) against the 404 rules written here; the real `llm` contract against the no-tools marker; whether the operator's own memory system fits `memory` as defined.

**Workflows we did not consider.** A person who already has a database file from another run and points `CARDEA_HOME` at it; an operator who wants to rename a slug (immutable by C2, undocumented); an operator who runs the container as a different uid.

### 7.5 Where are we over-engineering?

The engine package with its own boundary, registry and conformance harness has exactly one consumer today, the application, so the extractability is paid for before anyone extracts it. We keep it because D22 made it a requirement and because retrofitting a boundary into tangled code is the expensive direction; the reuse proof is the one test that pays for itself. The `lifecycle` and `routes` reserved types have no behaviour; they are two optional fields and a doc paragraph, cheap insurance against a breaking change. The settings `response_rules` versioning and unknown-key preservation is more than one flag needs; it exists so E4 adds fields without a migration, and we keep it. The guarded public reader guards a path no route uses yet; it is a few lines in the engine and the swap tests need it. The container check duplicates what E2's hosting slice will do again; we keep it because the operator asked for the Dockerfile here. What we would drop first if forced: the second test-only memory adapter's swap-in-flight tests, the doctor `--json` form, and Dependabot for the Docker base.

### 7.6 Directed stress tests

**Does the foundation really let E2 "bind a phone number and take a call" by adding adapters only?** For half of it, yes. "Bind a phone number" is setup time: a `numbers` adapter with a descriptor, settings schema, a secret field, wizard steps and a `doctor` check. The F6 extension test proves that this needs no change in the wizard, settings, CLI or HTTP code, and that no file in those layers names a capability id. "Take a call" is not an adapter-only job. It needs an inbound webhook on the public listener (the first public route, which this epic keeps off and empty), a rule that derives the receptionist from the route and a per-receptionist credential rather than from the request, a per-call session with its own lifecycle, media in and out through `stt` and `tts`, a turn loop in the engine, and a layer above adapters that composes `calls`, `stt`, `tts`, `llm` and `memory`. The foundation gives E2 the slots (`lifecycle`, `routes`, the empty public listener, the scoped secret keys, the composition rule) and the proof that the registry, settings, wizard and doctor will not need to change. So the accurate claim is: E2 adds adapters and core work, and the foundation has taken the registry, settings, wizard and secrets out of E2's critical path. We say this in the handoff rather than let the "adapters only" phrase stand.

**Will the engine package boundary hold once the turn loop exists?** Not by itself. A turn loop needs streaming, timers, cancellation and probably an event emitter; Node provides these as globals or `node:` modules the allowlist currently forbids, and the boundary test as the plan wrote it only reads import specifiers. We therefore strengthened F0's test to also reject ambient I/O (`process.env`, `fetch(`, `require(`, dynamic `import(`), and the allowlist is widened only by a reviewed change in the same PR as the code that needs it. Two further guards: the application's engine-entry test stops deep imports, and the engine dependency list is pinned to `zod`. What still depends on discipline: a receptionist concept entering through a type name (a `slug` parameter in an engine function) is not caught by a test. The `engine-boundary` concern puts the question "would a product with no receptionist need this" in every story that touches the package; the E2 review should treat that as a gate.

**Can a newcomer get from clone to a listed receptionist in a few minutes, and what do they see?** With Node 24.15 or newer installed: `git clone`, `npm ci` and `npm run build` (about a minute on a normal connection), then `cardea init`, which asks name, brand and blurb and accepts defaults for the rest, then `cardea receptionist list` and `cardea start`. They see, after `init`, what was created, the resolved home, the `export CARDEA_HOME=...` line and the one next command; after `start`, the URL and one line per receptionist (slug, brand, state) plus a line saying no channel is connected yet; the operator token is never printed, and `token show --header-file` plus one `curl` shows `/api/v1/status`. What they do not see is anything that answers: there is no phone number, no chat, no knowledge, no reply. That is true to the product's state and the output says so, because a quiet success invites "is it broken". If they have the current LTS before 24.15, `npm ci` stops at once naming the version; the README has to say how to get Node 24. The timed read-through by someone who did not write the README (F6) is what tests this claim; until then it is a prediction.

**What happens when something fails half-way through `init`?** The order is designed for it. The home and registry are created first and idempotently. The operator token is written atomically (temp file and rename) and kept on re-run. The receptionist is built in a temporary directory, migrated there and renamed into place, and only then is the registry row written with its `system_audit` row in one transaction. A crash before the rename leaves a `.tmp-*` directory that the next run removes. A crash after the rename and before the row leaves a directory with a valid `application_id` and `meta` and no row; the next `init` or `add` of that slug adopts it and says "recovered"; a directory that fails those checks is refused with its path named. A failure at the insert removes the renamed directory. The wizard in F6 adds the secret step: the database commit comes first, then secrets, and a secret-write failure deletes the partial secrets and the receptionist that run created. The tests inject a fault at each point. What remains imperfect: a hard power loss during the SQLite commit relies on SQLite's own journaling, and `-wal` files in a half-made `.tmp-*` directory are removed with it.

**Are eight PRs of foundation justified before any call is taken?** Partly, and we say which part. The eight cuts follow what E2 needs underneath it and what keeps an install safe. Not every slice is on E2's critical path: F1 (scan, scrub, guard, licence) and F7 (dry run, handoff) are safety and honesty, F5's swap proof is insurance for the adapter claim, and the container is the operator's own call. The case for doing them first is that the rails are cheapest before there is code to retrofit, that the CI proof is the riskiest assumption and belongs in the first PR, and that one PR per slice is what lets a solo reviewer under a convention-only branch rule see a direct push. The case against is calendar time: the product the operator cares about (D21) arrives after E2, and a foundation that feels like a product milestone is a trap. The plan's answers are that nothing here is a release, F7 may fold into F6, and `settings wizard`, `--answers`, the swap-in-flight tests and the dry run are named as droppable. If the operator wants a call sooner, the order to cut in is F7, then F5's swap proof, then F1's guard (keeping the scan), in that order.

**What are the largest remaining unknowns for E2?** Three, none of which this epic reduces much. *Telephony provider choice.* Which provider, and whether a second one is needed to prove the wrapper, depends on per-country number rules, price, webhook and media-stream quality and how well each exposes search, buy and bind; the cost model in `docs/deep-dive/03` is a starting point and not a decision. Inbound webhooks also need a public address, which the operator's host has to provide; the foundation keeps port 8752 off the internet and the public listener off. Call recording and screening consent rules vary by place and are a product question the plan has not touched. *Real-time voice latency.* A natural conversation needs the loop of speech to text, model and text to speech to answer within roughly a second, with barge-in and turn-taking; that depends on streaming contracts for `stt`, `tts` and `llm` that do not exist, on provider latency, and on Node handling audio frames without blocking. The foundation only fixes the trust rule and a marker type, and it keeps the `llm` contract open on purpose. A spike with a text harness first, then one real provider path, should come before the contracts are frozen. *Joining meetings.* Joining a Meet, Zoom or Teams call as a participant has no stable official API for a bot that speaks; it means a vendor service or a headless client, with platform terms and consent questions of its own. That is epic 3, and the engine's channel contract (`calls` versus `meetings`) may need to move into the engine before it, which the plan reserves the right to do.

**The weakest answer in this section** is the first of these, "adapters only": we narrowed the claim rather than proved it, and only a real `calls` adapter will show whether `lifecycle` and `routes` are the right slots.

## Part 8: Decision Points for Sign-Off

**(a) Decisions already locked.** Affirmed as a group, not re-asked: D1 to D23 as recorded; the eight slices F0 to F7 and one PR per slice squashed into `dev`; the Dockerfile in F3 with its hardening list and a local container run (compose, hosting guide and publishing in E2); no release, no tag, no `dev` to `main` PR, a dry-run job only (D12, D23); the engine package with an enforced boundary and the adapter mechanism owned by it (D22); the capability ids and the key format; CI on PRs and on pushes to `dev` and `main`, the guard as an interim control (D14); MIT, the scrub in F1 and a strict scan with no allowlist (D15); the pre-push hook, workflow lint and the `security:plan-audit` gate before F4 merges; BDD with Given/When/Then test names.

**(b) Open decisions.** Each leads with a default; override only if the default is wrong for you.

1. **When does `security:plan-audit` run? ★** Default: now, against Part 2's F4 section (descriptor, scope, key format, resolver, reader wrapping) plus the F2 slug guards and F3 listener sections that the vertical plan's escalation also names, and again as a diff-only pass before F4 merges. Why: the gate sits before the merge, but F4 is where a late finding costs most, and the audit needs only the interface text this outline already holds. Override: run it once, when F3 merges, against the F4 branch's first commit.
2. **Who does the timed fresh-clone read-through in F6? ★** Default: the operator, once, with a fresh clone and a stopwatch, result recorded in the F6 PR. Why: the claim "a few minutes" is a prediction until a person who did not write the README tests it. Override: a second reader you name; or accept a self-run and say so in the PR.
3. **One container per volume: document it, or enforce it?** Default: document it (README and Dockerfile comments) and do not enforce it, because there is no heartbeat row and two containers have separate network namespaces so the bind does not stop the second. Why: you run one container. Override: add a lock held by `start` (a lock file with a refreshed timestamp in the home); costs a stale-lock rule and one more test.
4. **What `verify` does on a machine with no container engine.** Default: print "container check skipped: no container engine" and continue locally, and fail in CI via `CARDEA_REQUIRE_CONTAINER=1`. Why: CI is the gate of record and a laptop without Docker should still run the rest. Override: fail everywhere, so "fully tested locally" always includes the image.
5. **Base image flavour.** Default: `node:24-slim`, pinned by index digest and refreshed by Dependabot. Why: it matches the sibling Rolodex image and glibc avoids musl surprises with `node:sqlite`. Override: `node:24-alpine` for size.
6. **Who corrects the stale container statements?** Default: the planner amends PRD S0 (intro and R0.10) and design-discussion sections 1, 3 and 9.11 in the P0 PR, because they still say the Dockerfile moved to E2. Why: the plans were corrected as asked, but those two inputs were outside this task and now disagree. Override: leave them and let the outline win, with a note.

**Net:** affirm the locked group, accept the defaults, and weigh in on the starred items (1 and 2).

## Part 9: Multi-Epic Coordination

This plan sets up the next epic, so the handoff points are part of the plan.

### Cross-Epic Dependency Table

| This Epic | Depends On | Dependency Type | Blocking? |
|-----------|-----------|-----------------|-----------|
| cardea-s0-foundation | none | first code in the repository | no |
| E2 conversation engine and phone calls | cardea-s0-foundation (F0 to F7 merged to `dev`) | engine package, adapter mechanism, secrets, settings, wizard, listeners, container | yes |
| E3 joining meetings | E2 | engine turn loop, channel contract | yes |
| E4 memory and knowledge graph | cardea-s0-foundation (memory contract, `adapter_kv`), E2 (engine memory needs) | interface and storage port | no for E2 |

### Shared State Conventions

- Capability ids: engine declares `secrets`, `memory`, `llm`, `stt`, `tts`; the application reserves `numbers`, `calls`, `meetings`, `calendar`, `email`. Written by F4, read by every later epic. Ids are never renamed.
- Secret keys `<scope-id>/<adapter-id>/<NAME>` with install defaults under `_install`; the operator-token name is reserved. Written by `secrets.local`.
- Per-receptionist file tables `profile`, `audit_log`, `schema_migrations`, `meta`, `settings`, `adapter_kv`; each later epic adds its own forward-only migrations numbered after 0002.
- Settings document keys by capability id; `response_rules` keeps unknown keys.
- The `ci` job name, `scripts/verify` and `docs/adapters.md` are the contract E2 inherits.

### Handoff Points

- F0 to F3 merged and green, with the container check → unblocks → E2's hosting slice (compose and guide on the existing Dockerfile).
- F4 merged with the audit complete → unblocks → E2's first adapters (`llm`, `stt`, `tts`, `numbers`).
- F6 merged with the extension test → unblocks → E2's "bind a phone number" wizard step as an adapter.
- F7 merged with `docs/handoff-epic-2.md` → unblocks → E2 planning (the first thing planned after this epic merges, using the same horizontal and vertical method). The handoff lists what E2 can rely on and what it must not assume: `KnowledgeStore`-style methods beyond `put` and `get`, a jobs table, any public route, an `llm` contract, a compose file or published image, a second memory or secrets adapter, that `node:sqlite` is imported anywhere but `src/store/sqlite.ts`, and that `dev` history is free of host paths.
