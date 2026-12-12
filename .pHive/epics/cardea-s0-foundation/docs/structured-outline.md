# Structured Outline: cardea-s0-foundation

Input, all binding: `design-discussion.md` (revision 5, section 9 and 9.11), `research-brief.md`, `grill-record.md` (superseded revision; used only for what still applies), `vertical-plan.md` and `horizontal-plan.md` as approved at the slice-plan gate with one change (the Dockerfile stays, in F3b), PRD S0 (R0.1 to R0.17), decisions D1 to D24, the direction file (its D24 section included) and the team reviews (design discussion revision 2, horizontal and vertical plans, and the three-way review of the first version of this outline: security plan audit, architect and technical program manager, all applied in this revision), `.pHive/CONTEXT.md`, `.pHive/cross-cutting-concerns.yaml`, `.pHive/teams/cardea-team.yaml`. This document builds on them and does not repeat their reasoning. Each phase below is one vertical slice and one pull request; there are ten phases and ten PRs (F0, F1a, F1b, F2, F3a, F3b, F4, F5, F6, F7).

Conventions used in every demonstration command. `cardea` means `npm run cardea --`. `$H` is `CARDEA_HOME`, a fresh directory from `mktemp -d` under `TMPDIR`, which is set to a scratch directory outside the repository, taken from the environment. `HDR` means `-H @"$H/auth.hdr"`, a header file written by `cardea token show --header-file "$H/auth.hdr"` (from F3a), so the token never appears in a process listing. All commands run from a clean clone after `npm ci && npm run build`. Source paths are proposals until the slice creates them; where this outline and the horizontal plan name a path differently, this outline wins (the CLI entry is `apps/receptionist/dist/cli/main.js`, the output of `src/cli/main.ts`).

## Part 1: Executive Summary

**What and why.** Cardea's core is a conversational screener that takes calls and joins meetings (D21), built on an extractable conversation engine (D22). This epic does not take a call. It builds what the next epic ("conversation engine and phone calls", E2) needs underneath it and what keeps an install safe: two npm workspace packages with an enforced import boundary, the adapter mechanism, the settings model, the wizard framework, a memory interface with a built-in adapter, a per-receptionist SQLite store, a service with an operator token and an empty public listener, a hardened container image (D24), and the safety rails (CI, branch guard, personal-data scan, licence). It merges to `dev` with no release (D12, D23) and reaches no user-visible milestone: `start` says plainly that this version cannot take calls.

**How the feedback shaped it.** The first plans were thirteen slices with Pantheon-shaped connectors. D8 to D11 removed accounts and Pantheon. D12 to D19 added the adapter mechanism, settings and wizard. D20 to D23 made the call screener the product, so the plan was cut to the slices F0 to F7: anything epic 2 does not need underneath it, and install safety does not need, moved out. D24 confirmed the Dockerfile and a local container run in this epic and made three providers per capability the next epic's rule. The team reviews added secret scoping, the guarded public reader, the settings confirmation and audit rules, the workflow-lint test, the guard script, and the scrub moved forward into F1. At the slice-plan gate the operator approved F0 to F7 with one change: the Dockerfile stays in the foundation, with a local container run. The review of this outline then split F1 into F1a (scan, scrub, licence) and F1b (guard, hooks, docs) and F3 into F3a (service) and F3b (Dockerfile and container check), added the key grammar, the drain rule, route templates as types, the `Transport` port and the three-adapter extension proof. Compose, the hosting guide and image publishing stay in E2.

**Locked decisions this outline rests on** (all from `docs/deep-dive/02-decisions-and-open-questions.md`): D8 (no accounts, billing or metering here), D9 (standalone first, Pantheon later), D10 (several receptionists, each separate), D11 and D14 (feature branch to `dev` by PR, tested locally, CI green, guard because branch protection is unavailable), D12 and D23 (no release from this epic; first release when a wizard-set-up receptionist takes a real call), D13 (stack: Node 24.15+, `node:sqlite` behind one adapter, Fastify 5, Zod, Biome, vitest, npm, a Dockerfile in this repository), D15 (MIT; `.pHive/` ships after the scrub), D16 to D19 (wizard, adapters, built-in pluggable memory, levels and types), D20 to D22 (calls first, screener is the core, engine extractable), D24 (containerized, three providers per capability from the start, phone calls required).

**Strategy.** Put the package boundary first (F0) so every line lands on one side of it, with a real service and a CI proof so the riskiest assumptions (Actions on this account, `node:sqlite` with FTS5 on the CI Node, workspaces) are tested in the first PR. Workflow lint joins the first workflow in F0. Then the safety rails (F1a scan and scrub, F1b guard and docs), then the store (F2), then the running service (F3a) and its container (F3b), then the adapter mechanism behind a security audit (F4), then settings and memory (F5), then the wizard with its three-adapter extension proof (F6), then the dry-run release, the pack-and-install test and the handoff (F7). Each slice leaves something a person can run, and every slice's demonstration commands are listed so a story can be written without further design.

### Product Goals

```
PRODUCT GOALS:
  Success metrics:
    - A person who did not write the README goes from clone to a listed receptionist in under ten minutes,
      timed once (F6), with three answers (name, brand, blurb) and no account, key or network after install.
    - The next epic adds three phone providers (and three each for speech-to-text, text-to-speech and the LLM,
      D24) with no change to the registry, settings, wizard, doctor, CLI or HTTP code (the three-adapter
      `numbers` extension test, F6).
    - `npm run verify` is green on `dev` from a fresh clone; CI ran on every PR head and every push to `dev`.
    - The engine package imports nothing from the application, HTTP, the CLI or node:sqlite, and uses no ambient
      host access (boundary and AST tests, F0 on; lint, not a sandbox).
  Non-goals: taking a call, any voice, LLM, calendar or email adapter, any public route, the knowledge graph,
             receptionist removal and backup, a UI, Pantheon, accounts, a release, a tag, compose, going public.
  Stakeholders: the operator (merges every PR and accepts the D14 interim risk); the E2 author (consumes the
                handoff); any later product that reuses `@cardea/conversation`.
```

## Part 2: Detailed Approach

### Delivery process (applies to every phase)

**Branches and PRs (D11, D14).** One pull request per slice, to `dev`, in order. The planning PR P0 uses the existing branch `feat/cardea-s0-foundation`: planning files, PRD, decisions D8 to D24, project config. It is docs only and says CI does not exist yet. Each slice branches from `dev` after the previous slice merged, named `feat/cardea-s0-f<n>-<name>`: `f0-skeleton`, `f1a-scan-scrub`, `f1b-guard-docs`, `f2-home-store`, `f3a-service`, `f3b-container`, `f4-adapter-mechanism`, `f5-settings-memory`, `f6-wizard`, `f7-handoff`. Merge is a squash by the operator after CI is green; the squash commit message is the slice's COMMIT REPRESENTS line; the squash author email must be the noreply address (checked in F1b). If a slice waits for review, the next branch may start from it and is rebased after the merge with `git rebase --onto dev <old-base> <branch>`. Folding F7 into the tail of the F6 PR is an open operator decision (Part 8, decision 3); the default keeps F7 as its own PR. There is no `dev` to `main` PR, no tag and no release in this epic; the future `dev` to `main` PR uses a merge commit, not a squash.

**"Fully tested locally" means exactly this**, run on the slice branch before the PR opens, with the tail of the output pasted in the PR description together with the slice's demonstration commands and their output:

```
npm run verify     # npm ci; lint (Biome); typecheck (tsc -b); build; test (vitest, all workspaces, no network);
                   # scan (from F1a); docs-check (from F1b); npm audit --omit=dev (with an expiring exceptions file, from F7);
                   # smoke (from F2); container-check (from F3b, when a container engine exists); ends VERIFY OK <commit> <date>
```

`scripts/verify` stops at the first failure. Every check added to it is added to CI by construction, because CI runs the same script (concern `pr-and-release-process`). Before F0, P0 is checked by `git diff --check` and a manual read.

**CI (R0.11).** `.github/workflows/ci.yml`, one job named `ci` (stable, so it can become a required check). Triggers: `pull_request` to `dev` and `main`, `push` to `dev` and `main` (read-only, no secrets), `workflow_dispatch`. `permissions: contents: read`, `persist-credentials: false`, every action pinned by a 40-hex SHA, `timeout-minutes` on every job, `npm ci --ignore-scripts`, Node 24, never `pull_request_target`, no secrets; the workflow lint test (B1.4, built in F0) enforces these. CI is the gate of record; pasted local output is the local half of D11. From F3b the job sets `CARDEA_REQUIRE_CONTAINER=1`, so a missing container engine fails there but only prints a notice on a laptop.

**Guard (F1b).** `.github/workflows/guard.yml` runs `scripts/guard.mjs` on every push to `dev` and `main`. It fails and opens an issue when a commit has no merged PR (a commit counts as merged when the API associates it with a merged PR, because squash commits are not merge commits) or when the PR head SHA had no green `ci`. It detects; it cannot block. `issues: write`, `pull-requests: read`, `contents: read` only; commit messages and author names reach the script through `env`, and the script runs `gh` through `execFile` with an argument vector, never a shell; an API error or an unreadable check run fails closed, a green `ci` must come from the GitHub Actions app, and issues are deduplicated per SHA. A pre-push hook (`npm run hooks:install`) refuses pushes to `dev` and `main`; it is bypassable and not installed on clones, and the docs say so.

**Gates.** F0 stops for the operator if Actions cannot run on this account (assumption C9). **`security:plan-audit` must be complete before F4 merges**, widened to adapter secret scoping and key encoding, the drain rule, reader wrapping and adapter route templates (Part 8, decision 1 sets when it runs). `security:impl-audit` runs after F5 and F6 on the secret fields, answers files, settings confirmation and swap behaviour.

**Definition of done** (checked in F7): every phase merged by its own PR (ten PRs) with `verify` output in the description and `ci` green on the PR head SHA, and `ci` also green on the push to `dev`; `npm run verify` green on `dev` from a fresh clone including smoke and container check; every requirement R0.1 to R0.17 that stays in S0 has a passing BDD spec whose name mirrors its Given/When/Then; the engine boundary and AST tests, the registry reuse proof, the two-adapter memory conformance, the swap on a running service, the drain-on-dispose test and the three-adapter `numbers` extension test pass; the security review items are tested (Part 3); a person who did not write the README follows it from a fresh clone, timed, recorded in the F6 PR; docs reconciled and `LICENSE`, `docs/adapters.md`, `docs/handoff-epic-2.md` exist; the scan is strict with no allowlist and the scrub is done; package files are `0.1.0-dev.0`, both tarballs install into an empty directory and `cardea version` runs, there is no tag, no GitHub release, no `release.yml`, no `dev` to `main` PR, the dry-run job succeeded once and the audit exceptions file has no expired entry. The definition of done states plainly that the foundation reaches no user-visible milestone: it cannot take a call, and `start` says so ("this version cannot take calls").

**Test naming (BDD).** Every behaviour below is written Given/When/Then and becomes a vitest `it(...)` whose name mirrors it, in a `describe` named for the PRD requirement (`describe("R0.7 listeners and trust boundary", ...)`). A behaviour is written as a failing test first. In each phase the line `[file > test name]` is the test's home and name.

---

### Phase P0: Planning PR (no code)

**Goal:** put decisions D8 to D24, the PRD, the design discussion, the plans, this outline and the project config on `dev`. **Depends on:** nothing. **Slice:** P0. **Files:** the existing `.pHive/` planning files, `docs/deep-dive/02-decisions-and-open-questions.md`, `CLAUDE.md` and `KICKOFF.md` changes already in the tree. **Checks:** `git diff --check`; a manual read for secrets and personal addresses. **Before opening:** the stale container statements are amended (PRD R0.10 and its deferred list; a dated amendment note in the design discussion; an "Amended by the structured outline" note on the vertical and horizontal plans; the backlog outline of the next epic) so they say the Dockerfile and a local container run are in F3b (D24). **Commit:** Plan the standalone foundation: decisions D8 to D24, PRD S0, design discussion, plans and structured outline.

---

### Phase F0: Workspaces, package boundary, walking skeleton, workflow lint and CI proof

**Slice F0.** Branch `feat/cardea-s0-f0-skeleton`. **Depends on:** P0. **Goal:** a person builds the repository, starts the service and gets `/health` with the real version; the engine boundary is a failing test if broken; the workflow files are linted; Actions runs the same checks on a draft PR. **Closes:** R0.1 (all), R0.17 bullets 1 and 2, R0.9 first bullet, R0.11 first bullet, the workflow-lint bullet and the Actions proof. Open the draft PR early in the phase, as soon as `ci.yml` exists, so the Actions proof does not wait for the rest.

**Concerns here.** `easy-standalone-setup`: the Node check names the version; README quickstart is exactly these commands. `generic-core`: fixtures use placeholder values only. `pr-and-release-process`: `verify` and `ci.yml` are one script; the workflow lint exists from the first workflow. `engine-boundary`: the boundary test exists before any engine code beyond `Secret`. `documentation`: README quickstart. Others do not apply yet.

**Files (CREATE).**
- `package.json` root: private, workspaces `["packages/*","apps/*"]`, version `0.1.0-dev.0`, `engines.node >=24.15`; scripts `build`, `lint`, `typecheck`, `test`, `verify`, `cardea` (`node apps/receptionist/dist/cli/main.js`); `package-lock.json`.
- `.npmrc` (`engine-strict=true`), `tsconfig.base.json` (strict, `NodeNext`, composite), `tsconfig.json` (solution file with references), `biome.json`, `vitest.config.ts` (uses `test.projects`, not the deprecated `vitest.workspace.ts`: three projects, engine, application and root `test/`; `@cardea/conversation` is aliased to the engine `src` so a test run needs no prior build), `test/setup.ts` (sets `CARDEA_TEST=1` for every test process; F2 builds on it).
- `scripts/verify` (bash, stops at first failure, runs `npm run build` before `npm test`, ends `VERIFY OK <commit> <date>`).
- `packages/conversation/package.json` (name `@cardea/conversation`; no `dependencies`; `peerDependencies` `zod` and the same in `devDependencies`; `exports` for `.` and `./testing`, each with a `types` condition pointing into `dist` and an `import` condition; `files`; no `engines` field, because the engine never touches `node:sqlite`), `tsconfig.json`, `README.md` (what the package is, its boundary, "lint, not a sandbox"), `src/index.ts`, `src/testing/index.ts` (empty entry so the second export resolves from day one), `src/secret.ts` (`Secret`).
- `packages/conversation/test/boundary.test.ts` (uses the TypeScript compiler API, so `typescript` is a root devDependency), `test/secret.test.ts`.
- `apps/receptionist/package.json` (name `@cardea/receptionist`; `bin.cardea`; `engines.node >=24.15`, kept on the application; dependencies `fastify`, `pino`, `zod`, and `@cardea/conversation` at the exact engine version, kept in lockstep: npm has no `workspace:` protocol, so a dependency range that matches the workspace version is how npm links it), `tsconfig.json` (`composite`, `references` the engine project).
- `apps/receptionist/src/cli/main.ts` (checks Node before importing anything that needs `node:sqlite`; `version`, bare `start`), `src/cli/node-version.ts`, `src/core/main.ts` (composition root), `src/core/version.ts` (reads the app `package.json`), `src/http/operator.ts`, `src/http/routes/health.ts`, `src/store/sqlite.ts` (the only `node:sqlite` import), `src/log/redact.ts`, `src/log/logger.ts`.
- `apps/receptionist/test/{boundary/engine-entry,cli/node-version,http/health,store/sqlite,log/redact}.test.ts`.
- `.github/workflows/ci.yml` (runs `npm ci --ignore-scripts`), `test/workflows/lint.test.ts`.
- **MODIFY:** `.gitignore` (add `coverage/`, `*.tsbuildinfo`), `README.md` (quickstart for exactly the demonstration commands; developer notes say to set `TMPDIR` to a scratch directory outside the repository before running tests).

**Workspace resolution (how the two packages meet).** The engine's `exports` point at `dist` with a `types` condition, so `tsc -b` in the application resolves the built declarations through the project reference; `verify` builds before it tests; vitest aliases the engine to `src` so a single package test runs without a build. The container's runtime stage (F3b) needs both package manifests, the lockfile and the engine's `dist/`, because the application's dependency on the engine is an installed package, not a source path.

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

`GET /health` returns `{"status":"ok","service":"cardea","version":"<app package.json version>"}` with no token. `start` ignores any home in this slice (F3a changes that and the README says so). Env: `CARDEA_PORT` (8752), `CARDEA_HOST` (127.0.0.1).

**Engine built-ins.** The engine may import `node:crypto` (for `Secret` and key helpers) and `node:events` (for the turn loop's event emitter in E2). `node:path` is dropped from the earlier list because nothing in the engine builds paths. Anything else is a reviewed change in the same PR as the code that needs it. `Transport` (F4) uses only `AsyncIterable` and `AbortSignal`, which are language and web globals, and imports no `node:` module.

**Behaviours and tests.**
- B0.1 Given Node below 24.15, when `npm ci` or the `cardea` command runs, then it fails at once naming the required version. [`cli/node-version.test.ts` > "names the required version when Node is below the minimum"; one manual run under an older Node]
- B0.2 Given the service is started, when `GET /health` is called, then it returns the fixed shape with the version equal to `package.json`. [`http/health.test.ts` > "returns status ok, service cardea and the package version"]
- B0.3 Given no `CARDEA_HOST`, when the service starts, then it binds `127.0.0.1`; given `CARDEA_PORT`, it uses it. [`http/health.test.ts` > "binds loopback by default"]
- B0.4 Given the engine source, when the boundary test runs, then every import specifier is relative, `zod`, `node:crypto` or `node:events`, and nothing names `apps/`, `@cardea/receptionist`, `fastify`, `pino`, `node:sqlite`, `node:http`, `node:readline`, `node:fs` or any bare built-in module name (`fs`, `path`, `http` and the rest, without the `node:` prefix). [`conversation/test/boundary.test.ts` > "engine imports only relative, zod and allowlisted built-ins"]
- B0.5 Given a temp copy of the engine with a planted import of each banned specifier, when the test runs on the copy, then each plant fails it. [same file > "fails on a planted banned import" (parameterised)]
- B0.6 Given the engine source parsed with the TypeScript compiler API, when the check walks the syntax tree, then no identifier or expression names `process`, `globalThis`, `fetch`, `eval`, `Function`, `require`, `WebSocket` or `XMLHttpRequest`, and there is no `import(` expression and no `import.meta`; a plant of each fails the check on the temp copy. This replaces the earlier text-pattern test, which a renamed variable or a computed property defeats. It is lint, not a sandbox: a dependency or a prototype trick can still reach the host, and `packages/conversation/README.md` says so in those words. [same file > "engine source uses no ambient host access"; "fails on each planted identifier"]
- B0.7 Given the engine `package.json` and the lockfile, then `dependencies` and `optionalDependencies` are empty, `peerDependencies` is exactly `["zod"]`, `devDependencies` holds only `zod` and the root-hoisted tooling is not named there, and the lockfile subtree for `packages/conversation` lists no other package. [same file > "engine runtime dependencies are exactly the zod peer"]
- B0.8 Given the application source, when imports are checked, then the engine is reached only through `@cardea/conversation` or `@cardea/conversation/testing`, never a deep path. [`boundary/engine-entry.test.ts` > "application reaches the engine only through its entries"]
- B0.9 Given a `Secret`, when stringified, JSON-serialised or inspected, then it reads `[redacted]`. [`secret.test.ts` > "reads redacted in toString, toJSON and inspect"]
- B0.10 Given a log record holding a fake secret, an authorization header and a body, when it passes `redact()` and the logger, then none appears in the output. [`log/redact.test.ts` > "fake secret and body never reach the log"]
- B0.11 Given `openSqlite`, then `sqlite_version()` and FTS5 (`pragma_compile_options`) are reported, and the same assertion passes on the CI Node. [`store/sqlite.test.ts` > "reports sqlite version and FTS5"]
- B0.12 Given a draft PR, when CI runs, then `ci` runs `verify` and goes green; if Actions cannot run, work stops for the operator. [manual evidence: the green check URL in the PR]
- B0.13 Given the two manifests, then the application's dependency on `@cardea/conversation` is the engine's exact current version (a lockstep test fails when only one is bumped), and no manifest uses the `workspace:` protocol. [`boundary/engine-entry.test.ts` > "application pins the exact engine version"]
- B0.14 Given the engine manifest, then its `exports` entries carry a `types` condition pointing into `dist`, and it has no `engines` field. [`conversation/test/boundary.test.ts` > "exports carry types conditions and the engine has no engines field"]
- B1.4 (moved here from F1, id kept) Given every file under `.github/workflows`, when linted, then each has an entry in the test's per-workflow permission table and matches it exactly (`ci`: `contents: read`; `guard`, when F1b adds it: `contents: read`, `issues: write`, `pull-requests: read`; `release-dry-run`, when F7 adds it: `contents: read`), a workflow with no entry fails the test; every action is pinned by a 40-hex SHA; `timeout-minutes` is present on every job; `persist-credentials` is false; no secret is referenced; and none of these appear: `pull_request_target`, `workflow_run`, `issue_comment`, `id-token: write`, `docker://` actions, `${{ github.event.* }}` or `github.head_ref` inside a `run` step, and the commands `npm publish`, `gh release`, `git push`, `git tag`. `ci.yml` installs with `npm ci --ignore-scripts`. [`test/workflows/lint.test.ts` > "every workflow passes the hardening rules"; "permissions match the per-workflow table"; "ci installs with --ignore-scripts"]

**Demonstrate.**

```
npm ci && npm run build
cardea version                                   # 0.1.0-dev.0
cardea start &                                   # 127.0.0.1:8752
curl -s http://127.0.0.1:8752/health             # {"status":"ok","service":"cardea","version":"0.1.0-dev.0"}
npm test -w @cardea/conversation -- boundary     # passes; plant a banned import in a scratch copy and it fails
npm test -- workflows                            # workflow lint
npm run verify                                   # VERIFY OK <commit> <date>
```

**Deferred.** Any home, receptionist, token, `doctor`, auth, public listener (F1a to F3a); guard, scan (F1a, F1b); every adapter (F4 on).

**Commit (squash message).** Walking skeleton: workspaces with an enforced engine boundary, TypeScript service with /health, SQLite adapter proof, redaction, workflow lint, verify script and CI.

**Suggested stories.** See Part 10 (`f0-workspaces-boundary`, `f0-health-node-check`, `f0-sqlite-redact`, `f0-verify-ci`).

---

### Phase F1a: Personal-data scan, host-path scrub, licence and templates

**Slice F1a.** Branch `feat/cardea-s0-f1a-scan-scrub`. **Depends on:** F0. **Goal:** the personal-data scan is strict with no allowlist because host paths are scrubbed here, in a PR whose diff is mechanical and can be read as such. **Closes:** R0.9 second bullet, R0.12 licence and shipping bullets, R0.11 PR-description bullet.

**Concerns here.** `generic-core`: the scan rules and the scrub are this concern made executable; fixtures use `example.com`, `example.org`, `.test`. `pr-and-release-process`: PR template, Dependabot, pre-commit hook.

**Files (CREATE).**
- `scripts/scan.mjs` and `scripts/scan-rules.mjs` (rules `email`, `url-host`, `calendar-url`, `token-prefix`, `host-path`, `abs-path`, `denylist`; reads `git ls-files`; output `path:line rule`; exit 1 on a hit). The `host-path` and `abs-path` rules cover `/srv`, `/var/home`, `/home/`, `/Users/`, `/mnt`, `~/`, Windows drive letters and the host roots listed in the scrub's prefix table. The denylist file comes from `CARDEA_SCAN_DENYLIST` or `--denylist`, must be outside the repository (the scan refuses a path inside it) and is never printed, only the rule name and `path:line`.
- `scripts/scrub-host-paths.mjs` (deterministic map of known host prefixes to placeholders; `--check` mode).
- `scripts/hooks/pre-commit` (scan and host-path check on staged files); `npm run hooks:install` sets `core.hooksPath` to `scripts/hooks`.
- `.github/pull_request_template.md`, `.github/dependabot.yml` (ecosystem `github-actions`), `LICENSE` (MIT), `.env.example` (names only, no values).
- `test/scripts/{scan,scrub}.test.ts`, `test/fixtures/scan/pass/*`, `test/fixtures/scan/fail/*`.

**MODIFY.** `scripts/verify` (adds `scan`), `package.json` (scripts `scan`, `scrub:host-paths`, `hooks:install`; `license` field), `CLAUDE.md` (the scratch-path line is replaced by a pointer to the operator's global instructions, for example "Agent scratch lives in a scratch directory outside the repository; see the operator's global instructions", not a bare placeholder), and every file under `.pHive/`, `CLAUDE.md` and `docs/` that the scrub rewrites. The scrub diff is the bulk of this PR and contains no other change.

**Interfaces.**

```
node scripts/scan.mjs [--denylist <file>]         # CARDEA_SCAN_DENYLIST names the file; exit 0 or 1
node scripts/scrub-host-paths.mjs [--check]       # --check lists offending files and exits 1; default rewrites
```

**Behaviours and tests.**
- B1.1 Given a planted address, calendar URL, token prefix, host path, `/mnt` path and a denylist entry, when the scan runs, then each fails; `example.com`, `example.org` and `.test` pass. [`scan.test.ts` > "each planted value fails and placeholders pass"]
- B1.2 Given the repository after the scrub, when `npm run scan` runs with an empty allowlist, then it exits 0. [`scan.test.ts` > "repository passes with no allowlist"]
- B1.3 Given fixtures with each known host prefix, when the scrub runs, then each maps to its placeholder, nothing else changes, and a second run changes nothing; `--check` fails on a planted path. [`scrub.test.ts` > "maps known prefixes, is idempotent and --check fails on a planted path"]
- B1.8 Given a staged new `.pHive/` file with a host path, when the pre-commit hook runs, then it refuses. [`scrub.test.ts` > "pre-commit check refuses a staged host path"]
- B1.11 Given the `.pHive/` diff produced by the scrub, then a person has read it (checklist item in the PR template).
- B1.12 Given one planted path for each generic rule (`/srv`, `/var/home`, `/home/`, `/Users/`, `~/`, a drive letter, a root from the scrub's prefix table), then the scan fails on each and the test names the rule that caught it. [`scan.test.ts` > "each generic path rule is covered" (parameterised)]
- B1.13 Given a denylist path inside the repository, then the scan refuses to run; given a hit on a denylist entry, then the output names the rule and the location and never the entry. [`scan.test.ts` > "denylist must be outside the repo"; "denylist entries are never printed"]
- B1.14 Given the scrubbed `CLAUDE.md`, then the former scratch-path line is a pointer to the operator's global instructions and holds no host path. [`scrub.test.ts` > "CLAUDE.md scratch line points to the global instructions"]
- B1.15 Given `LICENSE` and the three `package.json` files, then the licence text is MIT and each manifest's `license` field is `MIT`. [`scan.test.ts` > "licence file and manifests agree"]

**Demonstrate.**

```
npm run scrub:host-paths -- --check              # lists files before the scrub; exit 0 after
npm run scan                                     # strict; exit 0
npm run hooks:install                            # pre-commit active
npm test -- scan scrub
```

**Deferred.** Guard, pre-push hook, docs reconciliation (F1b); history scan, SECURITY.md, the fresh-history decision for going public (the next epic's first-release slice); `dev` history keeps host paths until then.

**Commit (squash message).** Add the personal-data scan with host-path scrub, MIT licence, PR template and pre-commit check.

**Suggested stories.** See Part 10 (`f1-scan-rules`, `f1-licence-template`, `f1-scrub-apply`).

---

### Phase F1b: Branch guard, pre-push hook and docs reconciliation

**Slice F1b.** Branch `feat/cardea-s0-f1b-guard-docs`. **Depends on:** F1a. **Goal:** what a newcomer reads matches the product; the guard and hook protect `dev` and `main` as far as D14 allows. **Closes:** R0.11 guard bullets, R0.13 first bullet.

**Concerns here.** `documentation`: every stale statement is listed below with its file. `pr-and-release-process`: guard, hooks, contributing notes. `standalone-and-pantheon-modes`: Pantheon wording becomes "optional later tie-in".

**Files (CREATE).**
- `scripts/docs-check.mjs` (required statements present: "not secure erase", "unencrypted at rest", "trusted in-process code", "no dynamic loading", "bypassable", "lint, not a sandbox"; stale strings absent: "Postgres-ready", "queued to tack into"). Until `docs/adapters.md` exists in F4, the root `README.md` section "Security notes" carries "not secure erase", "unencrypted at rest" and "trusted in-process code", and `packages/conversation/README.md` carries "lint, not a sandbox"; from F4 `docs/adapters.md` must carry them too and docs-check reads both.
- `scripts/guard.mjs` (takes `gh` as an injectable function and runs it through `execFile` with an argument vector, never a shell), `scripts/hooks/pre-push`; `.github/workflows/guard.yml`; `docs/contributing.md` (merge-commit rule for `dev` to `main`, `git rebase --onto`, noreply squash email, piping answers puts secrets in shell history, hook is bypassable, the manual checks list).
- `test/scripts/{guard,docs-check}.test.ts`; `test/workflows/lint.test.ts` gains the guard cases.

**MODIFY.** `README.md`, `KICKOFF.md` (order per D20 to D24, tack-on checklist marked deferred), `CLAUDE.md` (Pantheon wording), `docs/deep-dive/01-architecture-and-contracts.md` (`brand_id`, "Postgres-ready", shared domain reputation, adapter section), `docs/deep-dive/03-oss-voice-telephony-and-cost-model.md` (hosted multi-tenant read as the wrapper product), `.pHive/CONTEXT.md` (rollout mode per receptionist, package layout), `.pHive/project-profile.yaml`, `.pHive/teams/cardea-team.yaml` (build, lint, test commands), `hive.config.yaml` (only if stale), `scripts/verify` (adds `docs-check`).

**Interfaces.**

```
node scripts/guard.mjs --sha <sha>                # env: GITHUB_REPOSITORY, GH_TOKEN; stubbed gh in tests
```

**Behaviours and tests.**
- B1.5 Given a stubbed `gh`, when a commit has no merged PR, then the guard fails and opens an issue; a merged squash commit passes; a PR head SHA with no green `ci` fails. [`guard.test.ts` > three tests with those names]
- B1.6 Given a commit message or author name containing shell syntax, when the guard workflow runs it, then it arrives through `env` and is never interpolated into `run`. [`lint.test.ts` > "guard passes untrusted fields through env only"]
- B1.7 Given the docs, when docs-check runs, then the required statements are present in the files named above and the stale strings are gone. [`docs-check.test.ts` > "required statements present, stale strings absent"]
- B1.9 Given a push to `dev` from the hook-enabled clone, then the pre-push hook refuses. [manual once, plus `guard.test.ts` > "pre-push hook script exits non-zero for dev and main"]
- B1.10 Given a throwaway direct push to `dev` from a test branch, when `guard.yml` runs, then it fails and opens an issue; the issue is closed afterwards. [manual, once, recorded in the PR]
- B1.16 Given a commit message containing shell syntax (`$(...)`, backticks, `;`), when the guard runs under a stub that records its calls, then every `gh` call is an `execFile` argument vector and the syntax is never interpreted. [`guard.test.ts` > "gh is called with an argv, never a shell"]
- B1.17 Given a stubbed `gh` that returns an API error, a malformed body or an unreadable check run, then the guard fails closed; and given a green check run whose app is not the GitHub Actions app, then it does not count as green `ci`. [`guard.test.ts` > "API error fails closed"; "green ci must come from the Actions app"]
- B1.18 Given two guard runs for the same SHA, then one issue exists, not two. [`guard.test.ts` > "issues are deduplicated per SHA"]

**Demonstrate.**

```
npm run docs-check
npm run hooks:install && git push origin HEAD:dev   # the hook refuses
npm test -- guard docs-check workflows
```

**Deferred.** History scan, SECURITY.md, the fresh-history decision for going public (the next epic's first-release slice). `docs/adapters.md` (F4, F5).

**Commit (squash message).** Align the docs with the standalone product, add the branch guard and pre-push hook, and check required statements.

**Suggested stories.** See Part 10 (`f1-guard-hooks`, `f1-docs-reconcile`).

---

### Phase F2: Instance home, registry, receptionist store, `init` and `receptionist add|list`

**Slice F2.** Branch `feat/cardea-s0-f2-home-store`. **Depends on:** F1b. **Goal:** one command creates an instance home, a registry, a first receptionist in its own SQLite file and an operator token; a second can be added; both are listed; re-running `init` changes nothing. `init` here is flag-driven; the F6 wizard wraps the same functions. **Closes:** R0.2 (all but default policy and removal), R0.3 creation, idempotence and secrets-not-flags bullets, R0.4 add and shared brand, R0.5 home-in-git-tree bullet.

**Concerns here.** `receptionist-scoping`: a handle opens only its own file, two receptionists with one brand each see only their own, a slug becomes a path only through a registry row. `easy-standalone-setup`: next command printed, every error names the fix. `generic-core`: tests use a temp `CARDEA_HOME`. `conservative-automation`: a failed migration blocks one receptionist and the others start. `standalone-and-pantheon-modes`: nothing Pantheon. `documentation`: README first-run section for `init`.

**Files (CREATE).**
- `apps/receptionist/src/home/resolve.ts` (`--home`, `CARDEA_HOME`, XDG data dir; it throws if it would resolve the XDG default while `CARDEA_TEST=1`), `src/home/guards.ts` (realpath not inside this checkout or any git work tree, modes 0700 and 0600, `umask 077` set before any file is created and files opened with their mode), `src/home/token.ts` (256 bits from `crypto.randomBytes(32)`, written with `O_EXCL` to a temp file in the home and renamed, 0600, never printed).
- `src/store/system-store.ts` (registry and migration runner only), `src/store/receptionist-store.ts` (handle per receptionist, lazy map), `src/store/slug.ts`, `src/store/migrate.ts` (forward-only, per receptionist, failure isolated), `src/store/migrations/registry/0001_registry.sql` (`receptionists`, `system_audit`, `schema_migrations`), `src/store/migrations/receptionist/0001_core.sql` (`profile`, `audit_log`, `schema_migrations`, `meta`).
- `src/log/audit.ts` (typed writer; kinds `receptionist_created`), `src/core/init.ts` (`initInstance`, `createReceptionist`), `src/cli/commands/{init,receptionist}.ts`, `src/cli/output.ts`.
- `scripts/copy-assets.mjs` (copies `.sql` into `dist/` during `build`), `scripts/smoke` (fresh clone of `HEAD` in a temp dir under `os.tmpdir()`, with `CARDEA_HOME` and `TMPDIR` always set from the environment or a scratch directory outside the repository; `npm ci`, build, README commands, assert isolation, tear down; never a literal `/tmp`).
- Tests under `apps/receptionist/test/{home,store,core,cli}/`. **MODIFY:** `test/setup.ts` (every test sets `CARDEA_HOME` to a fresh directory under `TMPDIR` and removes it), `src/store/sqlite.ts` (Promise-returning `Store`; WAL, `busy_timeout`, `foreign_keys=ON` on every connection), `src/cli/main.ts`, `scripts/verify` (adds smoke), `package.json` (`build` runs `copy-assets`), `README.md`.

**Interfaces.**

```ts
type Slug = string & { __brand: "Slug" };                         // [a-z0-9-]{1,32}, no leading hyphen, not reserved
parseSlug(input: string): { ok: true; slug: Slug } | { ok: false; reason: string }
resolveHome(opts: { flag?: string; env: NodeJS.ProcessEnv }): HomePath       // refuses unsafe homes
createReceptionist(home, input: { slug; brand; blurb }, faults?: FaultPoints): Promise<CreateResult>
```

Commands: `cardea init --yes --receptionist <slug> --brand <name> --blurb <text>`, `cardea receptionist add <slug> --yes --brand ... --blurb ...`, `cardea receptionist list` (slug, brand, state). No flag accepts a secret. Layout: `instance.db`, `secrets.env`, `receptionists/<slug>/{cardea.db, secrets.env, adapters/}`. Per-receptionist file: fixed `application_id`, `meta` with its own receptionist id and the instance's `instance_id` (also stored in the registry `meta`) checked on open. Every slug entry point (CLI, the F6 answers file, a registry read, the `.tmp-*` path and the adoption path) goes through `parseSlug` and then a contained join: after the join the realpath must sit under `<home>/receptionists/`, a symlinked `receptionists` or `receptionists/<slug>` makes open and create fail, and the directory is made with an exclusive `mkdir`. **Create order** (answers "what if `init` fails half-way", Part 7): build under `receptionists/.tmp-<slug>-<random>/`, migrate there, `rename` to `receptionists/<slug>/`, then insert the registry row and the `system_audit` row in one transaction; if the insert fails remove the renamed directory. A leftover `.tmp-*` directory is removed by the next run; a slug directory is adopted (row written, output says "recovered") only when its `application_id`, its `meta` receptionist id and its `instance_id` match, the owner uid is the current user, the modes are right and `lstat` shows no symlink; any other orphan, including a directory from another instance, is refused naming the path.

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
- B2.11 Given a crash injected before the rename, after the rename and before the registry row, and at the registry insert, when `init` is re-run, then the first leaves nothing, the second is adopted, the third is rolled back, and `doctor` (F3a) never sees a half-made receptionist. [`core/init-failure.test.ts` > three tests named for the fault points]
- B2.12 Given the CLI, when the test enumerates every declared option of every command, then none has a name matching `token|secret|key|pass|credential` unless it ends in `-file`. [`cli/no-secret-flags.test.ts` > "no command declares a secret-valued flag"]
- B2.13 Given a fresh clone, when the README commands run, then `init`, `receptionist add` and `receptionist list` work and isolation holds. [`scripts/smoke` (part of `verify`)]
- B2.6b Given a `receptionists` directory or a `receptionists/<slug>` entry that is a symlink, when `init`, `receptionist add` or a registry read opens it, then it fails naming the path; given a slug that parses but whose joined realpath leaves `<home>/receptionists/`, then it fails; given the entry points listed above, then each calls the same contained-join function. The same check on a route parameter moves to the next epic's handoff (the first route that takes a slug). [`store/slug.test.ts` > "symlinked receptionists directory is refused"; "joined realpath must stay under receptionists"; "every entry point uses the contained join"]
- B2.14 Given an environment `umask` of 022, when `init` and a receptionist create run, then the process sets `umask 077` before it creates any file, and the `.db`, `-wal`, `-shm`, `secrets.env` and `auth.hdr` files are 0600 and every directory is 0700, with the mode given at open and not fixed afterwards; the token comes from `crypto.randomBytes(32)` and is written with `O_EXCL` to a temp file and renamed. [`home/guards.test.ts` > "files are 0600 and directories 0700 under umask 022"; `home/token.test.ts` > "token is written exclusively then renamed"]
- B2.15 Given `CARDEA_TEST=1` and no `CARDEA_HOME` or `--home`, when code resolves the home, then it throws instead of using the XDG default; given the vitest setup, `scripts/smoke` and `scripts/container-check`, then each sets `CARDEA_HOME` and `TMPDIR` before it starts; no script uses a literal temporary directory path, and each cleans up. [`home/resolve.test.ts` > "XDG default is refused under CARDEA_TEST"; `scripts/smoke` and `scripts/container-check` assert their environment first]
- B2.16 Given a directory under `receptionists/` with a valid `application_id` and `meta` but an `instance_id` of another install, a different owner uid, loose modes or a symlink, when `init` or `add` runs, then it is refused and not adopted; given a directory from this instance that matches on every check, then it is adopted. [`core/init-failure.test.ts` > "foreign-instance directory is refused"; "matching directory is adopted"]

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

**Deferred.** `start` loading receptionists, `doctor`, `token show|rotate` (F3a); settings, adapters (F4, F5); the interactive wizard (F6); `receptionist remove` and `backup` (E4); the default policy row (E2); `jobs` table (E2).

**Commit (squash message).** Add the instance home, registry and per-receptionist SQLite store with migrations, init and receptionist add and list.

**Suggested stories.** See Part 10 (`f2-slug-paths` and `f2-store-migrate` carry the `security:plan-audit` scope per the vertical plan).

---

### Phase F3a: Start, status, auth, listeners, `doctor` and token commands

**Slice F3a.** Branch `feat/cardea-s0-f3a-service`. **Depends on:** F2. **Goal:** `start` loads every healthy receptionist; `/api/v1/status` lists them behind the operator token; the public listener exists but is off and empty; `doctor` names every blocking problem; the token can be shown and rotated. **Closes:** R0.3 (doctor, start, Node check, token, port-in-use), R0.5 (zero receptionists healthy; loose modes blocking), R0.7 (all), R0.6 first bullet.

**Concerns here.** `trust-boundary` and `guest-leak-prevention`: operator and public listeners are separate Fastify instances, the public file imports no store, registry, capability or adapter module, nothing is served. `receptionist-scoping`: one receptionist resolved at a time; `SystemStore` unreachable from `http/` and `adapters/`. `conservative-automation`: a blocked receptionist degrades alone. `easy-standalone-setup`: start and doctor errors name the fix; `start` prints "Not connected to any channel yet: this version cannot take calls" so a newcomer is not left wondering. `documentation`: README service section, `.env.example` notes.

**Files (CREATE).**
- `apps/receptionist/src/http/public.ts` (separate Fastify, off unless `CARDEA_PUBLIC_PORT`, serves nothing; `createPublicServer({ mount })` takes an injected `mount` function that is a no-op here), `src/http/auth.ts` (bearer hook, constant-time compare), `src/http/routes/status.ts`, `src/core/doctor.ts` (checks), `src/core/listen-config.ts` (resolves and validates both listeners' host and port), `src/cli/commands/{start,doctor,token}.ts`.
- `apps/receptionist/test/{http/{auth,listeners,status,public-empty},core/doctor,boundary/store-imports,boundary/public-imports}.test.ts`, `test/http/operator-routes.snapshot.json`.
- **MODIFY:** `src/core/main.ts` (loads receptionists from the registry per request and accepts `CARDEA_HOST=0.0.0.0`; the composition root is the only place that will later call `mount`), `src/cli/main.ts` (`start` requires an initialized home), `src/home/token.ts` (`rotate`, header file), `src/log/audit.ts` (kinds `token_rotated`; `system_audit` public-listener row), `scripts/verify`, `README.md`, `.env.example`.

**Interfaces.**

```ts
interface DoctorFinding { level: "ok" | "note" | "warn" | "fail"; message: string; fix?: string }   // moves to the engine in F4
runDoctor(ctx: { home: HomePath; env: NodeJS.ProcessEnv }): Promise<DoctorFinding[]>   // exit non-zero if any fail
// GET /api/v1/status  (bearer)  ->  { receptionists: [{ slug, brand, state: "ready"|"blocked", reason? }] }
// public listener: createPublicServer(opts: { mount?(app: FastifyInstance): void }): FastifyInstance
//   no routes of its own; imports no store, registry, capability or adapter module; the mount hook is injected by the composition root
```

`doctor` checks: Node version; FTS5 (warning); `foreign_keys`; home writable and not in a git tree; modes of `.db`, `-wal`, `-shm`, `secrets.env` (loose is a blocking `fail`, never a warning); port free; orphan registry row and orphan directory; non-loopback bind (note: port must not be published to the internet; a `warn` when `CARDEA_HOST` is `0.0.0.0` and `CARDEA_IN_CONTAINER` is not `1`); `CARDEA_PUBLIC_BASE_URL` when the public listener is on (`fail` if it is set and is not an `https` URL without credentials, query or fragment; `warn` if unset); missing hooks (note). Absent optional items ("no LLM key", "no calendar") are notes. Commands: `cardea doctor [--json]`, `cardea start`, `cardea token show [--header-file <path>]`, `cardea token rotate`. Env: `CARDEA_PUBLIC_PORT` (unset by default), `CARDEA_PUBLIC_HOST` (default `127.0.0.1`, separate from `CARDEA_HOST`), `CARDEA_PUBLIC_BASE_URL` (unset by default; F5 stores the same value as an install-level setting, and next epic's `numbers.bind` needs it).

**Behaviours and tests.**
- B3.1 Given a request to an operator route other than `/health` without the token, then 401. [`http/auth.test.ts` > "401 without the token"]
- B3.2 Given repeated failed authentication, then the log holds no token, compare is constant-time (helper test) and a bearer token is not accepted on a public route. [`auth.test.ts` > "failed auth is logged without the token"; "bearer is not accepted on the public listener"]
- B3.3 Given `/public/*` or `/webhooks/*` on the operator listener, then 404; operator routes on the public listener, then 404. [`listeners.test.ts` > "wrong listener returns 404"]
- B3.4 Given both listeners set to one port, when the service starts, then it refuses. [`listeners.test.ts` > "refuses one port for both"]
- B3.5 Given `CARDEA_PUBLIC_PORT`, when the service starts, then a `system_audit` row and a startup log line record it, and the public listener's source imports no store, registry, capability or adapter module (the test fails on any specifier that resolves to `store/`, `adapters/`, `capabilities`, the registry or the resolver). [`listeners.test.ts` > "enabling the public listener is audited"; `boundary/public-imports.test.ts` > "public listener imports nothing it must not"; "public module cannot import capabilities or the registry"]
- B3.6 Given `http/` and `adapters/`, then they cannot import `SystemStore`. [`boundary/store-imports.test.ts` > "http and adapters cannot reach SystemStore"]
- B3.7 Given nothing configured and the network off, when `start` runs, then it starts healthy; with no receptionists it reports zero. [`http/status.test.ts` > "starts healthy with nothing configured"]
- B3.8 Given an initialized home with two receptionists, when `start` runs, then it prints the URL and one line per receptionist and `/api/v1/status` lists both as ready. [`status.test.ts` > "lists every healthy receptionist"]
- B3.9 Given a service already on the port, when `start` runs again, then the bind fails and it refuses. [`listeners.test.ts` > "second start refuses on the bind"]
- B3.10 Given `doctor` cases (Node, FTS5, `foreign_keys`, home in checkout, loose modes on each file kind, port in use, orphan row, orphan directory), then each names the problem and the fix and blocking ones exit non-zero; optional absences are notes. [`core/doctor.test.ts` > one test per case]
- B3.11 Given `token rotate`, then the old token stops working and an audit row is written; given `token show --header-file`, then the file is 0600 and holds an `Authorization` header. [`cli/token.test.ts` > "rotate invalidates the old token"; "header file is 0600"]
- B3.14 Given `start` with no channel adapters, then its output says calls are not available yet. [`cli/start.test.ts` > "start says no channel is connected yet"]
- B3.15 Given `CARDEA_PUBLIC_HOST` unset, then the public listener binds `127.0.0.1`; given both listeners resolving to the same port after defaults, then startup refuses; given a wildcard address (`0.0.0.0` or `::`) on one listener and the same port on a specific address on the other, then startup refuses; given a port value that is not an integer from 1 to 65535, then startup refuses naming the variable. [`listeners.test.ts` > "public host defaults to loopback"; "refuses equal ports after resolution"; "refuses wildcard against specific on one port"; "validates port values"]
- B3.16 Given `token show` with stdout that is not a terminal and no `--header-file`, then it refuses; given a terminal, then it asks for a typed confirmation before it prints; given `--header-file`, then it refuses a symlink, a path inside a git work tree and an existing file it did not create, and otherwise writes the file at 0600. [`cli/token.test.ts` > "refuses stdout when not a terminal"; "asks for typed confirmation"; "header file refuses symlink, git tree and foreign file"]
- B3.17 Given the public Fastify instance, then it has zero routes, and every path and method returns 404 with one fixed body and no `server` or version header; given the operator listener, then its route inventory equals the snapshot (`/health` and `/api/v1/status`, GET only); given the public listener is enabled, then the audit row and the log line are written before `listen` is called, and a failed audit write aborts startup. [`http/public-empty.test.ts` > "public instance has zero routes and a fixed 404"; `http/status.test.ts` > "operator route inventory matches the snapshot"; `listeners.test.ts` > "audit is written before listen; a failed write aborts"]
- B3.18 Given the compare helper, then both sides are hashed with SHA-256 and compared with `timingSafeEqual`, and unequal lengths do not throw; given an `Authorization` header with a scheme other than `Bearer`, then 401; given a token in a query string or a cookie, then 401 and the token is not logged; given `token rotate` against a running service, then the next request is checked against the new token (the token file is re-read when its modification time changes). [`http/auth.test.ts` > "compare hashes then timingSafeEqual and never throws"; "only the Bearer scheme is accepted"; "token in a query string or cookie is rejected"; "rotate takes effect on a running service"]
- B3.19 Given the public listener on and `CARDEA_PUBLIC_BASE_URL` unset, then `doctor` warns; given a value that is not an `https` URL, or holds credentials, a query or a fragment, then `doctor` fails naming the fix. [`core/doctor.test.ts` > "public base url is checked when the public listener is on"]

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
```

**Deferred.** Adapters or settings in `doctor` or status (F4, F5); any public route, the receptionist-binding lookup, raw-body access and websocket upgrade (the next epic, see Part 9); read-only adapters and settings routes (UI epic); the container (F3b).

**Commit (squash message).** Run the service: start and status behind a bearer token, an empty public listener that is off, doctor and token commands.

**Suggested stories.** See Part 10 (`f3-listeners-auth`, `f3-token-cmds`, `f3-doctor`, `f3-start-status`).

---

### Phase F3b: The Dockerfile and the local container check

**Slice F3b.** Branch `feat/cardea-s0-f3b-container`. **Depends on:** F3a. **Goal:** the same service runs from a container built by the repository's Dockerfile on a local machine, with no published port, and CI proves it. The Dockerfile and the local container run are in this epic (D24); compose, the hosting guide and image publishing belong to the next epic. **Closes:** R0.10 (Dockerfile, `.dockerignore`, local run, `container-check`).

**Concerns here.** `generic-core`: the image holds no `.env*`, `.git`, `.pHive`, `secrets.env`, database or key file. `pr-and-release-process`: `container-check` joins `verify` and CI. `trust-boundary`: no secret in any layer or build argument. `documentation`: README container section, one container per volume.

**Files (CREATE).** `Dockerfile`, `.dockerignore`, `scripts/container-check`, `apps/receptionist/test/container/dockerfile.test.ts`. **MODIFY:** `.github/workflows/ci.yml` (`CARDEA_REQUIRE_CONTAINER=1`), `.github/dependabot.yml` (add `docker` ecosystem), `scripts/verify` (adds `container-check`), `README.md` (container run, one container per volume), `.env.example`.

**Dockerfile requirements (the operator's list, plus the security review).**
- Base image `node:24-slim` pinned by the multi-arch index digest (`@sha256:...`) in both stages; the story records how the digest was obtained and Dependabot refreshes it.
- Multi-stage: a build stage runs `npm ci --ignore-scripts` and `npm run build`; the runtime stage copies both package manifests, the lockfile and the built `dist/` of both packages (the application's dependency on the engine is an installed package) and runs `npm ci --omit=dev --ignore-scripts`.
- Explicit numeric non-root user `USER 10001:10001`; `/data` is created and owned by that user in the image so a first-use named volume inherits the owner (a bind mount does not; the README says to use a named volume or `chown 10001`).
- Run with a read-only root and tmpfs `/tmp`, all capabilities dropped and no privilege gain: `--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges`; `TMPDIR=/tmp`.
- `/data` is the instance home (`CARDEA_HOME=/data`) and a `VOLUME`.
- `HEALTHCHECK` uses the container's own node: `node -e "fetch('http://127.0.0.1:8752/health')..."`, exit code from the response; no curl or wget installed.
- `.dockerignore` excludes `.env*`, `.git`, `.pHive`, `node_modules`, `**/dist`, tests, docs, `.github`, `secrets.env`, `*.db*`, `.npmrc` and `*.pem`.
- No `ARG` or `ENV` has a secret-shaped name (`token`, `secret`, `key`, `pass`, `credential`) and no `COPY` takes a secret path.
- The image sets `CARDEA_HOST=0.0.0.0` and `CARDEA_IN_CONTAINER=1`; the code default stays `127.0.0.1`. No port is published by default: no `EXPOSE`-driven publishing, no `-p` in any documented run command. The README states one sentence on publishing: if a port must be published, publish it only as `-p 127.0.0.1:8752:8752`.
- `PATH` includes `/app/node_modules/.bin`, `ENTRYPOINT ["cardea"]`, `CMD ["start"]`, so `docker run IMAGE init ...` and `docker exec C cardea token show ...` work.
- One container per volume: documented, with `init` run as a separate `docker run --rm` against the same volume. The bind guard does not protect two containers (separate network namespaces); the accepted risk is recorded in the README, the Dockerfile comments and Part 8 (defaults taken).

**What the next epic will hit in this Dockerfile (D24).** The notes below go into the Dockerfile comments and `docs/handoff-epic-2.md`; none is built here. Local STT, TTS and LLM models need weights on the `/data` volume and a writable cache directory that is not the read-only root (a cache path under `/data`, set by environment); audio buffers need a tmpfs sized for them, so the documented `--tmpfs /tmp` gets a size option; calls to three phone, three voice and three model providers need egress, which the no-published-port rule does not restrict; provider webhooks need either a published port bound to loopback behind a reverse proxy or a tunnel, which is a deployment choice the hosting guide makes. The read-only root, the numeric user and the dropped capabilities stay.

**Interfaces.** None new. `container-check` is a script, not a library.

**Behaviours and tests.**
- B3.12 Given the Dockerfile, when linted, then the base carries a digest, there is more than one `FROM`, both `npm ci` lines use `--ignore-scripts`, the runtime stage runs `npm ci --omit=dev`, `USER` is numeric and not 0, a `HEALTHCHECK` uses node and fetch, and `.dockerignore` lists `.env*`, `.git`, `.pHive`. [`container/dockerfile.test.ts` > one test per rule; needs no engine]
- B3.13 Given a container engine, when `container-check` runs, then: the image builds; `init` runs against a named volume; `start` runs with `--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges` and no `-p`; the healthcheck command succeeds from inside; `/api/v1/status` returns 401 without and 200 with the token from inside; the process uid is 10001 and `/data` files belong to it with modes held; `.env*`, `.git`, `.pHive` are absent from the image; the container and volume are removed. [`scripts/container-check`; fails in CI when no engine]
- B3.20 Given the Dockerfile and `.dockerignore`, then `.dockerignore` also lists `secrets.env`, `*.db*`, `.npmrc` and `*.pem`; no `ARG` or `ENV` has a secret-shaped name; no `COPY` takes a secret path; the runtime `npm ci` has `--omit=dev --ignore-scripts`; and the README publishes a port only in the form `-p 127.0.0.1:8752:8752`. [`container/dockerfile.test.ts` > "dockerignore lists secret files"; "no secret-shaped ARG or ENV"; "no COPY of a secret"; "README publishes only to loopback"]
- B3.21 Given the built image and a token created in the check, when `container-check` runs `docker history` and inspects every layer's contents, then the token string appears in no layer, history entry or image config. [`scripts/container-check` > "token absent from every layer"]

**Demonstrate.**

```
docker build -t cardea:dev . && docker volume create cardea-data
docker run --rm -v cardea-data:/data cardea:dev init --yes --receptionist studio --brand "Example Studio" --blurb "Design consulting."
docker run -d --name cardea --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges -v cardea-data:/data cardea:dev     # no -p
docker exec cardea cardea token show --header-file /tmp/auth.hdr
npm run container:check                          # all of the above, checked from inside, then torn down
```

**Deferred.** Compose, the hosting guide, image publishing and a reverse proxy (the next epic's hosting slice); local model weights and the cache path (the next epic's voice stories).

**Commit (squash message).** Add a hardened Dockerfile and a local container check to verify and CI.

**Suggested stories.** See Part 10 (`f3-dockerfile`, `f3-container-check-ci`).

---

### Phase F4: The adapter mechanism and the secrets capability

**Slice F4.** Branch `feat/cardea-s0-f4-adapter-mechanism`. **Depends on:** F3b. **Gate:** `security:plan-audit` complete before merge. **Goal:** the mechanism exists in the engine and is visible in the application: ten capability ids, a descriptor with a version number, a scoped handle, a registry with build rules, a resolver with a drain rule, the secret key grammar and encoding, the channel-agnostic `Transport` port as types, `secrets.local` as the first real adapter, adapter checks in `doctor`, a generic conformance harness, and a reuse proof that imports nothing from `apps/`. **Closes:** R0.14 (registry rules, descriptor, `adapters list`, resolver, per-receptionist isolation, import graph, doctor), R0.6 bullets 2 and 3, R0.17 bullet 3.

**Concerns here.** `engine-boundary`: mechanism written against a generic `Scope`; no receptionist word in the engine; `Transport` has no `node:` import. `trust-boundary`: secrets never in LLM context; the scope exposes no registry, resolver, other capability or scope; adapters cannot import the core. `receptionist-scoping`: per-scope instances and keys. `standalone-and-pantheon-modes`: `secrets.local` real and tested, nothing Pantheon. `conservative-automation`: `unavailable` instead of a throw. `easy-standalone-setup`: every adapter must have wizard steps and a `doctor` check or the registry refuses to build. `documentation`: first part of `docs/adapters.md`, including the paper `calls` adapter.

**Files (CREATE).**
- Engine: `packages/conversation/src/capabilities/{ids,descriptor,scope,secret-keys,secrets,registry,resolver}.ts` (`secrets.ts` is the `secrets` capability contract and `ScopedSecrets`: `get`, `set`, `delete`), `src/transport.ts` (the `Transport` port, types only), `src/wizard-types.ts` (`WizardStep`, `WizardField`, `Answers`, moved up from F6 so the descriptor type compiles), `src/doctor-types.ts` (`DoctorFinding`, `DoctorContext`), `src/testing/{test-adapters,conformance}.ts` (secret-bearing adapter, failing adapter, draining adapter, a toy capability; `defineConformance`), `test/{registry,secret-scope,secret-keys,handle-exposure,resolver,reuse-proof,transport-types,conformance,testing-entry}.test.ts`. **MODIFY** `src/index.ts`, `src/testing/index.ts`.
- Application: `src/capabilities.ts` (the five application ids and the combined ten), `src/adapters/secrets-local.ts`, `src/adapters/index.ts` (the static list), `src/core/scopes.ts` (builds a `Scope` per receptionist), `src/cli/commands/adapters.ts`, `test/adapters/{secrets-local,doctor-aggregation,adapters-cli}.test.ts`, `test/core/scopes.test.ts`, `test/boundary/{adapter-imports,no-dynamic-loading}.test.ts`.
- `docs/adapters.md` (first part: capabilities, descriptor, scope, key grammar, trusted in-process code, no dynamic loading, "core mounts adapter routes; the public module never sees adapters", boundary tests are lint, not a sandbox, and a half-page paper `calls` adapter, below). **MODIFY:** `apps/receptionist/src/core/doctor.ts` (imports `DoctorFinding` and `DoctorContext` from the engine and drops its local definitions; adapter findings, install-default use), `src/core/main.ts`, `README.md`, `scripts/docs-check.mjs` (adds the new required sentences).

**Interfaces.**

```ts
interface RouteTemplate { kind: "http" | "ws"; method: "GET" | "POST"; pathSuffix: string; rawBody?: true }   // types only
interface AdapterDescriptor<C extends string> {
  descriptorVersion: 1;                                                     // the registry rejects any other value; no adapter lives outside this repository
  id: `${C}.${string}`; capability: C; title: string; summary: string; firstParty: boolean; needsStorage?: boolean;
  routes?: readonly RouteTemplate[];                                        // static templates only; rejected in this version
  settingsVersion: number; settingsSchema: ZodObject<any>;                  // strict
  secrets: { name: string; purpose: string; required: boolean; receptionistOnly?: boolean }[];
  wizardSteps: WizardStep[];  doctor(ctx: DoctorContext): Promise<DoctorFinding[]>;
  create(scope: Scope, settings: unknown): Promise<unknown>;                // one singleton instance per receptionist and revision
}
interface Scope { id: string; displayName: string; secrets: ScopedSecrets; dir: string; storage?: ScopeStorage }   // a frozen object of closures; no list, no registry, no resolver
interface ScopedSecrets { get(name: string): Promise<Secret | undefined>; set(name: string, value: Secret): Promise<void>; delete(name: string): Promise<void> }   // declared names only
interface Transport { readonly inbound: AsyncIterable<Uint8Array>; send(frame: Uint8Array): Promise<void>; close(): Promise<void>; readonly signal: AbortSignal }   // types only; no node: import
createRegistry(opts: { capabilities: readonly string[]; adapters: readonly AdapterDescriptor<string>[] }): Registry   // throws naming the adapter
createResolver(opts: { registry; choose(scopeId, cap): { adapterId; settings; revision } | null; scopeFor(scopeId): Scope }): Resolver
// resolver.get(scopeId, cap): Promise<{ ok: true; instance } | { ok: false; reason: string }>   never throws
defineConformance<C>(capability: C, suite: (adapter: () => Promise<unknown>, h: Harness) => void): (adapter: AdapterUnderTest, h: Harness) => void   // Harness = { describe, it, expect } passed in by the caller; the engine's testing entry never imports vitest
```

**Route templates and mounting (architect 1).** A route template is a description of a path an adapter will need, not a handler. The handler is resolved per request through the resolver, the same pattern as `guardedPublicReader`, so a swap takes effect on the next request. Mounting is injection: the composition root calls `createPublicServer({ mount })`, so the public module still imports no store, registry, capability or adapter and B3.5 stays valid. In this epic the templates are types only and the registry rejects any adapter that sets `routes`. The next epic reserves: raw-body access for signature checks, websocket upgrade, and a receptionist-binding lookup that is a core function keyed by an opaque route id, not by the slug.

**Lifetime rule (architect 3).** There is no `lifecycle` field. One singleton instance per receptionist owns its sessions. `dispose()` must drain: stop accepting new work and let live sessions finish before it resolves. The resolver calls `dispose()` on the old instance after a revision change and hands new work to the new instance.

**Secret key grammar and encoding.** A key is `<scope>/<adapter-id>/<NAME>`. Scope is a receptionist slug (`[a-z0-9-]{1,32}`, no leading hyphen) or the reserved `_install`; slugs contain no underscore, so `_install` cannot collide with one. Adapter id matches `[a-z]+\.[a-z0-9-]+`. `NAME` matches `[A-Z][A-Z0-9]*(_[A-Z0-9]+)*` (no double underscore, no trailing underscore). The environment variable and `secrets.env` line name is `CARDEA_SECRET__<scope>__<adapter>__<NAME>` where, inside the scope and adapter components, `-` is written `_H`, `.` is written `_P`, `_install` is written `_X`, and other characters are upper-cased; `_` appears only as the start of one of these escapes, so decoding is unambiguous and the encoding is injective. A key that fails the grammar, and any name or value holding a newline, NUL, `=` or `/`, is rejected before it is written.

**Behaviours and tests.**
- B4.1 Given the registry, when built with a wrong id prefix, a duplicate id, settings with no wizard steps, no `doctor`, `needsStorage` on a non-first-party adapter, or a spec using the reserved operator-token name, then each is rejected naming the adapter. [`registry.test.ts` > six tests, one per rule]
- B4.2 Given two test adapters, when one resolves the other's secret name, then it is refused; a name not in the adapter's own specs is refused; the operator-token name is refused. [`secret-scope.test.ts` > "adapter reads only its declared names"; "operator token name is reserved"]
- B4.3 Given a spec without `receptionistOnly`, when the receptionist has no own key, then the install default is read; with `receptionistOnly` it is never read; `doctor` lists every install-default use. [`secret-scope.test.ts` > "install default only when allowed"; `adapters-cli.test.ts` > "doctor lists install-default use"]
- B4.4 Given the scope and the `doctor` context, then they expose no registry, resolver, other capability or other scope, are frozen objects of closures with no `list` or enumeration method, and a hostile adapter that tries to reach them fails (type test and runtime key check). [`handle-exposure.test.ts` > "scope and doctor context expose nothing else"; "hostile adapter cannot reach the registry"]
- B4.5 Given a resolver, then it creates once and reuses; a revision change rebuilds and disposes the old instance; a creation failure returns `unavailable` with a reason; two scopes get separate instances. [`resolver.test.ts` > four tests with those names]
- B4.6 Given a registry built inside the engine package for a toy capability with a non-receptionist scope, then it works while importing nothing from `apps/`. [`reuse-proof.test.ts` > "another product can build its own registry"]
- B4.7 Given `adapters list`, then ten capabilities appear, `secrets.local` is listed, and each other capability says "not available in this version". [`adapters-cli.test.ts` > "lists all ten capabilities"]
- B4.8 Given an adapter `doctor` that throws, when `doctor` runs, then it is a warning and the run completes; no adapter check uses the network. [`doctor-aggregation.test.ts` > "a throwing check becomes a warning"]
- B4.9 Given `secrets.local`, then it resolves from environment, `*_FILE` and 0600 files, refuses a loose-mode file, and no secret reaches a log, audit row or `adapters show` output. [`secrets-local.test.ts` > "never leaks a secret"; "refuses loose modes"]
- B4.10 Given `adapters check studio secrets`, then it runs the adapter's doctor plus a resolve, set and delete of a probe name through the resolver. [`adapters-cli.test.ts` > "check performs a probe round trip"]
- B4.11 Given the key grammar, then the pair `a-b/x.y/N` against `a/b-x/y.N` and the pair `a-b/x.y-z/N` against `a-b/x.y/Z_N` either fail the grammar or encode to distinct names, `_install` encodes to a name no slug can produce, every encoded name decodes to the key it came from, and a newline, NUL, `=` or `/` in a name, scope or value is rejected. [`secret-keys.test.ts` > "collision pairs resolve to distinct keys"; "install scope cannot collide with a slug"; "encoding round-trips"; "forbidden characters are rejected" (parameterised)]
- B4.12 Given the application's `adapters/` directory, then no file imports from `core/`, `http/`, `cli/`, `home/`, `store/` (except the storage port type) or the registry and resolver modules; and given the composition root, then it is the only module that constructs the registry and resolver (a test fails on any other `createRegistry` or `createResolver` call outside `core/main.ts` and tests). [`boundary/adapter-imports.test.ts` > "adapters cannot import the core"; "only the composition root builds the registry and resolver"]
- B4.13 Given a `Scope` built for receptionist `studio` and adapter `secrets.local`, then `scope.dir` is `receptionists/studio/adapters/secrets.local` under the home, created 0700, its realpath is inside that directory, and it is never the receptionist root or a sibling adapter's directory; a symlink in the path makes `scopeFor` fail. [`core/scopes.test.ts` > "scope dir is the per-adapter directory"; "symlinked scope dir is refused"]
- B4.14 Given `apps/receptionist/src`, then no file contains `import(`, `require(`, a `readdir`-based discovery of adapters or an adapter path read from the environment; the docs-check string "no dynamic loading" is present in `docs/adapters.md`. [`boundary/no-dynamic-loading.test.ts` > "adapters are registered statically"; docs-check]
- B4.15 Given an adapter descriptor with `routes` set to anything but `undefined`, then `createRegistry` throws "routes not supported in this version" naming the adapter. [`registry.test.ts` > "routes are rejected in this version"]
- B4.16 Given every CLI command and settings path, then none changes the `secrets` adapter (it is fixed to `secrets.local`); given a descriptor for any `secrets.*` id with `firstParty` false, then the registry rejects it; given `ScopedSecrets.set` or `delete` on an undeclared name, or on the operator-token name, then it is refused and nothing changes; given a `doctor` finding that holds a secret value, then it passes through `redact()` before display. [`secret-scope.test.ts` > "set and delete act only on declared names"; `registry.test.ts` > "non-first-party secrets adapter is rejected"; `adapters-cli.test.ts` > "no command changes the secrets adapter"; `doctor-aggregation.test.ts` > "findings are redacted"]
- B4.17 Given a test adapter whose instance holds an open session and a revision change, when the resolver replaces it, then the old instance's `dispose()` is called and stays pending, the open session keeps receiving and sending, new `get` calls return the new instance, and `dispose()` resolves only after the last session closes. [`resolver.test.ts` > "a disposed-while-busy instance keeps serving open sessions after a revision change"]
- B4.18 Given a descriptor with `descriptorVersion` other than 1 or missing, then `createRegistry` rejects it naming the adapter. [`registry.test.ts` > "unknown descriptor version is rejected"]
- B4.19 Given `src/transport.ts`, then it compiles with no import of any `node:` module, an object literal can implement `Transport` with an async generator and an `AbortController`, and the engine boundary test (B0.4, B0.6) still passes. [`transport-types.test.ts` > "Transport is implementable with web globals only"]
- B4.20 Given the engine entry, then `DoctorFinding`, `DoctorContext`, `WizardStep`, `WizardField` and `Answers` are exported from `@cardea/conversation`, the application's `doctor.ts` imports the first two from there, and no local copy remains. [`conformance.test.ts` > "shared types are exported from the engine"; `boundary/engine-entry.test.ts` > "doctor uses the engine's finding type"]
- B4.21 Given `defineConformance("toy", suite)`, when it is run against three toy adapters, then the one suite executes three times with the adapter under test as its argument and a failing adapter fails only its own run. [`conformance.test.ts` > "one suite runs against three adapters"]
- B4.22 Given `src/testing`, then no file imports `vitest` at runtime or in types; helpers take the harness as a parameter. [`testing-entry.test.ts` > "testing entry does not import vitest"]
- B4.23 Given `docs/adapters.md`, then it holds a half-page paper `calls` adapter: a Twilio-shaped adapter written against the F4 types (descriptor, route templates, secrets, drain rule, `Transport`) with a list of the gaps it found; the gaps are an input to the plan audit and to the next epic's planning. [docs-check > "adapters.md has the paper calls adapter and its gap list"]
- B4.24 Given `docs/adapters.md`, then docs-check finds "core mounts adapter routes; the public module never sees adapters", "no dynamic loading", "lint, not a sandbox", "not secure erase", "trusted in-process code" and "no adapters outside this repository". [docs-check > "adapters.md carries the required statements"]

**Demonstrate.**

```
cardea adapters list                             # ten capabilities; secrets.local; the rest "not available in this version"
cardea adapters show secrets.local               # schema, declared secrets, wizard steps, doctor
cardea adapters check studio secrets             # doctor findings and a probe round trip
cardea doctor                                    # now includes adapter findings and install-default use
npm test -w @cardea/conversation                 # mechanism, key grammar, scope isolation, drain rule, reuse proof
```

**Deferred.** Settings, memory capability and any adapter but `secrets.local` (F5); contracts and adapters for `numbers`, `calls`, `stt`, `tts`, `llm`, `calendar`, `email` (the next epic) and `meetings` (E3); route mounting, the receptionist-binding lookup, raw-body access and websocket upgrade (the next epic); every `Transport` implementation. Route templates and `Transport` stay types only.

**Commit (squash message).** Add the adapter mechanism, the Transport port and the secrets contract to the conversation engine package and the secrets.local adapter in the application.

**Suggested stories.** See Part 10 (`f4-engine-types`, `f4-paper-calls-adapter`, `f4-registry-resolver`, `f4-secrets-local`, `f4-conformance-testing`, `f4-adapters-cli-doctor`, `f4-adapters-doc`).

---

### Phase F5: Settings model, memory interface, built-in adapter and the swap proof

**Slice F5.** Branch `feat/cardea-s0-f5-settings-memory`. **Depends on:** F4. **Goal:** each receptionist records a type, a level, response rules and an adapter per capability; a person can show and change them; memory is served by `memory.builtin` persisted in the receptionist's own file; a swap between two memory adapters on a running service is proven; an install-level `public_base_url` setting exists; an F2 home is upgraded in place. **Closes:** R0.15 (all but the wizard-created `internal-call-centre` bullet), R0.8 (all), R0.14 swap bullet, R0.13 adapters-doc bullet, R0.4 different-adapters bullet.

**Concerns here.** `receptionist-scoping`: settings, `adapter_kv` (keys namespaced per adapter) and memory per file; swap on A leaves B unchanged. `trust-boundary` and `guest-leak-prevention`: the guarded public reader strict-parses `PublicEntry`, fails closed, is fetched per request. `conservative-automation`: `may_respond` false by default, confirmation to raise and to change an adapter, unknown stored adapter blocks only that receptionist. `engine-boundary`: memory contract, `PublicEntry`, `memory.builtin` and the in-memory `ScopeStorage` live in the engine; SQLite-backed storage lives in the application. `standalone-and-pantheon-modes`: builtin is real. `documentation`: `docs/adapters.md` completed.

**Files (CREATE).**
- Engine: `src/memory/{contract,public-entry,public-reader,builtin}.ts`, `src/public.ts` (the optional `@cardea/conversation/public` entry: `PublicEntry`, `PublicKnowledgeReader`, `guardedPublicReader`; the root entry does not export them, so another product that wants only the mechanism does not carry them), `src/trust/no-tools.ts`, `src/testing/{memory-conformance,memory-test-adapter,storage}.ts` (the conformance suite is built with `defineConformance` and takes the harness as a parameter), `test/{memory-conformance,public-reader,public-entry,no-tools,entries}.test.ts`.
- Application: `src/settings/{schema,presets,service,install}.ts` (`install.ts`: the install-level document, first key `public_base_url`), `src/store/storage.ts` (SQLite `ScopeStorage` over `adapter_kv`, every key namespaced by adapter id), `src/store/migrations/registry/0002_install_settings.sql` (`install_settings`), `src/store/migrations/receptionist/0002_settings.sql` (`settings`, `adapter_kv`, `meta.settings_revision`), `src/cli/commands/settings.ts`, `test/{settings,store,swap}/*.test.ts`.
- **MODIFY:** `packages/conversation/package.json` (`exports` gains `./public`), `src/adapters/index.ts` (registers `memory.builtin`), `src/core/main.ts` (`choose` from settings; wraps the reader with `guardedPublicReader`), `src/core/init.ts` (seeds settings), `src/log/audit.ts` (`settings_changed`, `adapter_changed`, `install_setting_changed`), `src/cli/commands/adapters.ts` (`--capability`), `docs/adapters.md`, `scripts/smoke` (adds `settings show`), `README.md`.

**Interfaces.**

```ts
interface MemoryCapability { put(key: string, value: unknown, visibility?: "public" | "private"): Promise<void>;
                             get(key: string): Promise<unknown | undefined>; public(): PublicKnowledgeReader }   // unstable
guardedPublicReader(getMemory: () => Promise<MemoryCapability | undefined>): PublicKnowledgeReader   // per request, strict parse, fail closed
type NoToolsMarker = { readonly __noTools: true }     // epic 2's llm contract must take this for untrusted text
// exported from "@cardea/conversation/public" only; a closed Zod .strict() object, pinned by a snapshot test
type PublicEntry = { id: string /* 1-64 chars, [a-z0-9-] */; kind: "faq" | "offer" | "info"; title: string /* max 200 */;
                     body: string /* max 4000 */; updated_at: string /* ISO 8601 date */ }
// ScopeStorage keys are stored as `<adapter-id>/<key>`; an adapter can address only its own prefix
// install-level document: { public_base_url?: string }   // https URL, no credentials, query or fragment
// settings document: { settings_version, type, level: "basic"|"responding", response_rules: { version, may_respond, ...unknown },
//                      adapters: Record<capabilityId, { id, settings } | null> }
```

Commands: `cardea settings show <slug> [--json]`, `settings set <slug> <key> <value> [--yes]`, `settings adapter <slug> <capability> <adapter-id|none> [--yes]`, `settings install show|set public_base_url <url>`. A change of adapter prints a confirmation that names what happens (the old adapter's data stays at rest where it is and is not read, and the new adapter receives all writes from now on); `--yes` skips the prompt and records `confirmed_via: yes-flag` in the audit row, an interactive confirmation records `prompt`. Type presets (code data): `incoming-calls` (basic), `full` (responding), `internal-call-centre` (responding, memory asked and not defaulted).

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
- B5.14 Given `settings install set public_base_url`, then a valid `https` URL is stored in the registry file with an audit row, an invalid one (not `https`, credentials, query, fragment) fails naming the rule, `settings install show` prints it, a stored value is what `doctor` checks when the public listener is on (it replaces `CARDEA_PUBLIC_BASE_URL`, which stays as a fallback), and the registry migration `0002` upgrades an F3a home in place. [`settings/install.test.ts` > "public_base_url is validated, stored and audited"; "doctor reads the stored value"; `store/migration-0002.test.ts` > "registry 0002 upgrades an F3a home"]
- B5.15 Given `settings adapter` for a capability that already has an adapter, then it asks for a confirmation that states the old adapter's data stays at rest unread and the new adapter receives writes, nothing changes without it, and the audit row records `confirmed_via` (`prompt` or `yes-flag`). [`settings/confirmation.test.ts` > "adapter change names data at rest and new writes"; "yes flag is recorded in the audit row"]
- B5.16 Given receptionist creation and the values seeded from its type preset, then one audit row per seeded group is written marked `seeded`. [`settings/audit.test.ts` > "creation and seeded values are audited as seeded"]
- B5.17 Given `PublicEntry`, then its field list is exactly the one above, the schema is a closed Zod `.strict()` object and a snapshot test fails if a field is added, removed or loosened. [`public-entry.test.ts` > "PublicEntry field list is pinned"]
- B5.18 Given a reader result with one malformed entry, then that entry is dropped and the others are returned; given a reader that throws or does not answer within the fixed timeout (2 seconds, a constant in the engine), then the guarded reader returns an empty reader; given any returned entry, then it is a clone and is frozen, so a held reference cannot change what the adapter stores. [`public-reader.test.ts` > "bad entry is dropped, not the whole read"; "throw or timeout yields an empty reader"; "entries are cloned and frozen"]
- B5.19 Given two adapters with the same capability sharing one `ScopeStorage`, when X writes key `k`, then Y reading `k` gets nothing and Y's own `k` is unchanged. [`store/storage.test.ts` > "adapter keys are namespaced per adapter"]
- B5.20 Given the engine's entries, then `PublicEntry`, `PublicKnowledgeReader` and `guardedPublicReader` are exported from `@cardea/conversation/public` and not from `@cardea/conversation`, and a consumer that imports only the root entry carries none of them. [`entries.test.ts` > "public entry and reader are an optional subpath"]
- B5.21 Given `docs/adapters.md`, then docs-check finds the sections on settings, the memory contract, the swap rule, the install-level `public_base_url` and the guarded reader. [docs-check > "adapters.md is complete"]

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

**Suggested stories.** See Part 10 (`f5-swap-proof` carries `security:impl-audit`).

---

### Phase F6: Wizard framework, `receptionist add` through the wizard and the extension proof

**Slice F6.** Branch `feat/cardea-s0-f6-wizard`. **Depends on:** F5. **Goal:** `init` and `receptionist add` are a wizard (three questions, Enter through the rest, or an answers file); adapters contribute their own steps; `settings wizard` reconfigures one capability; a test proves that three adapters of a reserved capability become setup-able by adding adapters and nothing else. **Closes:** R0.16 (all), R0.3 simplest-path bullet, R0.15 `internal-call-centre` bullet, R0.4 remaining bullets, R0.17 bullet 4. The step and field types and `Answers` already live in the engine (F4).

**Concerns here.** `easy-standalone-setup` (the main one): three answers, a timed read-through, README rewritten around the wizard. `trust-boundary`: secret fields go only to `secrets`, never into settings, answers files, logs or audit; answers accept `*_FILE` only. `receptionist-scoping`: add is live without restart; two then six receptionists with different adapters stay separate. `engine-boundary`: step and field types live in the engine (moved there in F4); plan builder, runner and apply are the application's. `generic-core`: `answers.example.yaml` has placeholders only. `documentation`: README, contributor note on shell history.

**Files (CREATE).**
- `apps/receptionist/src/wizard/{plan,runner,answers,apply}.ts`, `src/wizard/steps/core.ts` (identity, type, review, apply, verify), `src/cli/prompt.ts` (`node:readline/promises`, no echo for secrets, output stream injectable for tests), `answers.example.yaml` (repo root).
- Tests: `test/wizard/{plan,runner,answers,apply,rollback,simplest-path,isolation}.test.ts`, `test/wizard/extension.test.ts`, `test/wizard/no-capability-ids.test.ts` (grep test), `test/support/numbers-test-adapters.ts` (three adapters of `numbers`).
- **MODIFY:** `src/cli/commands/{init,receptionist,settings}.ts` (flags map to answers; `settings wizard <slug> [capability]`), `src/core/init.ts`, `docs/adapters.md` (worked example uses the engine test adapter), `docs/contributing.md` (timed read-through procedure), `scripts/smoke` (README commands use the scripted wizard), `README.md` (first run rewritten around the wizard).

**Interfaces.**

```ts
// WizardStep, WizardField and Answers are imported from @cardea/conversation (created in F4)
interface WizardStep { id: string; title: string; help?: string; fields: WizardField[]; when?(answers: Answers): boolean; check?(answers: Answers): string | undefined }
interface WizardField { key: string; kind: "text" | "choice" | "boolean" | "number" | "secret"; label: string; help?: string; default?: unknown; schema: ZodTypeAny }
buildWizardPlan(registry: Registry, preset: TypePreset, answers: Answers): { next: WizardStep | null; unavailable: string[] }   // pure, JSON-serialisable
applyWizard(ctx, answers): Promise<ApplyResult>     // one transaction (profile, settings, audit), then secrets; rollback on failure
```

Plan order: identity (slug, brand, blurb), type, one adapter choice per capability the type asks about that has an adapter, the chosen adapters' steps filtered by `when`, review, apply, verify. A capability with no adapter is one line, "not available in this version", and skipped. Front ends: interactive, `--answers <file>`, `--yes`. An answers file rejects an inline value for a secret field and accepts only a `*_FILE` reference, and runs the token-shaped-value check. A `*_FILE` target must be a regular file, mode 0600, not a symlink, not inside a git work tree and under a size cap; the YAML is read with a safe loader that rejects tags, aliases and anchors and rejects unknown keys. Neither `--yes` nor an answers file can set `may_respond` to true.

**Behaviours and tests.**
- B6.1 Given the wizard, when it builds its plan, then the order is identity, type, adapter choices, adapter steps, review, verify; a capability with no adapter is listed unavailable and skipped; `when` filters; the plan is JSON-serialisable. [`plan.test.ts` > "step order", "unavailable capability is skipped", "when filters", "plan is serialisable"]
- B6.2 Given `--answers` or `--yes`, then nothing is asked on a terminal and the same validation applies; no CLI flag accepts a secret. [`runner.test.ts` > "scripted run asks nothing"; `no-secret-flags.test.ts`]
- B6.3 Given a `secret` field answered with a distinctive fake secret, when the wizard applies, then a sentinel scan of the whole home (every file, including `-wal` and `-shm`), stdout, stderr, the logs and the audit rows finds that value only in the secrets file. [`apply.test.ts` > "sentinel secret appears only in the secrets file"]
- B6.4 Given an answers file with a missing required field, an inline secret or a token-shaped value, then it is rejected naming the field. [`answers.test.ts` > three tests]
- B6.5 Given a failure injected at apply, and a secret-write failure after the database commit, then nothing remains (no receptionist, no partial secrets) and the message names the step. [`rollback.test.ts` > "apply failure leaves nothing"; "secret-write failure after commit leaves nothing"]
- B6.6 Given the simplest path (name, brand, blurb, defaults), then a working receptionist exists with the built-in memory only, and `doctor` then `start` succeed. [`simplest-path.test.ts` > "three answers give a startable receptionist"]
- B6.7 Given type `internal-call-centre`, then the plan requires a memory choice and has no default. [`plan.test.ts` > "internal-call-centre asks for memory with no default"]
- B6.8 Given `settings wizard studio memory`, then only the memory steps run, other settings are unchanged and the result is audited. [`apply.test.ts` > "single-capability wizard touches only that capability"]
- B6.9 **Extension, three adapters.** Given three test-only adapters of `numbers`, each with its own settings schema, a secret field and a `doctor` check, registered in a test registry built through `createRegistry` with the application's own capability list, where the plan has one multi-choice adapter step, conditional steps that differ per choice, and each choice's secret has a different name, when the wizard runs with scripted answers for each choice in turn, then each choice's steps are in the plan, its settings and secret are stored through `secrets.local` and nowhere else, a secret entered for one provider is not readable by another's adapter or visible in its settings, `settings show` and `doctor` report each, and no change was made to wizard, settings, CLI or HTTP code. [`extension.test.ts` > "three numbers adapters are set up by adding adapters alone"; "conditional steps follow the chosen provider"; "secrets do not cross between providers"]
- B6.10 Given every file under `src/wizard`, `src/settings`, `src/cli` and `src/http`, then none names a capability id except through the id list and the preset table. [`no-capability-ids.test.ts` > "no hard-coded capability ids"; must fail if one is planted]
- B6.11 Given two and then six receptionists with different types and adapters, then there is no cross-read or cross-write by id, and `add` is live in a running service without a restart. [`isolation.test.ts` > "six receptionists stay separate"; "add is live"]
- B6.12 Given a person who did not write the README and a fresh clone, then they reach a running receptionist; the time and any stumble are recorded in the PR. [manual, once; Part 8, decision 2]
- B6.13 Given a `*_FILE` answer whose target is group- or world-readable, a symlink, inside a git work tree or larger than the cap, then the answers file is rejected naming the field and the reason. [`answers.test.ts` > "file reference target rules" (parameterised)]
- B6.14 Given an answers file containing a YAML tag, an alias, an anchor or an unknown key, then it is rejected naming the position. [`answers.test.ts` > "yaml is safe-loaded and strict"]
- B6.15 Given `--yes` or an answers file that sets `may_respond` true, then the wizard refuses and the receptionist keeps `may_respond` false. [`runner.test.ts` > "scripted runs can never set may_respond true"]
- B6.16 Given a process kill injected between the database commit and the secret writes, when `init` or `add` is re-run, then no receptionist is left half-made: the partial result is rolled back or completed from the answers, and `doctor` never reports a ready receptionist with a missing required secret. [`rollback.test.ts` > "kill between commit and secrets leaves nothing or completes"]
- B6.17 Given a receptionist whose adapter has a required secret that is missing, then `doctor` reports `fail` ("required secret missing", with the fix); given a rollback, then it deletes only the secrets written by this run and leaves earlier ones. [`core/doctor.test.ts` > "required secret missing is a fail"; `rollback.test.ts` > "rollback deletes only this run's secrets"]
- B6.18 Given the prompt reader with an injected muted output stream, when a secret field is answered, then nothing of the value is written to the stream. [`apply.test.ts` > "secret prompt does not echo"]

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

**Deferred.** A graphical front end (UI epic); setup steps for any real `numbers`, `calls`, `llm`, `stt`, `tts`, `calendar` or `email` adapter (E2, three of each, D24).

**Commit (squash message).** Add the wizard framework: setup assembled from adapter-contributed steps, with interactive and scripted front ends and a test that a new capability is added by an adapter alone.

**Suggested stories.** See Part 10 (`f6-apply-rollback` carries `security:impl-audit`).

---

### Phase F7: Release dry run, handoff and definition of done

**Slice F7.** Branch `feat/cardea-s0-f7-handoff`. Folding F7 into the tail of the F6 PR is an open operator decision (Part 8, decision 3); this outline keeps it as its own phase and PR. **Depends on:** F6. **Goal:** the release path can be exercised without releasing; the next epic has a written handoff; the source layout is recorded. **Closes:** R0.11 pack and version bullets, R0.1 version, R0.13 final check. The pack-and-install test closes the open tarball question of the earlier plan.

**Concerns here.** `pr-and-release-process`: the dry run cannot write (`contents: read` only). `generic-core`: tarballs hold no `.pHive`, tests, scripts or `.env*`. `documentation`: `docs/handoff-epic-2.md`, `.pHive/CONTEXT.md` source layout, a last read of `docs/adapters.md` and the README against the code.

**Files (CREATE).** `.github/workflows/release-dry-run.yml` (`workflow_dispatch` only; runs `verify`, `npm pack` both packages, checks contents, uploads a short-lived artifact), `test/scripts/pack.test.ts` (including the install test), `scripts/audit-exceptions.json` and `scripts/audit-check.mjs` (the `npm audit` exception list, each entry with a reason and an expiry date; `verify` fails on an expired entry), `docs/handoff-epic-2.md` (what the next epic builds, can rely on and must not assume; see Part 9). **MODIFY:** `packages/conversation/package.json` and `apps/receptionist/package.json` (`files` allowlists: `dist/`, `package.json`, `LICENSE`, `README.md`), `test/workflows/lint.test.ts` (adds the dry-run entry to the permission table), `scripts/verify` (runs `audit-check`), `.pHive/CONTEXT.md` (source layout), `docs/contributing.md` (fresh-clone walkthrough in the manual checks).

**Behaviours and tests.**
- B7.1 Given each tarball, then its file list equals the allowlist and holds no `.pHive`, `test`, `scripts` or `.env*`. [`pack.test.ts` > "tarball contents equal the allowlist"]
- B7.2 Given the dry-run workflow, then it is `workflow_dispatch` only, has `contents: read` and no `contents: write`, uses SHA-pinned actions, has no `npm publish`, `gh release`, `git push` or `git tag` step, and references no secret. [`lint.test.ts` > "dry-run cannot write, publish or use secrets"]
- B7.3 Given the dry-run job run once by hand on the branch, then it succeeds and the artifact lists the allowed files. [manual evidence in the PR]
- B7.4 Given the version in all package files, then it is `0.1.0-dev.0` and `GET /health` reports it. [`http/health.test.ts` already; plus `pack.test.ts` > "version is a -dev pre-release"]
- B7.5 Given the definition of done above, then every item is checked in the PR description, including the statement that the foundation reaches no user-visible milestone and that `start` says "this version cannot take calls".
- B7.6 Given `npm pack` of both packages, when the two tarballs are installed into an empty directory, then `cardea version` runs and prints `0.1.0-dev.0`. [`pack.test.ts` > "both tarballs install into an empty directory and cardea version runs"]
- B7.7 Given the unpacked tarballs, when the scan rules of F1a run over them, then they exit 0. [`pack.test.ts` > "scan rules pass over the unpacked tarballs"]
- B7.8 Given the audit exception file, when it holds an entry past its expiry date, then `verify` fails naming the entry; given an unexpired entry, then it suppresses only its advisory. [`scripts/audit-check.test.ts` > "expired exception fails verify"; "exception suppresses only its advisory"]
- B7.9 Given `docs/handoff-epic-2.md`, then it holds the sections named in Part 9 (what the next epic builds, what it can rely on, what it must not assume, the three-suites-before-contracts rule, the Dockerfile notes) and docs-check finds each heading. [docs-check > "handoff has its required sections"]

**Demonstrate.**

```
gh workflow run release-dry-run.yml --ref feat/cardea-s0-f7-handoff    # succeeds; artifact: dist/, package.json, LICENSE, README only
npm pack --dry-run -w @cardea/conversation -w @cardea/receptionist
npm test -- pack workflows
npm run verify
```

**Deferred.** `release.yml`, `scripts/release-gate`, tag, GitHub release, `0.1.0`, SECURITY.md, history scan, compose and image publishing, the `dev` to `main` PR (all E2's hosting and first-release slices). The tarball question is answered here: the application depends on the exact engine version, so installing both tarballs works (B7.6).

**Commit (squash message).** Add the release dry-run job, pack-contents check and the handoff for the conversation-engine epic.

**Suggested stories.** See Part 10 (`f7-pack-install-dryrun`, `f7-handoff-dod`).

## Part 3: Verification Plan

**Per-phase verification.** Every phase runs `npm run verify` locally and in CI. Tests are vitest with temp-directory SQLite and no network; the three network-touching steps are `npm ci`, `npm audit --omit=dev` and `container-check`. Tests run with `CARDEA_TEST=1`, `CARDEA_HOME` and `TMPDIR` set to a scratch directory outside the repository, taken from the environment.

```
F0   Automated: boundary and AST check, secret, health, node-version, sqlite, redact, workflow lint (vitest); verify; CI draft PR.   Manual: older-Node run once.
     Tools: vitest, tsc -b, Biome, TypeScript compiler API.   Platforms: Node 24.15+ on Linux (dev host, CI image).
F1a  Automated: scan (generic path rules, denylist outside the repo), scrub, pre-commit hook script, licence check.   Manual: read of the .pHive diff.
F1b  Automated: guard (stubbed gh, argv only, fail closed, dedupe), docs-check, pre-push hook script, guard workflow lint.   Manual: one throwaway push to dev and the guard issue.
F2   Automated: isolation, slug attacks and contained join, wrong-file guard, migrations, crash injection, adoption checks, modes under umask 022, XDG guard, no-secret-flags; smoke.   Manual: modes with `ls -l`.
F3a  Automated: Fastify inject for auth and listeners, empty public instance, route snapshot, token commands, doctor cases, store-import boundaries.   Manual: the demonstration commands once on a laptop.
F3b  Automated: Dockerfile lint (no engine needed).   Container: container-check (engine + network), including the layer scan for the token.   Manual: the container commands once on a laptop.
F4   Automated: registry rules, key grammar, secret scoping, handle exposure, resolver with drain, Transport types, conformance, adapter import boundary, no dynamic loading, reuse proof, doctor aggregation.   Gate: security:plan-audit complete.
F5   Automated: settings, install setting, migration 0002 (both files), memory conformance (two adapters), guarded reader, namespacing, swap, in-flight, hostile adapter.   Post: security:impl-audit.
F6   Automated: plan, runner, answers (file rules, safe YAML), apply with whole-home sentinel scan, rollback with kill points, three-adapter extension, grep test, isolation at six receptionists.   Manual: timed fresh-clone read-through by a person who did not write the README.   Post: security:impl-audit.
F7   Automated: pack contents, tarball scan, pack-and-install, workflow lint, audit exceptions.   Manual: the dry-run job once; the definition-of-done checklist.
```

No `<figure>` slots: there is no UI in this epic and no wireframe exists.

**Coverage matrix (PRD requirement to test).**

| Requirement | Test type | Tool | Phase |
|---|---|---|---|
| R0.1 health, bind, no-network tests | unit, integration | vitest | F0 |
| R0.2 store, isolation, audit, slug, wrong-file | integration | vitest | F2 |
| R0.3 init, doctor, start, token, Node check | integration, smoke | vitest, `scripts/smoke` | F0 to F3a, F6 |
| R0.4 add, shared brand, different adapters | integration | vitest | F2, F5, F6 |
| R0.5 secrets, home guard, loose modes, answers | unit, integration | vitest | F2, F3a, F6 |
| R0.6 Secret, scope handle, no-tools marker | unit, type test | vitest | F0, F4, F5 |
| R0.7 listeners, 401, 404, one port, audit | integration | Fastify inject | F3a |
| R0.8 memory visibility, reader, conformance | conformance, integration | vitest | F5 |
| R0.9 redaction, strict scan | unit, whole-tree | vitest, `scripts/scan.mjs` | F0, F1a |
| R0.10 Dockerfile, `.dockerignore`, local run | lint, container | vitest, `container-check` | F3b |
| R0.11 CI, workflow lint, guard, dry run, version | workflow lint, stubbed gh, pack | vitest, Actions | F0, F1b, F3b, F7 |
| R0.12 licence, shipping decision | docs-check, scan | vitest | F1a |
| R0.13 docs reconciliation | docs-check, manual | grep, review | F1b, F4, F5, F7 |
| R0.14 adapter mechanism | unit, reuse proof | vitest | F4, F5 |
| R0.15 settings | unit, integration | vitest | F5, F6 |
| R0.16 wizard, extension | unit, integration | vitest | F6 |
| R0.17 package boundary | boundary, reuse, extension | vitest | F0, F4, F6 |

**Security review items and where each is tested.**

| Review item | Test | Phase |
|---|---|---|
| Secret key grammar and injective encoding; `_install` cannot collide with a slug | `secret-keys.test.ts` | F4 |
| Secret keys namespaced; undeclared names refused; two adapters cannot read each other; set and delete only on declared names | `secret-scope.test.ts` | F4 |
| Operator-token name reserved | `registry.test.ts`, `secret-scope.test.ts` | F4 |
| Scope and doctor context expose no registry, resolver or other scope; frozen closures, no list | `handle-exposure.test.ts` | F4 |
| Adapters cannot import the core; registry and resolver built only in the composition root | `adapter-imports.test.ts` | F4 |
| `Scope.dir` is the per-adapter directory, 0700, realpath-contained | `scopes.test.ts` | F4 |
| No dynamic loading; routes rejected in this version; non-first-party `secrets.*` rejected; no command changes the secrets adapter | `no-dynamic-loading.test.ts`, `registry.test.ts`, `adapters-cli.test.ts` | F4 |
| Disposed-while-busy instance keeps serving open sessions | `resolver.test.ts` | F4 |
| Reader strict-parsed, fetched per request, fail closed, hostile adapter; closed `PublicEntry` list; bad entry dropped; clone and freeze; `ScopeStorage` namespaced | `public-reader.test.ts`, `public-entry.test.ts`, `in-flight.test.ts`, `storage.test.ts` | F5 |
| `may_respond` false by default; raising level needs confirmation; adapter change confirmation and `confirmed_via`; seeded rows audited; audit from and to | `confirmation.test.ts`, `audit.test.ts` | F5 |
| Answers files reject inline secrets; `*_FILE` target rules; safe YAML; `--yes` cannot set `may_respond`; whole-home sentinel scan; secret-write rollback and kill case; no echo | `answers.test.ts`, `apply.test.ts`, `rollback.test.ts`, `runner.test.ts` | F6 |
| Public listener enabling is audited before `listen`; it imports no store, registry, capability or adapter; zero routes and fixed 404; route snapshot | `listeners.test.ts`, `public-imports.test.ts`, `public-empty.test.ts` | F3a |
| Constant-time compare; Bearer only; no token in query or cookie; token re-read after rotate; `token show` refusals | `auth.test.ts`, `token.test.ts` | F3a |
| Listener hosts and ports: equal after resolution, wildcard against specific, validation | `listeners.test.ts` | F3a |
| Slug to path: contained join, symlinks refused, exclusive mkdir; adoption checks (instance id, owner, modes, lstat) | `slug.test.ts`, `init-failure.test.ts` | F2 |
| Modes under umask 022; token from CSPRNG written exclusively; XDG default refused under test | `guards.test.ts`, `token.test.ts`, `resolve.test.ts` | F2 |
| Guard uses `env` and argv, minimal permissions, fails closed, Actions app only, deduped | `guard.test.ts`, `lint.test.ts` | F1b |
| Workflow lint: per-workflow permissions, forbidden triggers and commands, SHA pins, timeouts | `lint.test.ts` | F0 |
| Scan covers generic host paths; denylist outside the repo and never printed; tarballs scanned | `scan.test.ts`, `pack.test.ts` | F1a, F7 |
| No CLI option has a secret-shaped name unless it ends in `-file` | `no-secret-flags.test.ts` | F2, F6 |
| Container: numeric user, read-only root, dropped capabilities, no published port, `.dockerignore` secrets, no secret in a layer | `dockerfile.test.ts`, `container-check` | F3b |
| Engine boundary: specifiers and AST identifiers (lint, not a sandbox) | `boundary.test.ts` | F0 |

**What is not verified, and why.** No Pantheon service, real LLM, voice, phone, calendar or email provider (none exists here). No load testing (a handful of calls a day per receptionist, E2 owns latency). The public listener is verified only as "off, empty, 404". The container is verified on one engine on the dev host and one in CI (F3b); Windows and macOS hosts are not verified. `node:sqlite` behaviour on Node 28 is not verified (DEP0210 is research-brief item 13, unverified). Encryption at rest is not provided and not tested; the docs say so. The user can push back on any of these.

## Part 3b: Cross-Cutting Concerns

**Error handling.** Errors are values at boundaries: the resolver returns `unavailable` with a reason and never throws; an adapter `doctor` that throws becomes a warning; a blocked receptionist is reported and the rest start. Every CLI error names the missing setting or the fix and exits non-zero; `doctor --json` is the machine form. Secrets and bodies pass `redact()` before any log, `last_error` or audit write.

**Migration.** Forward-only SQL migrations per file, tracked in `schema_migrations`. F2 creates the first registry and receptionist migrations; F5's `0002_settings.sql` is the first forward migration on an existing file and has an upgrade test from an F2-built home. A failed migration blocks that receptionist only. `settings_version` and each adapter's `settingsVersion` are numbers now; their migration hooks are cut and arrive when a caller needs them.

**Rollback.** There is no production to roll back in this epic, so the plan is repository-level. A slice is one squash commit on `dev`; reverting it reverts the slice. The wizard's apply is transactional with secret clean-up (F6). `init` uses create-then-rename and adoption on re-run (F2). Removing a receptionist is by hand and documented as not secure erase (E4 builds `remove`).

**Performance.** Not a concern at this scale (one operator, about six receptionists, a handful of calls a day each). The Promise-returning `Store` does not make calls non-blocking; it keeps a worker-thread move possible. Real stalls would come from FTS rebuilds, imports, VACUUM and backups (E4). The resolver caches by revision and reads one row per call. `verify` runtime is the one cost to watch (container build adds minutes); CI caches the npm cache and the base image layer.

**Documentation impact.** README (quickstart F0, first run F2, service F3a, container F3b, wizard F6; a Security notes section from F1b); KICKOFF.md, CLAUDE.md, `docs/deep-dive/01` and `03`, `.pHive/CONTEXT.md`, project profile and team config (F1b); `docs/adapters.md` (F4 with the paper `calls` adapter, F5, F6 worked example); `docs/contributing.md` (F1b, F6, F7); `docs/handoff-epic-2.md` (F7); `.env.example` (F1a, F3a). Amended with this outline (D24): PRD R0.10 and its deferred list, the design discussion (dated amendment note), the vertical and horizontal plans (an "Amended by the structured outline" note each) and the next epic's backlog outline, which still said the Dockerfile moved to E2.

**Security.** New surfaces and where each is tested: slug to path (F2 attack inputs, containment, wrong-file guard); bearer token and listener separation (F3a); the container (F3b: numeric user, read-only root, dropped capabilities, no published port, `.dockerignore`, digest pin, no secret in a layer); adapter secrets, the key grammar and the scoped handle (F4, audited); the guarded public reader and swap (F5); answers files and secret write rollback (F6); workflows (F0 lint, F1b guard, F7 dry run read-only); personal data (F1a scan, scrub, pre-commit). Stated plainly in the docs: 0600 files protect against other local users only; nothing is encrypted at rest; environment variables show in `/proc` and `docker inspect`; adapters are trusted in-process code; import and AST tests are lint, not a sandbox; the pre-push hook is bypassable and the guard only detects (D14 interim).

## Part 4: File Change Manifest

Every CREATE file is listed with its purpose in its phase's Files list in Part 2; this part lists the CREATE locations, every MODIFY, DELETE and UNCHANGED-but-affected path. File counts are not kept here: they drift as stories land, and a story author should check a phase's own Files list instead.

```
CREATE (by location; details in Part 2):
  root tooling and config ........ package.json, package-lock.json, .npmrc, tsconfig.base.json, tsconfig.json, biome.json,
                                   vitest.config.ts, LICENSE, .env.example, answers.example.yaml
  .github/ ........................ workflows ci (F0), guard (F1b), release-dry-run (F7); dependabot.yml; pull_request_template.md
  scripts/ ........................ verify, scan.mjs, scan-rules.mjs, scrub-host-paths.mjs, docs-check.mjs, guard.mjs, smoke,
                                   container-check, copy-assets.mjs, audit-check.mjs, audit-exceptions.json,
                                   hooks/pre-push, hooks/pre-commit
  Dockerfile, .dockerignore ....... F3b
  docs/ ........................... adapters.md, contributing.md, handoff-epic-2.md
  packages/conversation/ .......... manifest, tsconfig, README; src (secret, transport, wizard-types, doctor-types, capabilities,
                                   memory, public, trust, testing, index); tests
  apps/receptionist/ .............. manifest, tsconfig; src (cli, core, home, store, log, http, adapters, settings, wizard);
                                   SQL migrations (registry 0001 and 0002, receptionist 0001 and 0002); tests
  test/ (root) .................... setup.ts, workflow lint, script tests, fixtures

MODIFY:
  README.md ....................... quickstart (F0), first run (F2), service (F3a), container run (F3b), wizard first run (F6)
  KICKOFF.md ...................... order per D20 to D24; tack-on checklist marked deferred (F1b)
  CLAUDE.md ....................... Pantheon wording (F1b); scrubbed host paths and a pointer in place of the scratch line (F1a)
  docs/deep-dive/01-architecture-and-contracts.md ... brand_id, Postgres-ready, shared domain reputation, adapter section (F1b)
  docs/deep-dive/03-oss-voice-telephony-and-cost-model.md ... hosted multi-tenant read as the wrapper product (F1b)
  docs/deep-dive/02-decisions-and-open-questions.md ... none planned; D24 is already recorded there
  .pHive/CONTEXT.md ............... rollout mode per receptionist, package layout (F1b), source layout (F7)
  .pHive/project-profile.yaml, .pHive/teams/cardea-team.yaml ... build, lint, test commands; source domains (F1b)
  hive.config.yaml ................ only if stale (F1b)
  .pHive/** ....................... host-path scrub (F1a)
  .pHive/planning/prd.md, design-discussion.md, vertical-plan.md, horizontal-plan.md, cardea-s1-conversation-calls/epic.yaml ... Dockerfile statements and phase-split notes (P0, done with this outline)
  .gitignore ...................... coverage, tsbuildinfo (F0); keep `.env.*` and `!.env.example`
  .github/workflows/ci.yml ........ container requirement (F3b); .github/dependabot.yml docker ecosystem (F3b)
  scripts/verify .................. adds scan (F1a), docs-check (F1b), smoke (F2), container-check (F3b), audit-check (F7)
  package.json (root and both) .... scripts, build copy-assets (F2), license (F1a), files allowlists (F7); engine exports gain ./public (F5)

DELETE: none. The repository has docs only; nothing is replaced.

UNCHANGED but affected (re-run or re-read when the listed file changes):
  docs/deep-dive/00-preface.md .... product behaviour that E2 and later epics implement; read-only reference
  .pHive/cross-cutting-concerns.yaml ... the concerns applied per phase; not edited
  .pHive/planning/{discovery,product-brief,architecture}.* ... planning inputs; not edited
```

## Part 5: Risk Registry

| # | Risk | Severity | Likelihood | Mitigation | Owner |
|---|------|----------|------------|------------|-------|
| 1 | Descriptor, scope or secret key shape is wrong and E2's adapters force a rewrite of the mechanism | high | med | Test-only adapters exercise every descriptor field before it is frozen; route templates as types only, the drain rule and `descriptorVersion`; `security:plan-audit` before F4 merges; reuse proof; the E2 `calls` adapter is the real test | F4 architect, security-reviewer |
| 2 | "Add a phone number by adding an adapter" is overclaimed: `calls` needs route mounting, a binding lookup, per-call state and media | high | high | State the claim as "numbers by adapter alone; calls needs engine and core work" (Part 7); extension test covers `numbers` only, with three adapters; handoff names the core work E2 must do; the paper `calls` adapter lists the gaps | F6 tester, F7 writer |
| 3 | GitHub Actions unavailable or no minutes on this account | high | med | F0 draft PR proves it first; work stops for the operator; local `verify` stays the gate meanwhile; fallback in Part 8, decision 5 | F0 backend-developer |
| 4 | D11 is a convention, not a control: a direct push to `dev` or `main` is possible | high | med | Guard detects and opens an issue; pre-push hook; small PRs make a direct push visible; operator accepted the interim (D14) | F1b devops, operator |
| 5 | Secret scoping or the guarded reader has a hole (adapter reads another's secret, a disposed adapter keeps serving, extra field leaks) | high | low | Key format and declared-names rule tested with two hostile adapters; reader fetched per request and strict-parsed; both audited | F4, F5 security-reviewer |
| 6 | Container check differs by engine: this host's `docker` is podman emulation (HEALTHCHECK metadata, volume ownership, uid mapping), CI uses Docker | med | high | Run the healthcheck command itself through `exec` rather than trust image metadata; create `/data` owned by the user in the image; check ownership from inside; run once on both engines | F3b backend-developer |
| 7 | Scope growth: ten phases before any call is taken | med | med | Every item passed the "E2 needs it or safety needs it" test; folding F7 into F6 is an operator option (Part 8, decision 3); droppables named in Part 7 | tpm |
| 8 | The scrub misses or breaks a file, or Hive writes new host paths later | med | med | Strict scan with no allowlist in CI; pre-commit check; human read of the diff (F1a holds only the mechanical diff); scrub is idempotent and has `--check` | F1a devops |
| 9 | `node:sqlite` moves (stability label, Node 28 rename) | med | med | One adapter file; CI asserts `sqlite_version()` and FTS5 on the CI Node; engines floor 24.15 | F0 architect |
| 10 | First-run friction: more than three answers, or silence after `start` leaves a newcomer thinking it is broken | med | med | Simplest-path test; `start` says no channel is connected yet; timed read-through by someone who did not write the README | F6 technical-writer |
| 11 | Half-failed `init` leaves a receptionist half made | med | med | Create-then-rename, registry row last, adoption on re-run, injected-crash tests | F2 backend-developer |
| 12 | Two containers on one volume start two services (no shared bind) | med | low | One container per volume documented in README and the Dockerfile comments; accepted risk recorded; Part 8 (defaults taken) offers a lock | F3b architect |
| 13 | The engine boundary erodes once the turn loop exists (globals, streams, timers) | med | med | Boundary test checks specifiers and, through the TypeScript syntax tree, ambient host access; it is lint, not a sandbox; the allowlist widens only by a reviewed change in the same PR | F0 architect; E2 |
| 14 | `verify` becomes slow or flaky (container build, network steps) | low | med | Container check isolated and skippable locally; CI caches; no network in vitest | F3b tester |
| 15 | Unverified tool versions (Biome, vitest, Fastify 5 minor, action SHAs) | low | med | Pin from `npm view` and `gh api` at install time; Dependabot for actions and the Docker base | F0 backend-developer |
| 16 | A tarball install cannot resolve the workspace dependency | low | med | The application pins the exact engine version; F7 packs both and installs them into an empty directory (B7.6) | F7 |
| 17 | Provider accounts, keys and numbers (three phone, three each STT, TTS and LLM) are not ready when the next epic starts | high | high | Not blocking here; the operator starts sign-ups now (Part 8, decision 6); the next epic plans against contract fixtures first | operator, tpm |
| 18 | Descriptor fields are wrong for a real `calls` adapter even with the drain rule and route templates | med | med | The paper `calls` adapter (F4) lists the gaps before the audit; three conformance suites per capability run before any contract freezes | F4 architect |

**Detailed mitigation for the high-severity risks.**

Risk 1 (mechanism shape). The mechanism is the one thing E2 builds directly on, and the first real stress on it comes after this epic ends, so the plan front-loads proof rather than hoping. Every descriptor field must be used by a test-only adapter before it is frozen: a secret-bearing adapter proves `secrets`, `settingsSchema` and `doctor`; a failing adapter proves `unavailable` and `dispose`; a toy capability with a non-receptionist scope proves the engine owns the mechanism; the memory conformance suite and the `numbers` extension test prove the contributions to the wizard and settings. A live inbound call does not fit create-once-per-receptionist, so the plan does not add a lifecycle field; it adds one rule instead (one singleton instance per receptionist owns its sessions, and `dispose()` must drain), tested by the resolver. Route templates are reserved as types and `descriptorVersion` lets the descriptor change later in a recorded way. The security plan audit looks at descriptor, scope, key format and resolver before F4 merges. F4 and F5 may still change the descriptor; if they do, the design discussion sections 9.4 and 9.11 are amended in the same PR and later phases' plans are updated, not finished ones.

Risk 2 (overclaim). The honest scope of the property is narrower than "adapters only". A `numbers` adapter is setup-time: it searches, buys and binds, and the wizard, settings, doctor and CLI already carry it. A `calls` adapter is runtime: it needs an inbound webhook, a per-call session, media in and out and a receptionist binding rule, and none of those exist here. The foundation reserves route templates as types, adds the `Transport` port as types, writes the drain rule, keeps the public listener off and empty, and writes the rule that the core mounts adapter routes and the public module never sees adapters. The handoff states plainly what E2 must still build in the core: public route injection and mounting, the receptionist-binding lookup keyed by an opaque route id, raw-body access and websocket upgrade, `Transport` implementations, in-memory per-call state, and the composition of `calls`, `stt`, `tts`, `llm` and `memory` above the adapters. Nothing in the registry, settings, wizard, doctor or CLI should need to change, and the extension test is what would catch it if they did.

Risk 3 (Actions). F0 includes a draft PR, opened early, whose only purpose is to show `ci` green. If it cannot run, the epic stops at F0 for the operator's decision (Part 8, decision 5): pay, make the repository public, or accept local-only gating with the guard unproven. The local `verify` is complete and unchanged either way, so no work is lost.

Risk 4 (D11 interim). The guard is detection, and detection after the fact is weaker than a block. What the plan adds: the guard checks the PR head SHA had a green `ci`, so a squash of an unreviewed branch is caught too; PRs are small, so a direct push stands out in the history; every slice is a squash commit with a recognisable message; the operator is the only merger. The operator accepted the interim until the repository is public (D14); the docs say the hook is bypassable and the guard cannot block.

Risk 5 (secret and reader holes). Secret scoping is tested adversarially, not by a happy path: two names that would collide under a naive encoding; two adapters, one reads the other's name; a spec asks for the operator token name; an adapter asks for a name it never declared; an install default is read where `receptionistOnly` forbids it. The reader is wrapped by the engine's `guardedPublicReader`, so every consumer gets the same strict parse, and the tests cover a swap during an in-flight call, a hostile adapter, a failed adapter and tampered visibility. `security:plan-audit` gates F4 and `security:impl-audit` runs after F5 and F6.

## Part 6: Dependency Map

```mermaid
graph TD
accTitle: Dependency Map
accDescr: Internal dependencies between planning PR P0 and phases F0 to F7, and the external dependencies each phase needs
  P0[P0 planning PR] --> F0[F0 workspaces, boundary, skeleton, workflow lint, CI]
  F0 --> F1a[F1a scan, scrub, licence]
  F1a --> F1b[F1b guard, hooks, docs]
  F1b --> F2[F2 home, registry, store, init, add, list]
  F2 --> F3a[F3a start, auth, listeners, doctor, token]
  F3a --> F3b[F3b Dockerfile, container check]
  F3b --> F4[F4 adapter mechanism and secrets]
  F4 --> F5[F5 settings, memory, swap proof]
  F5 --> F6[F6 wizard and three-adapter extension proof]
  F6 --> F7[F7 dry run, pack and install, handoff]
  AUD[security plan-audit] -.gate.-> F4
  ACT[GitHub Actions on this account] -.proof.-> F0
  CE[container engine and network] -.needed by.-> F3b
  NODE[Node 24.15+ with node:sqlite] --> F0
  PROV[provider accounts, keys, numbers] -.lead time, not blocking here.-> E2[next epic]
```

**Internal dependencies.** F1a follows F0 because the scan should exist before the store has much to scan; F1b follows F1a because the guard and docs check build on the scrubbed tree. F2 needs the `Store`, redaction and `Secret` from F0. F3a needs the registry and token from F2; F3b needs a service that starts (F3a). F4 needs a running service (F3a) so the mechanism is exercised through it, and the image (F3b) so the next epic's Dockerfile notes are written against what exists. F5 needs F4's descriptor, scope and resolver. F6 needs F5's settings and the descriptor's wizard steps. F7 needs all of them. F4 may split into mechanism and `secrets.local` if the audit runs long; F6 may split into framework and `settings wizard`.

**External dependencies.** Node 24.15 or newer with `node:sqlite` (stability label unverified; contained in one file). `zod` (the engine's only peer dependency), `fastify` 5, `pino`, `typescript`, `@biomejs/biome`, `vitest`: versions taken from `npm view` at install time and pinned by the lockfile. GitHub Actions and the actions used (pinned by SHA). A container engine and registry access for the `node:24-slim` base image and its digest (F3b). Provider accounts, keys and numbers are the next epic's external dependency; their lead time is an operator item here (Part 8, decision 6). The npm registry for `npm ci` and `npm audit`. No Pantheon service, no LLM, no telephony, no calendar.

**Blocking questions.** None block F0. Decisions 1 and 2 in Part 8 should be answered before F4 and F6; decision 5 only if the F0 draft PR shows no check. Open for E2, not blocking here: whether `calls` and `meetings` contracts move into the engine; the opaque route id scheme for a public route (grill B1; the binding is a core lookup).

## Part 7: Elicitation: Stress-Testing the Plan

The team's own adversarial answers. Where an answer is weak, it says so.

### 7.1 Why won't this work?

**Failure 1: the mechanism is shaped by two adapters and fails on the third.** *Failure:* `secrets.local` and `memory.builtin` are in-process, singleton, synchronous-feeling adapters. The first real adapters (a phone provider, an STT stream) are network clients with per-call state. *Trigger:* E2 needs a field the descriptor does not have. *Impact:* a breaking change to the descriptor, then to every adapter and the wizard that reads it. *Signal:* the test-only `numbers` adapter in F6 needs something the wizard does not offer, or an F4 reviewer cannot say how `calls` would register a route. *Our answer:* the descriptor carries a `descriptorVersion` and reserves route templates as types, `create` is async and returns a singleton instance per receptionist whose `dispose()` must drain, the `Transport` port exists as types, a paper `calls` adapter lists the gaps before the audit, contracts stay `unknown` until their first adapter, three conformance suites per capability run before any contract freezes, and F4 and F5 are allowed to amend the descriptor. This reduces the risk; it does not remove it, because only a real `calls` adapter proves it.

**Failure 2: the engine boundary holds in the test and not in practice.** *Failure:* the boundary test checks import specifiers, but ambient globals (`fetch`, `process.env`, `setTimeout`, `AbortController`, web streams) are not imports. *Trigger:* the turn loop needs streaming and timers and someone reaches for `process.env` or `fetch` in the engine. *Impact:* the engine quietly depends on the host environment and is no longer extractable. *Signal:* the first E2 PR into `packages/conversation` widens the allowlist. *Our answer:* B0.6 checks the syntax tree for the identifiers `process`, `globalThis`, `fetch`, `eval`, `Function`, `require`, `WebSocket` and `XMLHttpRequest`, for `import(` and `import.meta`, and for bare built-in module names, and widening the allowlist is a reviewed change in the same PR. It is lint, not a sandbox, and a transitive dependency could still reach the network; the engine's runtime dependency list is exactly the `zod` peer, and the lockfile subtree is checked, so there is none today.

**Failure 3: Actions is unavailable on this account.** *Failure:* the repository is private on a personal plan and the sibling that copies this pattern, Heimdall, has billing-blocked Actions. *Trigger:* no minutes. *Impact:* CI, the guard and the dry run cannot be demonstrated, and D11's "CI green" cannot be met. *Signal:* the F0 draft PR shows no check. *Our answer:* it is the first thing built, and the epic stops for the operator, whose options are a plan upgrade, going public (protection becomes free but history is exposed) or local-only gating with the guard unproven (Part 8, decision 5).

**Failure 4: the container check cannot be trusted on this host.** *Failure:* `docker` here is podman emulating Docker; podman's default OCI format drops `HEALTHCHECK`, rootless uid mapping changes ownership, and a bind-mounted volume does not inherit the image's owner. *Trigger:* the check passes on the host and fails in CI, or the reverse. *Impact:* a slice that "works locally" and breaks in CI, or an image that cannot write `/data`. *Signal:* the first CI run of F3b. *Our answer:* the check runs the healthcheck command through `exec` instead of trusting image metadata, checks uid and ownership from inside the container, uses a named volume with `/data` created and owned in the image, and is run once on each engine before the PR opens. The lint test covers the Dockerfile rules with no engine at all.

**Failure 5: the scrub and the scan fight the planning files.** *Failure:* `.pHive/` is regenerated by Hive and will keep writing host paths. *Trigger:* any new planning file. *Impact:* `verify` fails on every planning PR, or someone adds an allowlist and the strict scan is no longer strict. *Signal:* the first post-F1 planning PR. *Our answer:* the pre-commit check catches it at commit time and `scrub-host-paths` fixes it in one command; there is no allowlist to add. This is also why this outline writes no host paths.

### 7.2 What assumptions are we making?

- **VERIFIED:** `node:sqlite` on Node 24.18.1 with SQLite 3.53.1 has FTS5, JSON functions and recursive CTEs (research brief section 4). Branch protection returns 403 on this plan (research brief; D14). The repository has docs only and `dev` exists on the remote. Port 8752 is free in the Pantheon registry (research brief). Rolodex and Mnemosyne cannot be embedded (research brief section 5).
- **VERIFIED by the operator:** the Dockerfile in the foundation (slice-plan gate and D24); D8 to D24. The F1 and F3 splits are the review's proposal and await confirmation (Part 8, decision 4).
- **ASSUMED:** Actions has minutes on this account (F0 proves it). `node:24-slim` carries `node:sqlite` with FTS5 identical to the host (check asserts it in the image too). npm workspaces bins land in `/app/node_modules/.bin` so `ENTRYPOINT ["cardea"]` works (container-check runs `cardea version`; fall back to the full node path if not). A named volume inherits the image's `/data` owner on first use on both engines. Squash merges are enabled with the noreply author email.
- **ASSUMED:** one registry plus one SQLite file per receptionist is comfortable at six receptionists (N connections, N migrations).
- **RISKY:** the `memory` contract (`put`, `get`, `public`) fits what the turn loop needs; if E2 needs search or conversation-scoped memory, `memory.builtin` and its conformance suite change (marked unstable). The `node:sqlite` stability label on 24.x (unverified) and its Node 28 rename. That a person on the current LTS has Node 24.15 or newer: if many have not, the first-run claim weakens and the README must say how to install it.
- **RISKY:** that adapter-contributed routes can be mounted by the core without the public module seeing adapters. Route templates are types only here and the registry rejects them; if E2 finds the injection does not work, the public listener's import rule changes.

### 7.3 What is the simplest version?

**Must have:** F0 (boundary, service, CI proof), F2 (store and `init`), F3a (the container, F3b, is the operator's call), F4's mechanism and `secrets.local`, F6's wizard with the extension test, because those are what E2 stands on and what makes "bind a number" an adapter. **Should have:** F1a and F1b (scan, scrub, guard, licence: safety and honesty before more code), the container in F3b (the operator's call), F5's settings and `memory.builtin` (E2 needs a memory interface; the swap proof is the cuttable part). **Could cut:** `settings wizard` and `--answers` (E2 can add them), the in-flight swap test (keep the fail-closed reader tests), F7's dry run (slides to E2's release slice), the adoption path for orphan directories (document the manual fix instead), `adapters check`'s probe round trip. What we would lose by cutting: the dry run means the first real tag is the first run of that YAML.

### 7.4 What will we wish we had thought of?

**Technical debt taken on knowingly.** `memory.builtin` stores JSON blobs in `adapter_kv`, which E4 replaces; the id stays so no settings change. The `Store` is Promise-shaped over a synchronous driver; honest about it, cheap to keep. Static adapter registration means "third party" is a pull request. No encryption at rest. `dev` history keeps host paths until the fresh-history decision in E2.

**Edge cases deferred.** Receptionist removal and backup (E4); a second service on one home inside two containers (Part 8, defaults taken); Windows paths and file modes (not tested; the docs say Linux and macOS); a bind-mounted `/data` with the wrong owner (the doctor fix says `chown 10001`).

**Integration points not fully validated.** The CI image's Node versus the host's; podman versus Docker; the first public route (E2) against the 404 rules written here; the real `llm` contract against the no-tools marker; whether the operator's own memory system fits `memory` as defined.

**Workflows we did not consider.** A person who already has a database file from another run and points `CARDEA_HOME` at it; an operator who wants to rename a slug (immutable by C2, undocumented); an operator who runs the container as a different uid.

### 7.5 Where are we over-engineering?

The engine package with its own boundary, registry and conformance harness has exactly one consumer today, the application, so the extractability is paid for before anyone extracts it. We keep it because D22 made it a requirement and because retrofitting a boundary into tangled code is the expensive direction; the reuse proof is the one test that pays for itself. The route templates and the `Transport` port are types with no behaviour, and the drain rule is one test and a paragraph; they are cheap insurance against a breaking change. The settings `response_rules` versioning and unknown-key preservation is more than one flag needs; it exists so E4 adds fields without a migration, and we keep it. The guarded public reader guards a path no route uses yet; it is a few lines in the engine and the swap tests need it. The container check duplicates what E2's hosting slice will do again; we keep it because the operator asked for the Dockerfile here. What we would drop first if forced: the second test-only memory adapter's swap-in-flight tests, the doctor `--json` form, and Dependabot for the Docker base.

### 7.6 Directed stress tests

**Does the foundation really let E2 "bind a phone number and take a call" by adding adapters only?** For half of it, yes. "Bind a phone number" is setup time: a `numbers` adapter with a descriptor, settings schema, a secret field, wizard steps and a `doctor` check. The F6 extension test proves that this needs no change in the wizard, settings, CLI or HTTP code, and that no file in those layers names a capability id. "Take a call" is not an adapter-only job. It needs an inbound webhook on the public listener (the first public route, which this epic keeps off and empty), a rule that derives the receptionist from the route and a per-receptionist credential rather than from the request, a per-call session with its own lifecycle, media in and out through `stt` and `tts`, a turn loop in the engine, and a layer above adapters that composes `calls`, `stt`, `tts`, `llm` and `memory`. The foundation gives E2 the slots (route templates, the `Transport` port, the drain rule, the empty public listener and its mount injection, the scoped secret keys, the composition rule) and the proof that the registry, settings, wizard and doctor will not need to change. So the accurate claim is: E2 adds adapters and core work, and the foundation has taken the registry, settings, wizard and secrets out of E2's critical path. We say this in the handoff rather than let the "adapters only" phrase stand.

**Will the engine package boundary hold once the turn loop exists?** Not by itself. A turn loop needs streaming, timers, cancellation and probably an event emitter; Node provides these as globals or `node:` modules the allowlist currently forbids, and the boundary test as the plan wrote it only reads import specifiers. We therefore replaced F0's text-pattern idea with a syntax-tree check that rejects ambient host access (`process`, `globalThis`, `fetch`, `eval`, `Function`, `require`, `import(`, `import.meta`, `WebSocket`, `XMLHttpRequest`) and bare built-in module names, and the allowlist (`node:crypto`, `node:events`) is widened only by a reviewed change in the same PR as the code that needs it. This is lint, not a sandbox. Two further guards: the application's engine-entry test stops deep imports, and the engine dependency list is pinned to `zod`. What still depends on discipline: a receptionist concept entering through a type name (a `slug` parameter in an engine function) is not caught by a test. The `engine-boundary` concern puts the question "would a product with no receptionist need this" in every story that touches the package; the E2 review should treat that as a gate.

**Can a newcomer get from clone to a listed receptionist in a few minutes, and what do they see?** With Node 24.15 or newer installed: `git clone`, `npm ci` and `npm run build` (about a minute on a normal connection), then `cardea init`, which asks name, brand and blurb and accepts defaults for the rest, then `cardea receptionist list` and `cardea start`. They see, after `init`, what was created, the resolved home, the `export CARDEA_HOME=...` line and the one next command; after `start`, the URL and one line per receptionist (slug, brand, state) plus a line saying no channel is connected yet; the operator token is never printed, and `token show --header-file` plus one `curl` shows `/api/v1/status`. What they do not see is anything that answers: there is no phone number, no chat, no knowledge, no reply. That is true to the product's state and the output says so, because a quiet success invites "is it broken". If they have the current LTS before 24.15, `npm ci` stops at once naming the version; the README has to say how to get Node 24. The timed read-through by someone who did not write the README (F6) is what tests this claim; until then it is a prediction.

**What happens when something fails half-way through `init`?** The order is designed for it. The home and registry are created first and idempotently. The operator token is written atomically (temp file and rename) and kept on re-run. The receptionist is built in a temporary directory, migrated there and renamed into place, and only then is the registry row written with its `system_audit` row in one transaction. A crash before the rename leaves a `.tmp-*` directory that the next run removes. A crash after the rename and before the row leaves a directory with a valid `application_id` and `meta` and no row; the next `init` or `add` of that slug adopts it and says "recovered"; a directory that fails those checks is refused with its path named. A failure at the insert removes the renamed directory. The wizard in F6 adds the secret step: the database commit comes first, then secrets, and a secret-write failure deletes the partial secrets and the receptionist that run created. The tests inject a fault at each point. What remains imperfect: a hard power loss during the SQLite commit relies on SQLite's own journaling, and `-wal` files in a half-made `.tmp-*` directory are removed with it.

**Are ten PRs of foundation justified before any call is taken?** Partly, and we say which part. The cuts follow what E2 needs underneath it and what keeps an install safe; the F1 and F3 splits (F1a and F1b, F3a and F3b) exist so the mechanical scrub diff and the container work can each be reviewed alone. Not every slice is on E2's critical path: F1a and F1b (scan, scrub, guard, licence) and F7 (dry run, handoff) are safety and honesty, F5's swap proof is insurance for the adapter claim, and the container is the operator's own call. The case for doing them first is that the rails are cheapest before there is code to retrofit, that the CI proof is the riskiest assumption and belongs in the first PR, and that one PR per slice is what lets a solo reviewer under a convention-only branch rule see a direct push. The case against is calendar time: the product the operator cares about (D21) arrives after E2, and a foundation that feels like a product milestone is a trap. The plan's answers are that nothing here is a release, folding F7 into F6 is an operator option, and `settings wizard`, `--answers`, the swap-in-flight tests and the dry run are named as droppable. If the operator wants a call sooner, the order to cut in is F7, then F5's swap proof, then F1b's guard (keeping the scan), in that order.

**What are the largest remaining unknowns for E2?** Three, none of which this epic reduces much. *Telephony provider choice.* D24 settles that there are three providers from the start; which three, and what each needs, depends on per-country number rules, price, webhook and media-stream quality and how well each exposes search, buy and bind; the cost model in `docs/deep-dive/03` is a starting point and not a decision. Inbound webhooks also need a public address, which the operator's host has to provide; the foundation keeps port 8752 off the internet and the public listener off. Call recording and screening consent rules vary by place and are a product question the plan has not touched. *Real-time voice latency.* A natural conversation needs the loop of speech to text, model and text to speech to answer within roughly a second, with barge-in and turn-taking; that depends on streaming contracts for `stt`, `tts` and `llm` that do not exist, on provider latency, and on Node handling audio frames without blocking. The foundation only fixes the trust rule and a marker type, and it keeps the `llm` contract open on purpose. A spike with a text harness first, then one real provider path, should come before the contracts are frozen. *Joining meetings.* Joining a Meet, Zoom or Teams call as a participant has no stable official API for a bot that speaks; it means a vendor service or a headless client, with platform terms and consent questions of its own. That is epic 3, and the engine's channel contract (`calls` versus `meetings`) may need to move into the engine before it, which the plan reserves the right to do.

**The weakest answer in this section** is the first of these, "adapters only": we narrowed the claim rather than proved it, and only a real `calls` adapter will show whether route templates, the drain rule and `Transport` are the right slots.

## Part 8: Decision Points for Sign-Off

**(a) Decisions already locked.** Affirmed as a group, not re-asked: D1 to D24 as recorded; the ten phases F0, F1a, F1b, F2, F3a, F3b, F4, F5, F6, F7 and one PR per phase squashed into `dev`; the Dockerfile and a local container run in F3b with the hardening list (compose, hosting guide and publishing in the next epic); no release, no tag, no `dev` to `main` PR, a dry-run job only (D12, D23); the engine package with an enforced boundary and the adapter mechanism owned by it (D22); the capability ids and the secret key grammar; CI on PRs and on pushes to `dev` and `main`, the guard as an interim control (D14); MIT, the scrub in F1a and a strict scan with no allowlist (D15); the pre-push hook, workflow lint and the `security:plan-audit` gate before F4 merges; BDD with Given/When/Then test names; three providers per capability in the next epic (D24).

**(b) Open decisions.** Each leads with a default; override only if the default is wrong for you. Items 1 and 2 are the two that need an answer before the phase that depends on them (starred); items 3 to 10 have a default that is safe to take and are listed so nothing is decided silently.

1. **When does `security:plan-audit` run? ★** Default: now, against Part 2's F4 section (descriptor, scope, key grammar, resolver, drain rule, reader wrapping, route templates, paper `calls` adapter) plus the F2 slug guards and F3a listener sections that the vertical plan's escalation also names, and again as a diff-only pass before F4 merges. Why: the gate sits before the merge, but F4 is where a late finding costs most, and the audit needs only the interface text this outline already holds. Override: run it once, when F3b merges, against the F4 branch's first commit.
2. **Who does the timed fresh-clone read-through in F6? ★** Default: the operator, once, with a fresh clone and a stopwatch, result recorded in the F6 PR. Why: the claim "a few minutes" is a prediction until a person who did not write the README tests it. Override: a second reader you name; or accept a self-run and say so in the PR.
3. **Fold F7 into the F6 PR or keep it separate?** Default: keep F7 as its own PR. Why: it now holds the pack-and-install test, the audit exception file and the handoff document, which will not stay under about 300 changed lines. Override: fold it into the tail of F6 and save one review round, if you accept a longer F6 PR.
4. **Confirm the F1 and F3 splits (ten PRs instead of eight).** Default: confirmed. Why: F1a is a mechanical scrub diff that should be read as such, and F3b needs a container engine that F3a does not. Override: keep F1 and F3 whole and accept two larger PRs.
5. **If GitHub Actions is unavailable on this account.** Default: continue with local-only gating (`npm run verify` pasted in every PR, the operator as the only merger) until the next epic's first-release slice, and decide between paying and making the repository public there. Why: F0 proves this first, and work stops for you only if the draft PR shows no check. Override: pay now, or go public now (free protection, exposed history; needs the history scan first).
6. **Lead time for provider accounts, keys and numbers.** Default: start now, in parallel with this epic: accounts with three phone providers each with one number, three speech-to-text, three text-to-speech and three LLM providers (at least one of each voice and model kind that runs locally), keys held in your own secrets store and never in the repository. Why: D24 builds all three of each from the start, and sign-up, verification and number purchase can take days. Override: start with two phone providers and add the third mid-epic.
7. **A public webhook address for the next epic's acceptance.** Default: a tunnel for local tests and a small always-on host with a stable `https` name for real calls, decided before the next epic's hosting slice. Why: phone providers call a public URL; the foundation keeps the public listener off and port 8752 private. Override: tunnel only, with a real call accepted only while the tunnel is up.
8. **Call recording and consent policy.** Default: record no audio, keep a transcript and summary only, have the receptionist say at the start that it is an automated assistant, and check the rules for each place calls come from before the first real call. Why: rules vary by place and the plan has not touched them. Override: record with a stated retention period.
9. **What "a real call" means for acceptance.** Default: one real end-to-end call on the provider you name first, plus the three contract suites passing for all three providers, and a real call on each of the others as follow-up work that does not hold the first release. Why: D24 wants all three from the start, but a release waiting on three accounts' number rules and charges is a calendar risk. Override: a real call on each of the three before the release.
10. **When to go public and whether to start fresh history.** Default: not in this epic; decide in the next epic's first-release slice, after the history scan, with a fresh squashed history as the likely answer. Why: `dev` keeps host paths in earlier commits until then. Override: decide earlier if Actions needs a public repository (item 5).

**Defaults taken** (the former points 3 to 6; override only if wrong for you):
- One container per volume is documented and not enforced (README and Dockerfile comments; the accepted risk is recorded in F3b). Override: add a lock held by `start`.
- `verify` on a machine with no container engine prints "container check skipped: no container engine" and continues; CI fails instead through `CARDEA_REQUIRE_CONTAINER=1`.
- The base image is `node:24-slim`, pinned by index digest and refreshed by Dependabot.
- The stale container statements in the PRD and the design discussion are corrected in the planning PR, which now includes the plan documents' amendment notes (D24).

**Net:** affirm the locked group, answer items 1 and 2, and read items 3 to 10 for any default you want to change.

## Part 9: Multi-Epic Coordination

This plan sets up the next epic, so the handoff points are part of the plan.

### Cross-Epic Dependency Table

| This Epic | Depends On | Dependency Type | Blocking? |
|-----------|-----------|-----------------|-----------|
| cardea-s0-foundation | none | first code in the repository | no |
| E2 conversation engine and phone calls | cardea-s0-foundation (F0 to F7 merged to `dev`, ten PRs) | engine package, adapter mechanism, secrets, settings, wizard, listeners, container (D24) | yes |
| E3 joining meetings | E2 | engine turn loop, channel contract | yes |
| E4 memory and knowledge graph | cardea-s0-foundation (memory contract, `adapter_kv`), E2 (engine memory needs) | interface and storage port | no for E2 |

### Shared State Conventions

- Capability ids: engine declares `secrets`, `memory`, `llm`, `stt`, `tts`; the application reserves `numbers`, `calls`, `meetings`, `calendar`, `email`. Written by F4, read by every later epic. Ids are never renamed. No adapter lives outside this repository.
- Secret keys `<scope-id>/<adapter-id>/<NAME>` under the grammar and injective encoding of F4, with install defaults under `_install`; the operator-token name is reserved. Written by `secrets.local`.
- Descriptor `descriptorVersion` 1; route templates are types and rejected until the next epic changes that; the drain rule for `dispose()`; the `Transport` port (types).
- The install-level setting `public_base_url` (F5); the environment variables `CARDEA_PUBLIC_PORT`, `CARDEA_PUBLIC_HOST`, `CARDEA_PUBLIC_BASE_URL`, `CARDEA_IN_CONTAINER`.
- Per-receptionist file tables `profile`, `audit_log`, `schema_migrations`, `meta`, `settings`, `adapter_kv`; each later epic adds its own forward-only migrations numbered after 0002.
- Settings document keys by capability id; `response_rules` keeps unknown keys.
- The `ci` job name, `scripts/verify` and `docs/adapters.md` are the contract E2 inherits.

### Handoff Points

- F0 to F3b merged and green, with the container check → unblocks → E2's hosting slice (compose and guide on the existing Dockerfile, with the notes recorded in F3b).
- F4 merged with the audit complete → unblocks → E2's first adapters (`llm`, `stt`, `tts`, `numbers`), each with three providers (D24).
- F6 merged with the three-adapter extension test → unblocks → E2's "bind a phone number" wizard step as three adapters.
- F7 merged with `docs/handoff-epic-2.md` → unblocks → E2 planning (the first thing planned after this epic merges, using the same horizontal and vertical method).

**What the next epic builds, on top of this foundation.** The handoff document states these as work the core still owes, not as things the foundation provides.
- Public route injection and mounting: the composition root calls `createPublicServer({ mount })` and mounts handlers that adapters describe with static route templates; the handler is resolved per request through the resolver, so a swap takes effect on the next request. The registry stops rejecting `routes` in that epic, in a reviewed change.
- Receptionist binding: a core function that looks up the receptionist from an opaque route id (never the slug, never a client claim) plus the provider's signature check; raw-body access for signature checks; websocket upgrade for media.
- Drain-on-dispose in every real adapter: one singleton instance per receptionist owns its sessions, and `dispose()` stops new work and lets live sessions finish.
- `Transport` implementations in the application for `calls` (and later `meetings`): audio frames in and out as `AsyncIterable<Uint8Array>` with an `AbortSignal`.
- In-memory call state: `node:sqlite` is synchronous, so no store or audit write happens in the audio path; per-call state lives in memory and is written once at call end.
- All three contract suites are written before any contract freezes: for each of `numbers`, `calls`, `stt`, `tts` and `llm`, the conformance suite (built with `defineConformance`) is written against three providers first, and the contract is frozen only after all three pass.
- Dockerfile follow-ups from F3b: local model weights on the volume and a writable cache path, a sized tmpfs for audio, egress to providers, and a published loopback port behind a proxy or a tunnel for webhooks.

**What the next epic can rely on.** The registry, descriptor (version 1), scope, secret grammar and `secrets.local`; the resolver with its revision and drain behaviour; the settings model and the install-level `public_base_url`; the wizard framework and the three-adapter extension proof; the guarded public reader and `PublicEntry` (optional `./public` entry); the `memory` contract (unstable) with `memory.builtin`; `Transport` types; the empty public listener with its mount injection; the container image and `container-check`; `ci`, `scripts/verify` and the guard.

**What it must not assume.** `KnowledgeStore`-style methods beyond `put` and `get`, a jobs table, any public route, an `llm` contract, a compose file or published image, a second memory or secrets adapter, that `node:sqlite` is imported anywhere but `src/store/sqlite.ts`, that `dev` history is free of host paths, that a `:slug` route parameter has been tested (the slug check for routes moves to that epic), and that the engine may use any built-in beyond `node:crypto` and `node:events` without a reviewed change.

## Part 10: Story breakdown

Stories are sized S, M or L. `‖` marks stories that are safe to build in parallel with the story named beside them; stories that touch `apps/receptionist/src/core/main.ts` or `scripts/verify` are serialised even when their `depends_on` list is empty, in the order of the table. Every behaviour (B-number) belongs to exactly one story; a behaviour whose id carries another phase's number is listed with the story that builds it (B1.4 is built in F0). Requirements are the PRD S0 ids R0.1 to R0.17. Each story is one branch commit series inside its phase's PR; the phase PR is the unit that merges to `dev`. The `security:plan-audit` gate sits on `f4-adapters-doc` (before the F4 PR merges) and `security:impl-audit` runs after F5 and F6.

| Story | Phase | Size | depends_on | Parallel | Behaviours | Requirements |
|---|---|---|---|---|---|---|
| `f0-workspaces-boundary` | F0 | M | none | | B0.4, B0.5, B0.6, B0.7, B0.8, B0.9, B0.13, B0.14 | R0.1, R0.6, R0.17 |
| `f0-health-node-check` | F0 | S | f0-workspaces-boundary | ‖ f0-sqlite-redact | B0.1, B0.2, B0.3 | R0.1, R0.3 |
| `f0-sqlite-redact` | F0 | S | f0-workspaces-boundary | ‖ f0-health-node-check | B0.10, B0.11 | R0.1, R0.9 |
| `f0-verify-ci` | F0 | M | f0-workspaces-boundary | | B0.12, B1.4 | R0.1, R0.11 |
| `f1-scan-rules` | F1a | M | none | | B1.1, B1.12, B1.13 | R0.9 |
| `f1-licence-template` | F1a | S | none | ‖ f1-scan-rules | B1.15 | R0.11, R0.12 |
| `f1-scrub-apply` | F1a | M | f1-scan-rules | | B1.2, B1.3, B1.8, B1.11, B1.14 | R0.9, R0.12 |
| `f1-guard-hooks` | F1b | M | f1-scan-rules | | B1.5, B1.6, B1.9, B1.10, B1.16, B1.17, B1.18 | R0.11 |
| `f1-docs-reconcile` | F1b | M | f1-scrub-apply | ‖ f1-guard-hooks | B1.7 | R0.13 |
| `f2-slug-paths` | F2 | S | none | | B2.6, B2.6b | R0.2 |
| `f2-home-token` | F2 | S | none | ‖ f2-slug-paths | B2.8, B2.14, B2.15 | R0.3, R0.5 |
| `f2-store-migrate` | F2 | M | f2-slug-paths | | B2.1, B2.2, B2.3, B2.4, B2.5, B2.7 | R0.2, R0.4 |
| `f2-init-commands` | F2 | M | f2-home-token, f2-store-migrate | | B2.9, B2.10, B2.12 | R0.3, R0.4, R0.5 |
| `f2-init-recovery` | F2 | M | f2-init-commands | ‖ f2-smoke | B2.11, B2.16 | R0.3 |
| `f2-smoke` | F2 | S | f2-init-commands | ‖ f2-init-recovery | B2.13 | R0.3, R0.4 |
| `f3-listeners-auth` | F3a | M | none | | B3.1, B3.2, B3.3, B3.4, B3.5, B3.6, B3.15, B3.17, B3.18 | R0.7 |
| `f3-token-cmds` | F3a | S | none | ‖ f3-listeners-auth | B3.11, B3.16 | R0.3, R0.5 |
| `f3-doctor` | F3a | M | none | ‖ f3-listeners-auth | B3.10, B3.19 | R0.3, R0.5 |
| `f3-start-status` | F3a | M | f3-listeners-auth | | B3.7, B3.8, B3.9, B3.14 | R0.3, R0.5, R0.6 |
| `f3-dockerfile` | F3b | M | f3-start-status | | B3.12, B3.20 | R0.10 |
| `f3-container-check-ci` | F3b | M | f3-dockerfile | | B3.13, B3.21 | R0.10, R0.11 |
| `f4-engine-types` | F4 | M | none | | B4.18, B4.19, B4.20 | R0.14, R0.17 |
| `f4-paper-calls-adapter` | F4 | S | f4-engine-types | ‖ f4-registry-resolver | B4.23 | R0.14 |
| `f4-registry-resolver` | F4 | M | f4-engine-types | | B4.1, B4.4, B4.5, B4.6, B4.15, B4.17 | R0.6, R0.14 |
| `f4-secrets-local` | F4 | M | f4-engine-types | ‖ f4-registry-resolver | B4.2, B4.3, B4.9, B4.11, B4.13, B4.16 | R0.5, R0.6, R0.14 |
| `f4-conformance-testing` | F4 | M | f4-registry-resolver | | B4.21, B4.22 | R0.14, R0.17 |
| `f4-adapters-cli-doctor` | F4 | M | f4-registry-resolver, f4-secrets-local | | B4.7, B4.8, B4.10, B4.12, B4.14 | R0.14 |
| `f4-adapters-doc` | F4 | S | all other F4 stories | | B4.24 | R0.13, R0.14 |
| `f5-settings-model` | F5 | M | none | | B5.1, B5.2, B5.3, B5.4, B5.5, B5.6, B5.7, B5.8, B5.9, B5.14, B5.15, B5.16 | R0.4, R0.15 |
| `f5-memory-contract-builtin` | F5 | M | none | ‖ f5-settings-model | B5.10, B5.13, B5.19, B5.20 | R0.6, R0.8 |
| `f5-guarded-reader` | F5 | M | f5-memory-contract-builtin | | B5.17, B5.18 | R0.8 |
| `f5-swap-proof` | F5 | M | f5-settings-model, f5-guarded-reader | | B5.11, B5.12 | R0.8, R0.14 |
| `f5-adapters-doc` | F5 | S | f5-swap-proof | | B5.21 | R0.13 |
| `f6-wizard-plan-runner` | F6 | M | none | | B6.1, B6.2, B6.7 | R0.16 |
| `f6-answers-file` | F6 | S | f6-wizard-plan-runner | ‖ f6-apply-rollback | B6.4, B6.13, B6.14, B6.15 | R0.5, R0.16 |
| `f6-apply-rollback` | F6 | L | f6-wizard-plan-runner | ‖ f6-answers-file | B6.3, B6.5, B6.6, B6.16, B6.17, B6.18 | R0.5, R0.16 |
| `f6-extension-proof-x3` | F6 | M | f6-wizard-plan-runner | ‖ f6-apply-rollback | B6.9, B6.10 | R0.16, R0.17 |
| `f6-settings-wizard-cmd` | F6 | S | f6-apply-rollback | | B6.8 | R0.15, R0.16 |
| `f6-readme-readthrough` | F6 | S | all other F6 stories | | B6.11, B6.12 | R0.3, R0.4, R0.16 |
| `f7-pack-install-dryrun` | F7 | M | f6-extension-proof-x3 | | B7.1, B7.2, B7.3, B7.4, B7.6, B7.7, B7.8 | R0.1, R0.11 |
| `f7-handoff-dod` | F7 | S | f7-pack-install-dryrun | | B7.5, B7.9 | R0.13 |

**Counts.** Ten phases, forty-one stories (F0 four, F1a three, F1b two, F2 six, F3a four, F3b two, F4 seven, F5 five, F6 six, F7 two), one phase PR each, ten PRs. The only L story is `f6-apply-rollback`; split it into apply and rollback if it runs long. Stories that touch `apps/receptionist/src/core/main.ts` or `scripts/verify` and so serialise inside their phase: `f0-verify-ci`, `f1-scrub-apply`, `f1-docs-reconcile`, `f2-init-commands`, `f3-start-status`, `f3-container-check-ci`, `f4-adapters-cli-doctor`, `f5-swap-proof`, `f6-apply-rollback`, `f7-pack-install-dryrun`.
