# Horizontal Plan: cardea-s0-foundation

> **Amended by D44 (2026-12-12).** No GitHub Actions: no workflows, no CI checks and nothing that depends on Actions. Every statement below about a CI workflow, a workflow lint, the branch guard workflow, the dry-run release workflow, SHA-pinned actions, a green `ci` check or a squash merge by the operator is superseded. `scripts/verify` is run locally before the PR; the Pantheon gate re-runs it on merge and writes the gate summary into the PR body; the review closer merges with a merge commit; the operator never merges (D43, D44). See the structured outline.

> **Amended by the structured outline (2026-12-11, D24).** Phase F1 is split into F1a (personal-data scan, host-path scrub, licence, templates) and F1b (guard, hooks, docs reconciliation), and phase F3 into F3a (listeners, auth, doctor, token commands, start and status) and F3b (Dockerfile, container check, CI environment), so the epic has ten phases and ten PRs. The Dockerfile and a local container run are in this epic, phase F3b; only compose, the hosting guide and image publishing move to the next epic. Where this document and `structured-outline.md` differ, the outline wins. The text below is left as approved.

Input: `design-discussion.md` (revision 5, section 9 including 9.11), `research-brief.md`, PRD S0 (R0.1 to R0.17), decisions D8 to D23, the team review of the first plans, `.pHive/CONTEXT.md` and `.pHive/cross-cutting-concerns.yaml`. This is the breadth map: what each layer needs overall, not the order. The repository has docs only, so every code layer is new; "modified" means an existing doc or config file.

What changed from the previous revision. The operator's newest direction (D20 to D23) makes the core purpose a conversational screener that takes calls and joins meetings, with the conversation engine extractable as its own module. This epic is therefore cut down to what the next epic ("conversation engine and phone calls") needs underneath it, plus what keeps an install safe. Every layer and item below passed two tests: does the next epic need it to exist first, and does the safety of an install need it. What failed both was cut or moved; the list is in the vertical plan, section 1.

Paths are the proposed source layout. They are proposals until the first slice creates them.

```
package.json                  root: private, npm workspaces ["packages/*", "apps/*"], version 0.1.0-dev.0
packages/conversation/        @cardea/conversation, the extractable engine package
  src/secret.ts               Secret wrapper
  src/capabilities/           ids (engine ids), descriptor, scope, registry, resolver, secret keys
  src/memory/                 memory contract, PublicEntry, guarded public reader, memory.builtin
  src/trust/                  no-tools marker type
  src/testing/                conformance harness, test-only adapters, in-memory ScopeStorage (export "./testing")
  test/                       boundary test, mechanism tests, memory conformance
apps/receptionist/            @cardea/receptionist, the receptionist application
  src/capabilities.ts         all ten reserved ids and who owns each contract
  src/adapters/               secrets-local, index (the static list of adapters)
  src/cli/  src/wizard/  src/settings/  src/home/  src/store/  src/log/  src/http/  src/core/
  test/                       mirrors src/, plus fixtures, smoke
scripts/                      verify, scan, scrub-host-paths, guard, smoke, container-check, hooks
Dockerfile, .dockerignore     the local container image (hardened; no compose, no published port)
docs/                         adapters.md, handoff-epic-2.md, plus the reconciled deep-dive files
.github/                      workflows (ci, guard, release-dry-run), dependabot, PR template
```

The dependency rule between the two packages is one-way and enforced by test from the first slice: `apps/receptionist` may import `@cardea/conversation` (its package entry and `./testing` only); `@cardea/conversation` imports nothing from the application, from HTTP, from the CLI, from `node:sqlite` or from anything but its one declared dependency (Zod) and a short list of Node built-ins.

## 1. Layer Inventory

| # | Layer | Today | What this epic does to it |
|---|---|---|---|
| L1 | Workspace and package boundary | none | new: npm workspaces, two packages, TypeScript project references, the import-boundary test |
| L2 | Engine: adapter mechanism | none | new, in `@cardea/conversation`: capability ids it consumes, adapter descriptor, scope, registry build rules, resolver, secret key format, conformance harness, test-only adapters |
| L3 | Engine: memory interface and built-in adapter | none | new, in `@cardea/conversation`: `memory` contract, visibility, `PublicEntry`, guarded public reader, `memory.builtin`, no-tools marker, `Secret` |
| L4 | CLI | none | new: `cardea` with `init`, `doctor`, `start`, `receptionist add\|list`, `token show\|rotate`, `settings`, `adapters`, `version` |
| L5 | Wizard framework | none | new: plan builder, runner, prompt and answers-file front ends, core steps |
| L6 | Settings model | none | new: per-receptionist type, level, response rules, adapter per capability; change commands |
| L7 | Config and instance home | none | new: home resolution and guards, environment, `.env.example` |
| L8 | Registry database and receptionist store | none | new: `instance.db`, one SQLite file per receptionist, slug rules, forward-only migrations, audit |
| L9 | Secrets in the application | none | new: `secrets.local` adapter, operator token file, the application's capability list |
| L10 | HTTP listeners and auth | none | new: Fastify 5 operator listener, optional empty public listener, bearer token, status route |
| L11 | Logging, audit and redaction | none | new: one `redact()`, Pino logger, `audit_log` writer, `system_audit` |
| L12 | Tooling | none | new: TypeScript, Biome, vitest, `scripts/verify`, hooks, smoke |
| L13 | CI, guard and release dry run | none | new: `ci.yml`, `guard.yml`, `release-dry-run.yml`, Dependabot for actions, workflow-lint test, pack-contents test |
| L14 | Docs and repository hygiene | README, KICKOFF, CLAUDE.md, deep-dive, `.pHive/` | modified: reconcile stale text, scrub host paths; new: LICENSE, `docs/adapters.md`, personal-data scan, scrub script, handoff |

Untouched on purpose, and where each goes: the conversation engine's turn loop, model adapter contracts and all behaviour (epic 2); every adapter for `numbers`, `calls`, `meetings`, `stt`, `tts`, `llm`, `calendar`, `email` and their contracts (epic 2 for the phone path, epic 3 for meetings); Pantheon registration and sibling-god clients (separate, D9); accounts, billing, metering (never here, D8); public routes, webhooks, jobs table (epic 2 and later); the compose file, hosting guide, image publishing, release gate, SECURITY.md and history scan (epic 2; the Dockerfile itself stays in this epic, in L12, built in slice F3); the real knowledge graph, receptionist backup and removal, a second memory adapter (epic 4).

## 2. Per-Layer Requirements

### Layer L1: Workspace and package boundary

RESPONSIBILITY: make the engine's independence a property of the build, not of intention.

FILES: `package.json` (root), `tsconfig.base.json`, `packages/conversation/package.json`, `packages/conversation/tsconfig.json`, `apps/receptionist/package.json`, `apps/receptionist/tsconfig.json`, `packages/conversation/test/boundary.test.ts`, `apps/receptionist/test/boundary/engine-entry.test.ts`.

NEEDS:
- npm workspaces over `packages/*` and `apps/*`; one lockfile; `engine-strict` in `.npmrc`; `engines.node >=24.15` on all three `package.json` files.
- `@cardea/conversation` declares one runtime dependency (`zod`) and exports two entries: `.` and `./testing`. The application declares the engine as a workspace dependency; the engine does not declare the application, so a TypeScript import of it fails to resolve.
- TypeScript project references: the application references the engine; the engine references nothing in the repository.
- Boundary test in the engine package: every import specifier in `packages/conversation/src` is either relative, `zod`, or on a short allowlist of Node built-ins (`node:crypto`, `node:path`); anything else fails, and so does any specifier naming `apps/`, `@cardea/receptionist`, `fastify`, `pino`, `node:sqlite`, `node:http`, `node:readline` or `node:fs`. The engine `package.json` dependency list must equal `["zod"]`.
- Boundary test in the application: it imports the engine only through `@cardea/conversation` or `@cardea/conversation/testing`, never a deep path.
- The reuse proof: a test in the engine package builds a registry and resolver for a toy capability and a toy adapter, with a toy scope that is not a receptionist, importing only from the engine. This is the "another product can plug in" claim as a test.

DEPENDS ON: L12.

### Layer L2: Engine: adapter mechanism

RESPONSIBILITY: the one place that says what a capability, an adapter and a scope are, so any product that uses the engine can register its own adapters. It knows nothing about receptionists, the store, settings storage, HTTP or the CLI.

OWNER AND REASON: `@cardea/conversation` owns the mechanism. The engine itself consumes adapters (memory now; `llm`, `stt`, `tts` in epic 2), so it cannot depend on the application for the thing it runs on. A product that reuses the engine has no receptionist and no Cardea home; it passes its own scope, its own list of adapters and its own way of choosing between them. The application is one consumer of the mechanism, not its owner. The descriptor carries wizard steps as data, so the step and field types live here; the plan builder, the runner and the settings model are the application's front end and stay there.

FILES: `packages/conversation/src/capabilities/{ids,descriptor,scope,registry,resolver,secret-keys}.ts`, `packages/conversation/src/testing/{conformance,test-adapters,storage}.ts`.

NEEDS:
- Capability ids the engine consumes: `secrets`, `memory`, `llm`, `stt`, `tts`. The application reserves the rest in its own `capabilities.ts`: `numbers`, `calls`, `meetings`, `calendar`, `email`. The application passes the combined ten to the registry. A registry accepts whatever closed id list its consumer gives it. Epic 2 may move the `calls` and `meetings` contracts into the engine if its turn loop needs a channel contract; reserving the ids in the application costs nothing now.
- Contracts: `secrets` (resolve, set, delete, names, scoped to one scope) and `memory` (L3). All other ids carry `unknown`.
- Descriptor: `id` (`<capability>.<name>`, stable, never renamed), `capability`, `title`, `summary`, `firstParty`, `needsStorage?`, `lifecycle?` (`singleton` or `session`, a reserved hint, no behaviour), `routes?` (reserved type for adapter-contributed routes mounted by the core, never by the public module; no behaviour), `settingsVersion`, `settingsSchema` (strict), `secrets: SecretSpec[]` (`{ name, purpose, required, receptionistOnly? }`), `wizardSteps` (data), `doctor(ctx)`, `create(scope, settings)`.
- Dropped from the earlier descriptor: the `features` list, per-adapter `migrateSettings` (the version number stays), `fallbackToInstall` (replaced by the key format), doctor timeouts and `--online`.
- `Scope`: `{ id, displayName, secrets, dir, storage? }`. `secrets` resolves only names declared in the adapter's own specs. `storage` exists only for a first-party adapter with `needsStorage`, and is a small key-value port the host provides; it is never the store. No scope member, and nothing handed to `create` or to `doctor`, exposes the registry, the resolver, another capability or another scope. Composition across capabilities (a call using stt, tts, llm and memory together) happens in the layer above, in the application or the engine's turn loop in epic 2, never in an adapter.
- Secret key format: `<scope-id>/<adapter-id>/<NAME>`, with an install-level default stored under the reserved scope `_install` and the same adapter id and name. Resolution: the scope's own key first, then the install default unless the spec says `receptionistOnly`. A name not in the adapter's specs is refused. The operator token's name is reserved and refused for any spec. `doctor` lists every use of an install default.
- Registry build rules (all with the adapter named in the error): id prefix equals capability; unique id; settings or secrets present with no wizard steps; no `doctor`; `needsStorage` on a non-first-party adapter; a spec using the reserved token name. A failure to build is a failure to start.
- Resolver: `createResolver({ registry, choose(scopeId, capability) -> { adapterId, settings, revision } | null, scopeFor(scopeId) })`. It validates settings with the adapter's schema, calls `create` once, caches against the revision, rechecks the revision on each call, calls `dispose()` on a replaced instance, and returns `unavailable` with a reason when `create` rejects. It never throws to the caller.
- Conformance harness exported from `./testing`: `runMemoryConformance(factory)`. No separate suite for `secrets` (one adapter, tested directly).
- Test-only adapters exported from `./testing`: a second memory adapter, a secret-bearing adapter, a failing adapter. They are not in any production list.
- Documented rules (`docs/adapters.md`, L14): adapters are trusted in-process code and can reach `process.env`; the import-boundary tests are lint, not a sandbox; there is no dynamic loading, and "third party" means a pull request or a fork for now.

DEPENDS ON: L3 (memory types are in the same package), L12.

### Layer L3: Engine: memory interface and built-in adapter

RESPONSIBILITY: the `memory` capability's contract, the visibility rule, and the one adapter that works with nothing else installed.

FILES: `packages/conversation/src/memory/{contract,public-entry,public-reader,builtin}.ts`, `packages/conversation/src/secret.ts`, `packages/conversation/src/trust/no-tools.ts`, `packages/conversation/src/testing/memory-conformance.ts`.

NEEDS:
- Contract: `put(key, value, visibility?)`, `get(key)`, `public(): PublicKnowledgeReader`. Visibility is `public | private`, default `private`. Marked unstable: epic 2 defines what the conversation engine needs from memory, epic 4 the graph.
- `PublicEntry`: an allowlisted strict Zod shape that cannot carry private data. `PublicKnowledgeReader` methods return only `PublicEntry`.
- Guarded public reader, exported by the engine so every consumer wraps the same way: `guardedPublicReader(getMemory)` fetches the memory instance per request through the resolver (never holds one from startup), strict-parses every result with the `PublicEntry` schema, and fails closed to an empty reader when the adapter is unavailable, disposed, throws, or has no visibility support. It never falls back to the previous adapter.
- `memory.builtin`: first party, `needsStorage`. Stores entries through `scope.storage` as JSON with the visibility next to the value; a missing or unreadable visibility is read as `private`. The engine also ships an in-memory `ScopeStorage` for tests and for products that bring no database. The application provides the SQLite-backed storage (L8).
- `Secret`: redacts in `toString`, `toJSON` and `util.inspect`; used by the scope's secret resolver and by the application's logger.
- No-tools marker: a branded type that the `llm` contract of epic 2 must use for any call that reads untrusted text. Documented as an invariant: an LLM call that reads untrusted text has no tools and no internal records. The contract itself stays open (a voice turn needs streaming and latency budgets).
- Conformance suite for memory: default private; scope A never reads scope B; the public reader returns only `PublicEntry` values; a hostile adapter that returns an extra field is stripped or rejected by the guarded reader; tampered or missing visibility resolves to private; an in-flight reader call during a swap does not serve from a disposed adapter.

DEPENDS ON: L2.

### Layer L4: CLI

RESPONSIBILITY: the only entry point a person uses. Parses commands, calls services, prints results and the next step. Holds no business logic.

FILES: `apps/receptionist/src/cli/main.ts` (the `bin` entry; checks `process.versions.node` before importing `node:sqlite`), `src/cli/commands/*.ts`, `src/cli/prompt.ts`, `src/cli/output.ts`.

COMMANDS NEEDED:
- `cardea version`
- `cardea init [--yes] [--answers <file>] [--receptionist <slug>] [--brand <name>] [--blurb <text>] [--type <type>]`
- `cardea receptionist add | list` (same flags as `init`; `add` is the same wizard)
- `cardea doctor [--json]` (exit non-zero on a blocking failure)
- `cardea start`
- `cardea token show [--header-file <path>] | rotate`
- `cardea settings show | set | adapter | wizard`
- `cardea adapters list | show | check`
- Global: `--home <dir>` and `CARDEA_HOME`; `--json` where output is data.

BEHAVIOUR: no flag accepts a secret (tested); secrets come from stdin, `--*-file`, `*_FILE` or the environment; `umask 077` at start; after each command the one next command is printed; every error names the missing setting or the fix; run in the repo as `npm run cardea -- <command>` (a root script over `node apps/receptionist/dist/cli.js`).

Not here: `receptionist remove | backup` and `init --example` (moved, see the vertical plan).

DEPENDS ON: L5 to L11 (services), L12 (build).

### Layer L5: Wizard framework

RESPONSIBILITY: assemble one setup flow from core steps and adapter-contributed steps; run it with an interactive or scripted front end; apply the result atomically. Adding a capability's setup is adding an adapter, nothing else.

FILES: `apps/receptionist/src/wizard/{plan,runner,answers,apply}.ts`, `src/wizard/steps/core.ts`. The step and field types are in the engine (L2).

NEEDS:
- `buildWizardPlan(registry, preset, answers)` is pure and returns the next step. Plan order: identity (slug, brand, blurb), type, one adapter choice per capability that the type asks about and that has at least one registered adapter, the chosen adapters' own steps filtered by `when`, review, apply, verify. A capability with no adapter is shown as one line, "not available in this version", and skipped.
- The plan reads capability ids only from the registry and the type preset table. No wizard, settings or CLI code branches on a specific capability id. This is what makes epic 2's "bind a phone number" a `numbers` adapter with steps and nothing else, and it is tested (L5 extension test).
- Field kinds: text, choice, boolean, number, secret; each has a Zod schema and optional default. Plans are JSON-serializable so a later UI can render them.
- Front ends: interactive on `node:readline/promises` (no dependency; no echo for secrets), `--answers <file>`, `--yes`. The answers file rejects inline values for secret fields and accepts only `*_FILE` references; the token-shaped-value check runs on it. A note in the docs: piping answers into a prompt puts secrets in shell history.
- Apply is one transaction for the profile, settings and audit rows, then secrets through the `secrets` adapter; a secret-write failure after the commit deletes the partial secrets and the receptionist this run created (rollback test).
- `settings wizard <slug> [capability]` runs adapter choice, adapter steps, review, apply and verify for one capability.
- The simplest path (name, brand, blurb, accept every default) finishes with the built-in memory and nothing else.
- The extension test: a test-only adapter of the reserved capability `numbers`, with a settings schema, a secret field, a conditional step and a `doctor` check, registered through a test registry only. The test asserts that the plan includes its steps, that apply stores its settings and its secret through `secrets.local` and nowhere else, that `settings show` and `doctor` report it, and that no file under `src/wizard`, `src/settings`, `src/cli` or `src/http` mentions a capability id other than through the id list and the preset table.

DEPENDS ON: L2 (descriptors), L6 (what it writes), L8 (apply), L9 (secrets).

### Layer L6: Settings model

RESPONSIBILITY: the receptionist's recorded choices and the rules for changing them.

FILES: `apps/receptionist/src/settings/{schema,presets,service}.ts`.

NEEDS:
- Document: `settings_version`; `type` (a string validated against the type-preset table in code, not a closed enum in the stored document); `level` (`basic | responding`); `response_rules` (own `version`, `may_respond` default false, unknown keys preserved so epic 4 adds fields without a migration); `adapters`, a map keyed by capability id to `{ id, settings }` or `null`. Adding or splitting a capability needs no schema change.
- Type presets are code data: default level, the capabilities the wizard asks about, the capabilities a type requires (`requires(type)`, never stored per receptionist). Three types: `incoming-calls`, `full`, `internal-call-centre`; the last asks for a memory adapter and gives no default.
- Storage: a `settings` table (one row per top-level key) and a `settings_revision` counter in `meta`, in the receptionist's own file. The database is authoritative.
- Validation on every write: the adapter id belongs to the capability in the registry; the adapter's strict schema accepts the settings; response rules parse (permissively). Stored settings naming an adapter this version does not know make only that receptionist `blocked`.
- Safety rules: `may_respond` stays false until set explicitly whatever the type; raising `level` or `may_respond` needs an explicit confirmation (`--yes` or a prompt).
- Audit: one `audit_log` row per change with the key, the from and to values for `level`, `may_respond`, `type` and adapter ids, and the actor (`cli` plus OS user). Setting values and secrets never go to the audit log.
- Changing an adapter does not move data: the old adapter's data stays where it is and switching back finds it; the command says so and needs `--yes`. Unencrypted data at rest resurfaces on switching back, and an adapter that keeps data outside its own directory is outside what `remove` can delete; both are documented.

DEPENDS ON: L2 (adapter ids and schemas), L8 (storage, audit).

### Layer L7: Config and instance home

RESPONSIBILITY: find the home, refuse unsafe ones.

FILES: `apps/receptionist/src/home/{resolve,guards}.ts`, `.env.example`.

NEEDS:
- Resolution: `--home`, then `CARDEA_HOME`, then an XDG data directory; tests use a temp directory under `TMPDIR`.
- Guards: realpath not inside this checkout or any git work tree; directories 0700; secret and database files (`.db`, `-wal`, `-shm`, `secrets.env`) 0600; refuse otherwise.
- Environment: `CARDEA_PORT` (8752), `CARDEA_HOST` (127.0.0.1), `CARDEA_PUBLIC_PORT` (unset), `CARDEA_HOME`, `*_FILE` variants, all in `.env.example` without values.
- Layout: `instance.db`, `secrets.env`, `receptionists/<slug>/{cardea.db, secrets.env, adapters/}`.
- Not here: a per-receptionist YAML seed (the wizard and the answers file are the one scripted path).

DEPENDS ON: L9, L11.

### Layer L8: Registry database and receptionist store

RESPONSIBILITY: what the install knows about its receptionists, and one SQLite file per receptionist that is structurally unable to read another.

FILES: `apps/receptionist/src/store/{sqlite,system-store,receptionist-store,slug,migrate,storage}.ts`, `src/store/migrations/registry/*.sql`, `src/store/migrations/receptionist/*.sql`.

NEEDS:
- `sqlite.ts` is the only file that imports `node:sqlite`; it reports `sqlite_version()` and FTS5 support. Promise-returning `Store` interface; WAL, `busy_timeout`, `foreign_keys=ON` on every connection.
- `instance.db`: `receptionists` (slug, status `ready | blocked`, relative path, cached schema level), `system_audit` (kind, opaque id, ts), `schema_migrations`. No heartbeat table, no install settings table.
- Slug rule `[a-z0-9-]{1,32}`, no leading hyphen, reserved names rejected, validated at every entry (CLI, registry read, answers file) and again before any join; realpath containment under `receptionists/`; symlinks refused. A slug becomes a path only through a registry row.
- Per-receptionist file: `profile`, `audit_log` (actor, kind, from_state, to_state, rule_id, ref_id, ts), `schema_migrations`, `meta` (fixed `application_id` plus its own receptionist id, checked on open), `settings` and `adapter_kv` (added by migration 0002, which also proves migrations run on an existing file). `adapter_kv` is the table behind `ScopeStorage`: rows keyed by adapter id and key, so one adapter cannot read another's rows.
- Migration runner: forward-only, per receptionist, idempotent; one failure marks that receptionist `blocked` and the others start.
- `SystemStore` serves only the registry and the migration runner and cannot be imported from `http/` or `adapters/` (test).
- Not here: `backup`, `remove` and the `removing` state, a default policy row, a `jobs` table.

DEPENDS ON: L7, L11.

### Layer L9: Secrets in the application

RESPONSIBILITY: no secret value in a log, a setting, an answers file or an LLM context; one adapter that stores them.

FILES: `apps/receptionist/src/adapters/secrets-local.ts`, `src/adapters/index.ts` (the static list: `secrets.local` and the engine's `memory.builtin`), `src/capabilities.ts`.

NEEDS:
- `secrets.local`: environment variables and 0600 files (`secrets.env` per receptionist and for the install under `_install`), `*_FILE` variables; implements the key format of L2; install-wide choice, audited, first-party only. In this epic the choice is fixed to `secrets.local`; storing a choice waits for a second secrets adapter. Swapping it would not move the operator token.
- Operator token: 256-bit CSPRNG, written to the install `secrets.env` at 0600, never printed by `init`, shown by `token show`, replaced by `token rotate`. `token show --header-file <path>` writes an `Authorization` header file at 0600 so demo commands never put the token in a process listing.
- Documented honestly: 0600 protects against other local users only; nothing is encrypted at rest; environment variables show in `/proc`.

DEPENDS ON: L2, L7.

### Layer L10: HTTP listeners and auth

RESPONSIBILITY: the operator listener and the empty public listener, with the boundary between them.

FILES: `apps/receptionist/src/http/{operator,public,auth}.ts`, `src/http/routes/{health,status}.ts`, `src/core/main.ts` (the composition root).

NEEDS:
- Operator listener on `CARDEA_HOST:CARDEA_PORT`, default `127.0.0.1:8752`.
- `GET /health` returns `{"status":"ok","service":"cardea","version":"<app package.json version>"}`, no token; `GET /api/v1/status` lists every receptionist with its state behind the bearer token.
- Bearer token on everything else; constant-time compare; failed auth logged without the token; not accepted on a public route.
- Public listener off unless `CARDEA_PUBLIC_PORT` is set; a separate Fastify instance; its file imports no store, registry or adapter module (test); it serves nothing. Setting the variable writes a system audit row and a startup log line. Startup refuses one port for both. `/public/*` and `/webhooks/*` return 404 on the operator listener, and operator routes 404 on the public one.
- The composition root wires the registry, the resolver, the store and the engine's guarded public reader; it is the only join between them.
- The service reads the registry per request so `receptionist add` is live; the resolver sees settings changes through the revision.
- `CARDEA_HOST=0.0.0.0` is accepted (the container sets it); `doctor` notes any non-loopback bind and says the port must not be published to the internet.
- The CLI and filesystem are the only write path: no write routes.
- Not here: read-only adapters and settings routes (UI epic), any public route, the receptionist-binding helper and the visitor-facing module (epic 2's first public route).

DEPENDS ON: L2, L3, L8, L9, L11.

### Layer L11: Logging, audit and redaction

FILES: `apps/receptionist/src/log/{redact,logger,audit}.ts`.

NEEDS:
- One `redact()` used by the logger, `last_error` and audit writes; Pino redacts `authorization`, `x-*-signature` and cookie; bodies are never logged.
- `audit_log` columns fixed, opaque ids only; kinds `receptionist_created`, `settings_changed`, `adapter_changed`, `token_rotated`; `system_audit` records creation and the enabling of the public listener.
- Tests: a fake secret and body never appear in output; an audit row never holds a setting value.

DEPENDS ON: L3 (`Secret`), L8.

### Layer L12: Tooling

FILES: `package.json` files, `package-lock.json`, `.npmrc`, `tsconfig.base.json`, `biome.json`, `vitest.workspace.ts`, `scripts/verify`, `scripts/smoke`, `scripts/container-check`, `scripts/hooks/{pre-push,pre-commit}`, `.gitignore`, `Dockerfile`, `.dockerignore`.

NEEDS:
- Strict ESM TypeScript (`NodeNext`), `tsc -b` to `dist/`; Biome; vitest with temp-directory SQLite and no network; npm; versions pinned from `npm view` at install time.
- `scripts/verify`, stop at first failure: `npm ci`, lint, typecheck, build, tests (all workspaces), scan, the docs-check grep, `npm audit --omit=dev`, then from slice F2 the smoke; it ends with `VERIFY OK <commit> <date>`. CI runs this same script.
- Docs-check grep in verify: the statements that must stay (nothing encrypted at rest, adapters are trusted in-process code, no dynamic loading, the pre-push hook is bypassable) and the stale strings that must not return ("Postgres-ready", "queued to tack into").
- `scripts/smoke`: fresh clone of `HEAD` into a temp directory, `npm ci`, build, the README commands (`init --yes`, `receptionist add`, `doctor`, `start`, status), assert isolation, tear down.
- Hooks, installed on request: `pre-push` refuses `dev` and `main`; `pre-commit` runs the scan and the host-path check on staged files; `doctor` notes when they are missing.
- Tests honour `TMPDIR` and clean up.
- Container (slice F3): `Dockerfile` with the base image pinned by digest, multi-stage, `npm ci --omit=dev` in the runtime stage, an explicit numeric non-root user, a read-only root with tmpfs `/tmp`, `/data` as the instance home and volume, a `HEALTHCHECK` through the container's own node fetch, and `0.0.0.0` set only in the image environment (the code default stays `127.0.0.1`); no published port by default; one container per volume, with `init` run against the same volume. `.dockerignore` excludes `.env*`, `.git` and `.pHive`. `scripts/container-check` builds and runs it locally (it needs a container engine and network, so `verify` runs it when an engine is present and CI requires it). A Dockerfile lint test needs neither. Compose, the hosting guide and image publishing are epic 2's.

DEPENDS ON: nothing; everything depends on it.

### Layer L13: CI, guard and release dry run

FILES: `.github/workflows/{ci,guard,release-dry-run}.yml`, `.github/dependabot.yml`, `.github/pull_request_template.md`, `scripts/guard`, `test/workflows/*.test.ts`.

NEEDS:
- `ci.yml`: one job named `ci` (stable, so it can become a required check); triggers `pull_request` to `dev` and `main`, `push` to `dev` and `main` (read-only, no secrets), and `workflow_dispatch`; `permissions: contents: read`; `persist-credentials: false`; every action pinned by full SHA; Node 24; runs `scripts/verify`; never `pull_request_target`.
- `guard.yml`: on push to `dev` and `main`, runs `scripts/guard`: fail and open an issue when a commit has no merged PR ("merged PR" means the commit is associated with a merged PR through the API, because squash commits are not merge commits) or when the PR head SHA had no green `ci`. The script is tested with a stubbed `gh`. Permissions are `issues: write`, `pull-requests: read`, `contents: read` only; commit messages and author names reach the script through `env`, never interpolated into `run`. Detection only.
- Workflow-lint test over every workflow: SHA-pinned actions, `permissions` present, no `pull_request_target`, `persist-credentials: false`, no secrets.
- `release-dry-run.yml`: `workflow_dispatch` only, `permissions: contents: read` (it cannot create a release), runs `scripts/verify`, builds the tarballs with `npm pack`, checks their contents against the allowlist and uploads them as a short-lived workflow artifact. Purpose: the first real tag is not the first run of the YAML. The release workflow, the gate and the tag are epic 2's.
- Pack-contents test: each tarball holds only `dist/`, `package.json`, `LICENSE` and the README; no `.pHive`, `test`, `scripts` or `.env*`.
- PR template that requires the `scripts/verify` output and the slice's demo output. Dependabot for actions.
- Actions availability on this account is unverified; the first code PR proves it.
- Process notes written into the contributor docs: the squash author email must be the noreply address; the future `dev` to `main` PR uses a merge commit, not a squash; a waiting slice branch is rebased after a squash merge with `git rebase --onto`.

DEPENDS ON: L12.

### Layer L14: Docs and repository hygiene

FILES: `README.md`, `KICKOFF.md`, `CLAUDE.md`, `docs/deep-dive/01-architecture-and-contracts.md`, `docs/deep-dive/03-oss-voice-telephony-and-cost-model.md`, `.pHive/CONTEXT.md`, `.pHive/project-profile.yaml`, `.pHive/teams/cardea-team.yaml`, `hive.config.yaml` (all modified); new: `LICENSE` (MIT), `docs/adapters.md`, `docs/handoff-epic-2.md`, `scripts/scan`, `scripts/scrub-host-paths`.

NEEDS:
- Reconcile stale text: README and KICKOFF Pantheon-first wording, the tack-on checklist and the slice order (D20 to D23 supersede the order); the CLAUDE.md Pantheon notes; deep-dive 01 (`brand_id`, "Postgres-ready", shared domain reputation, the adapter section aligned with the descriptor); deep-dive 03 (hosted multi-tenant as the wrapper product); CONTEXT.md (rollout per receptionist, the package layout); project profile and team config (build, lint and test commands).
- README first-run section that matches the wizard exactly, run by the smoke. It states the package layout and that `@cardea/conversation` is the reusable part.
- `docs/adapters.md`: capabilities and adapters, the descriptor, the scope and what an adapter may and may not receive, the key format, the conformance harness, how to write one with the engine's test adapter as the worked example, and the rules (trusted in-process code, no dynamic loading, import tests are lint not sandbox, old adapter data stays at rest unencrypted).
- Whole-tree personal-data scan over `git ls-files`: emails outside `example.com`, `example.org`, `.test`; URL hosts outside an allowlist; calendar URLs; token prefixes; host paths (`home`, `Users`, `$PANTHEON_ROOT/`) and a generic absolute-path rule (`mnt`, `srv`, `var-home`, `tilde-slash`, drive letters); an operator-local denylist file outside the repo (`CARDEA_SCAN_DENYLIST`) for names, hostnames, client and product names and workspace ids, never committed. Runs in `scripts/verify`, CI and the pre-commit hook. No allowlist: the scrub is applied in the guards slice.
- `scripts/scrub-host-paths`: rewrites known host prefixes to placeholders deterministically, with a `--check` mode; applied once to `.pHive/`, `CLAUDE.md` and the docs (D15); the pre-commit hook runs the check so new `.pHive/` files cannot reintroduce a path. A human read of `.pHive/` is a checklist item for that slice. `.pHive` stays out of every tarball.
- Honest statements: nothing encrypted at rest, 0600 limits, hook bypassable, D14 interim.
- Not here: SECURITY.md, the history scan and the fresh-history decision for going public (epic 2's release slice); the history of `dev` keeps host paths until then.

DEPENDS ON: everything it documents; L12 for the scripts.

## 3. Cross-Layer Dependencies

```
DEPENDENCIES (A needs B):

L1 Boundary       -> L12 (build, test runner); constrains L2, L3, L4 to L11 by import direction
L2 Adapter mech.  -> L3 (memory types, Secret live in the same package)
L3 Memory/Secret  -> L2 (descriptor for memory.builtin, ScopeStorage port)
L4 CLI            -> L5 wizard, L6 settings, L2 registry (adapters commands), L7 home, L8 stores, L9 token, L10 (start)
L5 Wizard         -> L2 descriptors (steps), L6 (writes settings), L8 (apply transaction), L9 (secret fields)
L6 Settings       -> L2 (validate adapter id and schema), L8 (settings table, audit)
L7 Home           -> L9 (file modes), L11
L8 Store          -> L7 (home), L11 (audit); provides the SQLite ScopeStorage to L2/L3 through the composition root
L9 Secrets (app)  -> L2 (descriptor, key format), L7 (files, guards)
L10 Listeners     -> L8 (receptionist lookup), L2 (resolver), L3 (guarded public reader), L9 (token), L11
L11 Logging       -> L3 (Secret redaction), L8
L13 CI            -> L12 (scripts/verify)
L14 Docs/scan     -> every layer's final commands, names and file lists
```

Integration seams, where slices can cut:
1. **Package boundary (L1).** Everything is built on one side of it. Cut: the two packages and the boundary test come first, with only `Secret` and `/health` behind them.
2. **Store and registry seam (L8).** Everything that needs a receptionist needs `slug -> handle`. Cut: registry plus one receptionist file first.
3. **Descriptor seam (L2).** The registry, the settings model, the wizard and `doctor` all depend on the descriptor shape. It is the shape epic 2's adapters build on, so it gets the security audit and is proven with test-only adapters before it is used by settings and the wizard.
4. **Scope and storage seam (L2, L8).** The engine's `memory.builtin` needs storage but cannot import the store. The application hands it a `ScopeStorage` backed by `adapter_kv`; the composition root is the only place that knows both.
5. **Resolver and settings revision (L2, L6, L10).** A running service sees a CLI change only through the revision counter. Cut: settings storage before the resolver is called by a route.
6. **Secrets seam (L2, L9, L5).** Adapters declare secrets; the wizard collects them; `secrets.local` stores them. `secrets.local` exists before the first wizard secret field.
7. **Reader seam (L3, L10).** The public reader is produced by an adapter and consumed by code that must not hold an adapter; the composition root and the guarded reader are the only join.
8. **Version seam (L12, L10, L13).** One version string in the package files, read by `/health` and the dry-run job.
9. **Docs seam (L14).** README commands are executed by the smoke, so a doc change and a command change land together.

## 4. Layer Map Diagram

```mermaid
graph TD
accTitle: Layer Map Diagram
accDescr: Relationships between the layers of the Cardea foundation. The engine package layers L2 and L3 depend on nothing in the application. Arrows point from a layer to the layer it depends on.
  subgraph engine[packages/conversation]
    L2[L2 Adapter mechanism]
    L3[L3 Memory and Secret]
  end
  subgraph app[apps/receptionist]
    L4[L4 CLI]
    L5[L5 Wizard framework]
    L6[L6 Settings model]
    L7[L7 Config and home]
    L8[L8 Registry DB and store]
    L9[L9 Secrets in the app]
    L10[L10 HTTP listeners]
    L11[L11 Logging and audit]
  end
  L1[L1 Workspace and boundary]
  L12[L12 Tooling]
  L13[L13 CI and guards]
  L14[L14 Docs and hygiene]
  L2 --> L3
  L3 --> L2
  L4 --> L5
  L4 --> L6
  L4 --> L2
  L5 --> L2
  L5 --> L6
  L6 --> L2
  L6 --> L8
  L8 --> L7
  L9 --> L2
  L9 --> L7
  L10 --> L2
  L10 --> L3
  L10 --> L8
  L10 --> L9
  L11 --> L3
  L8 --> L11
  app --> engine
  L1 --> L12
  L13 --> L12
  L14 --> L12
```

```
HORIZONTAL LAYER MAP
────────────────────────────────────────────────────────────────────────────────────────────────
Layer             │ Package   │ Items
──────────────────┼───────────┼──────────────────────────────────────────────────────────────────
L1  Boundary      │ root      │ workspaces │ project references │ import-boundary tests │ reuse proof
L2  Adapter mech. │ engine    │ ids │ descriptor │ scope │ registry │ resolver │ key format │ harness
L3  Memory        │ engine    │ contract │ PublicEntry │ guarded reader │ memory.builtin │ Secret │ no-tools marker
L4  CLI           │ app       │ init  doctor  start  token  receptionist  settings  adapters  version
L5  Wizard        │ app       │ plan builder │ runner │ prompt + answers file │ apply/rollback │ extension test
L6  Settings      │ app       │ document │ type presets │ settings table │ set/adapter │ revision │ audit
L7  Home/config   │ app       │ resolve │ guards │ .env.example
L8  Store         │ app       │ sqlite adapter │ registry │ slug rules │ migrations │ adapter_kv │ audit_log
L9  Secrets       │ app       │ secrets.local │ operator token │ capability id list
L10 HTTP          │ app       │ operator listener │ public listener (off) │ bearer auth │ status │ composition root
L11 Logging       │ app       │ redact │ logger │ audit_log │ system_audit
L12 Tooling       │ root      │ tsc -b │ Biome │ vitest │ verify │ smoke │ hooks
L13 CI/guards     │ root      │ ci.yml │ guard.yml │ release-dry-run.yml │ dependabot │ workflow lint │ pack check
L14 Docs/hygiene  │ root      │ reconcile │ README │ adapters.md │ scan │ scrub │ LICENSE │ handoff
────────────────────────────────────────────────────────────────────────────────────────────────
```

## 5. Scope Summary

```
HORIZONTAL SCOPE:
  Layers affected: 14 (all new except L14, which is mostly modified docs plus new scripts)
  Packages: 2 (one engine, one application)
  Total items: about 95 (commands 17, tables 8, routes 2, descriptor and contract types 10,
               adapters 2 real plus 3 test-only, workflows 3, scripts 7, docs 9, test suites 20+)
  New vs modified: all new except 9 modified docs and configs
  Estimated total effort: large for one epic (first code in the repository), down from xlarge
                          in the previous revision (about 150 items, 16 layers)

  LARGEST LAYER: L14 docs and hygiene by file count; L2 mechanism and L8 store by code
  RISKIEST LAYER: L2 adapter mechanism (epic 2's adapters build on its shape; it also holds the
                  secret-scoping rules the security review escalated);
                  L13 (Actions availability on this account is unverified);
                  L8 (node:sqlite stability; the adapter and CI assert version and FTS5)
```

Weight: the code is concentrated in L2, L8, L6, L5 and L4. L3, L9 and L10 are small but carry the security rules and so get the most tests per line. Layers that are small but easy to forget: L1 (the boundary test is what makes the engine extractable), L12 (the smoke that executes the README), L14 (the scrub).
