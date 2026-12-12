# Horizontal Plan: cardea-s0-foundation

Input: `design-discussion.md` (revision 4, including section 9), `research-brief.md`, PRD S0 (R0.1 to R0.16), decisions D8 to D19, `.pHive/CONTEXT.md` and `.pHive/cross-cutting-concerns.yaml`. This is the breadth map: what each layer needs overall. It does not say in what order. The repository has docs only, so every layer below is new; "modified" means an existing doc or config file.

Paths are the proposed source layout. They are proposals until the first slice creates them.

```
src/cli/            commands and the terminal prompt
src/wizard/         plan builder, runner, core steps, answers file
src/settings/       schema, presets, service, migrations
src/capabilities/   ids, contracts, descriptor, registry, resolver, conformance suites
src/adapters/       secrets/local, memory/builtin, memory/file, index (the static list)
src/home/           instance home resolution and guards, config loading
src/store/          sqlite adapter, system store, receptionist store, slug rules, migrations
src/secrets/        Secret wrapper
src/trust/          TemplateReply, LLM type
src/log/            redact, logger, audit writer
src/http/           operator listener, public listener, auth, routes
src/public/         the visitor-facing module (empty of routes in this epic)
src/core/           composition root: wires registry, store, resolver and listeners
test/               mirrors src/, plus test/fixtures and test/smoke
scripts/            verify, scan, scan-history, release-gate, smoke, hooks
```

## 1. Layer Inventory

| # | Layer | Today | What this epic does to it |
|---|---|---|---|
| L1 | CLI | none | new: `cardea` command with `init`, `doctor`, `start`, `receptionist`, `token`, `settings`, `adapters`, `version` |
| L2 | Wizard framework | none | new: plan builder, runner, prompt and answers-file front ends, core steps |
| L3 | Settings model | none | new: per-receptionist type, level, response rules, adapter per capability; change commands |
| L4 | Adapter registry | none | new: capability list, descriptor, static registry, resolver, conformance harness, first adapters |
| L5 | Config and instance home | none | new: home resolution and guards, receptionist YAML seed, environment, `.env.example` |
| L6 | Registry database | none | new: `instance.db` with receptionist rows, install settings, system audit, heartbeat |
| L7 | Receptionist store and migrations | none | new: one SQLite file per receptionist, slug rules, forward-only migrations, audit, backup and removal |
| L8 | Secrets | none | new: `Secret` wrapper, `secrets` capability with `secrets.local`, operator token file |
| L9 | HTTP listeners and auth | none | new: Fastify 5 operator listener, optional empty public listener, bearer token, status and read-only API |
| L10 | Memory / knowledge seam | none | new: `memory` contract, `KnowledgeStore`, `PublicKnowledgeReader`, `memory.builtin`, `memory.file` |
| L11 | Trust-boundary types | none | new: `TemplateReply`, `renderTemplate`, zero-tool LLM type, import-boundary tests |
| L12 | Logging, audit and redaction | none | new: one `redact()`, Pino logger, `audit_log` writer, `system_audit` |
| L13 | Tooling | none | new: `package.json`, TypeScript, Biome, vitest, `scripts/verify`, hooks, smoke |
| L14 | CI, guard and release gate | none | new: `ci.yml`, `guard.yml`, Dependabot for actions, `scripts/release-gate`, pack check; `release.yml` is NOT here (D12) |
| L15 | Container | none | new: Dockerfile, compose, `.dockerignore`, CI Docker build |
| L16 | Docs and repository hygiene | README, KICKOFF, CLAUDE.md, deep-dive, `.pHive/` | modified: reconcile stale text; new: LICENSE, SECURITY.md, `docs/adapters.md`, personal-data scan, history scan, host-path scrub, handoff doc |

Untouched on purpose: Pantheon registration and every sibling-god client; accounts, billing, metering; the public routes (S1, S2); any telephony, voice, calendar or email adapter; the real knowledge graph; the `jobs` table; the wrapper product.

## 2. Per-Layer Requirements

### Layer L1: CLI

RESPONSIBILITY: the only entry point a person uses. Parses commands, calls services, prints results and the next step. Holds no business logic.

FILES: `src/cli/main.ts` (the `bin` entry; checks `process.versions.node` before importing `node:sqlite`), `src/cli/commands/*.ts`, `src/cli/prompt.ts`, `src/cli/output.ts`.

COMMANDS NEEDED:
- `cardea version`
- `cardea init [--yes] [--answers <file>] [--example] [--receptionist <slug>] [--brand <name>] [--blurb <text>] [--type <type>]`
- `cardea doctor [--online] [--json]` (exit non-zero on a blocking failure)
- `cardea start`
- `cardea token show | rotate` (`show` asks for confirmation)
- `cardea receptionist add | list | remove | backup`
- `cardea settings show | set | adapter | wizard`
- `cardea adapters list | show | check`
- Global: `--home <dir>` and `CARDEA_HOME`; `--json` where output is data.

BEHAVIOUR: secrets are never flags (stdin, `--*-file`, `*_FILE`, environment); `umask 077` at start; after each command the one next command is printed; every error names the missing setting or the fix; run in the repo as `npm run cardea -- <command>` and from the tarball as `node dist/cli.js`; in Docker as `docker compose run --rm cardea <command>`.

DEPENDS ON: L2 to L8 (services), L13 (build).

### Layer L2: Wizard framework

RESPONSIBILITY: assemble one setup flow from core steps and adapter-contributed steps; run it with an interactive or scripted front end; apply the result atomically.

FILES: `src/wizard/plan.ts` (`buildWizardPlan(registry, answers)`, pure), `src/wizard/runner.ts`, `src/wizard/steps/core.ts` (identity, type, adapter choice, review, apply, verify), `src/wizard/answers.ts` (answers file schema), `src/wizard/types.ts` (`WizardStep`, `Field`).

NEEDS:
- Step and field types as plain data, serializable to JSON so a later UI can render them.
- Field kinds: text, choice, boolean, number, secret; every field has a Zod schema and optional default; `when(answers)` filters steps.
- Plan order: identity, type, adapter choice per capability the type asks about, the chosen adapters' steps, review, apply, verify.
- Capabilities with no adapter are listed as unavailable and skipped.
- Interactive front end on `node:readline/promises` (no dependency), no-echo for secret fields; answers-file front end; `--yes` takes all defaults.
- Apply is one transaction for profile, settings and audit rows, then secrets through the `secrets` adapter; on failure the run removes what it created.
- `settings wizard <slug> [capability]` runs the adapter-choice, adapter-step, review, apply and verify parts for one capability.
- The simplest path (name, brand, blurb, defaults) must finish with the built-in memory and nothing else.

DEPENDS ON: L3 (what it writes), L4 (steps come from descriptors), L7 (apply), L8 (secrets), L1.

### Layer L3: Settings model

RESPONSIBILITY: the receptionist's recorded choices and the rules for changing them.

FILES: `src/settings/schema.ts` (Zod document), `src/settings/presets.ts` (types: default level, which capabilities the wizard asks about, required set), `src/settings/service.ts` (`get`, `set`, `setAdapter`, validation, audit, revision bump), `src/settings/migrate.ts`.

NEEDS:
- Document: `settings_version`, `type` (`incoming-calls | full | internal-call-centre`), `level` (`basic | responding`), `response_rules.may_respond` (default false), `adapters.<capability>` as `{ id, settings }` or `null` for every capability except `secrets`.
- Storage: a `settings` table (one row per top-level key) and a `settings_revision` counter in `meta`; written in the receptionist's own file.
- Validation on every write: adapter belongs to the capability; adapter schema accepts the settings; rules parse. Unknown stored adapter makes that receptionist `blocked`.
- Audit row per change (`settings_changed`, key, adapter id or level, no values).
- Type presets as data: `internal-call-centre` has no default memory adapter in the wizard.
- `requires(type)` reports unmet capabilities to `doctor` as notes; never blocks `start` for a capability with no adapters.
- Forward-only settings migrations, and per-adapter `settingsVersion` with optional `migrateSettings`.
- Install-level setting (secrets adapter id) held in the registry database (L6).

DEPENDS ON: L4 (adapter ids and schemas), L7 (storage, audit), L6 (install setting).

### Layer L4: Adapter registry

RESPONSIBILITY: the capability list, the adapter descriptor, the list of adapters, the per-receptionist resolver, the conformance harness. Contains no adapter-specific logic.

FILES: `src/capabilities/ids.ts`, `src/capabilities/contracts.ts` (`CapabilityContracts` map), `src/capabilities/descriptor.ts`, `src/capabilities/registry.ts`, `src/capabilities/resolver.ts`, `src/capabilities/ref.ts` (`ReceptionistRef`, `ReceptionistStorage`), `src/capabilities/conformance/memory.ts`, `src/capabilities/conformance/secrets.ts`, `src/adapters/index.ts` (the static array), `src/adapters/secrets/local.ts`, `src/adapters/memory/builtin.ts`, `src/adapters/memory/file.ts`.

NEEDS:
- Closed capability list: `secrets, memory, llm, stt, tts, telephony, calendar, email`. Contracts fixed now: `secrets`, `memory`, `llm` (type). Placeholders (`unknown`): `stt, tts, telephony, calendar, email`.
- Descriptor: id, capability, title, summary, `firstParty`, `needsStorage`, `settingsVersion`, `settingsSchema`, `migrateSettings`, `secrets: SecretSpec[]`, `features`, `wizardSteps`, `doctor`, `create(ref, settings)`.
- Registry build-time checks (R0.14): id prefix, uniqueness, steps present when settings or secrets exist, `doctor` present, `needsStorage` only for first-party.
- `ReceptionistRef`: id, slug, display name, brand, scoped secret resolver, adapter directory; never the store.
- Resolver `getCapability(receptionistId, capability)`: validates settings, creates once, caches against the settings revision, returns `unavailable` on failure, optional `dispose()`.
- `doctor` aggregation: five-second limit per check, thrown error becomes a warning, network only with `--online`.
- Conformance suites exported per capability and run in each adapter's test.
- Adapters shipped: `secrets.local`, `memory.builtin`, `memory.file`. Test-only adapters (a secret-bearing one, a failing one) live in `test/fixtures/adapters/` and are injected through a test registry.
- Read-only operator API for adapters (`GET /api/v1/adapters`).

DEPENDS ON: L8 (secrets resolver), L10 (memory contract), L11 (llm type), L12 (logging).

### Layer L5: Configuration and instance home

RESPONSIBILITY: find the home, refuse unsafe ones, load seed config, list settings.

FILES: `src/home/resolve.ts`, `src/home/guards.ts`, `src/home/config.ts`, `.env.example`.

NEEDS:
- Resolution: `--home`, then `CARDEA_HOME`, then an XDG data directory (`/data` in the container); tests use a temp directory.
- Guards: realpath not inside this checkout or any git work tree; directories 0700; secret and database files (`.db`, `-wal`, `-shm`, `secrets.env`) 0600; refuse otherwise.
- Environment: `CARDEA_PORT` (8752), `CARDEA_HOST` (127.0.0.1), `CARDEA_PUBLIC_PORT` (unset), `CARDEA_HOME`, `*_FILE` variants. All listed in `.env.example` without values.
- Receptionist YAML: Zod `strict()`; missing required field fails naming it; secret names only, a token-shaped value is rejected; policy omitted means `HOLD_FOR_REVIEW`; seeds once, the database is authoritative afterwards.
- Layout under the home: `instance.db`, `secrets.env`, `receptionists/<slug>/{cardea.db, receptionist.yaml, secrets.env, adapters/}`.

DEPENDS ON: L8, L12.

### Layer L6: Registry database

RESPONSIBILITY: what the install knows about its receptionists, nothing about their content.

FILES: `src/store/system-store.ts`, `src/store/migrations/registry/*.sql`.

NEEDS:
- `instance.db` tables: `receptionists` (slug, status `ready | blocked | removing`, relative path, cached schema level), `install_settings` (secrets adapter id), `system_audit` (kind, opaque id, ts), `service_heartbeat`, `schema_migrations`.
- A slug becomes a path only through a registry row; the path is stored relative to the home.
- `SystemStore` serves only the registry and the migration runner and cannot be imported from `http/`, `public/`, `adapters/` or `capabilities/` (test).
- One service per home, enforced by the heartbeat row; a second `start` refuses.
- Records `receptionist created` and `receptionist removed` so they outlive the file.
- Pragmas: WAL, `busy_timeout`, `foreign_keys=ON`.

DEPENDS ON: L7 (sqlite adapter), L12.

### Layer L7: Per-receptionist store and migrations

RESPONSIBILITY: one SQLite file per receptionist, structurally unable to read another.

FILES: `src/store/sqlite.ts` (the one file that imports `node:sqlite`; reports `sqlite_version()` and FTS5), `src/store/receptionist-store.ts` (Promise-returning handle), `src/store/slug.ts`, `src/store/migrate.ts`, `src/store/migrations/receptionist/*.sql`, `src/store/backup.ts`.

NEEDS:
- Slug rule `[a-z0-9-]{1,32}`, no leading hyphen, reserved names rejected, validated at CLI, YAML, registry read and route; realpath containment under `receptionists/`; symlinks refused; tests for `../x`, `a/b`, `..`, uppercase, unicode, NUL.
- Wrong-file guard: fixed `application_id` plus receptionist id in `meta`, checked on open.
- Tables: `profile`, `audit_log` (actor, kind, from_state, to_state, rule_id, ref_id, ts; kind is text checked by a TypeScript enum), `schema_migrations`, `meta`, `settings` (added by a second migration, which also proves migrations run on an existing file).
- Migration runner: forward-only, per receptionist, idempotent; one failure marks that receptionist `blocked` and the others start.
- Handle cache opened lazily; closing on removal; `receptionist-store` never exposes another receptionist's handle.
- `backup`: `VACUUM INTO`, mode 0600, outside the repo, excludes `secrets.env`, safe while running.
- `remove`: typed slug, service stopped, mark `removing`, close, delete directory, delete row, system audit; documented as not secure erase.
- Default policy row: rollout `shadow`, unknown-sender automation off, fallback `HOLD_FOR_REVIEW`.

DEPENDS ON: L6, L12.

### Layer L8: Secrets

RESPONSIBILITY: no secret value in a log, a setting, an answers file or an LLM context; one place that resolves them.

FILES: `src/secrets/secret.ts` (`Secret`: redacts in `toString`, `toJSON`, `inspect`), `src/adapters/secrets/local.ts`, `src/capabilities/conformance/secrets.ts`.

NEEDS:
- `secrets` contract: `resolve(name)`, `set(name, Secret)`, `delete(name)`, `names()`; scoped per receptionist with install-wide entries separate.
- `secrets.local`: environment variables and 0600 files (`secrets.env` per receptionist and per install), `*_FILE` variables; mapping from logical name to key documented.
- Fallback to the install-wide file allowed only for specs on the `llm` capability; `doctor` lists each receptionist that uses it.
- Operator token: 256-bit CSPRNG, written to the install `secrets.env` at 0600, never printed by `init`, shown by `token show`, replaced by `token rotate`.
- Documented honestly: 0600 protects against other local users only; nothing is encrypted at rest.
- Secrets never reach a flag, an `ps` listing, a log line, an `audit_log` row or settings.

DEPENDS ON: L5 (home, guards), L12.

### Layer L9: HTTP listeners and auth

RESPONSIBILITY: the operator listener and the empty public listener, with the boundary between them.

FILES: `src/http/operator.ts`, `src/http/public.ts`, `src/http/auth.ts`, `src/http/routes/{health,status,adapters,settings}.ts`, `src/core/main.ts`.

NEEDS:
- Operator listener on `CARDEA_HOST:CARDEA_PORT`, default `127.0.0.1:8752`; the Dockerfile sets `0.0.0.0` and compose publishes `127.0.0.1` only.
- `GET /health` returns `{"status":"ok","service":"cardea","version":"<package.json version>"}`, no token. Version is `0.1.0-dev.0` in this epic.
- Bearer token on everything else; constant-time compare; failed auth logged without the token; not accepted on any visitor-facing route.
- `GET /api/v1/status` lists every receptionist with state; `GET /api/v1/adapters`; `GET /api/v1/receptionists/:slug/settings` (read-only, no secret values).
- Public listener off unless `CARDEA_PUBLIC_PORT` is set; separate Fastify instance with no shared decorators, connectors or store; serves nothing; startup refuses one port for both.
- `/public/*` and `/webhooks/*` return 404 on the operator listener; operator routes return 404 on the public listener.
- Binding rule as a tested helper: a receptionist is derived server-side from the route and a credential resolved through the registry, never from a body; a signature made for A fails against B (tested with a test credential, no real webhook).
- The service reads the registry per request so `receptionist add` is live; the resolver sees settings changes by revision.
- Raw-body path for S1 is not added here.

DEPENDS ON: L4 (resolver), L6, L7, L8, L11, L12.

### Layer L10: Memory / knowledge seam

RESPONSIBILITY: the `memory` capability, the knowledge visibility rule and the two adapters.

FILES: `src/capabilities/contracts.ts` (`MemoryCapability`, `PublicKnowledgeReader`, `PublicEntry`), `src/adapters/memory/builtin.ts`, `src/adapters/memory/file.ts`, `src/capabilities/conformance/memory.ts`, `docs/adapters.md`.

NEEDS:
- Contract: `put(key, value, visibility?)`, `get(key)`, `public(): PublicKnowledgeReader`, `features`; marked unstable until the graph epic.
- Visibility `public | private`, default `private`.
- `PublicEntry` is an allowlisted shape that cannot carry private data; the public projection has no edges from public to private and no neighbour properties.
- `memory.builtin`: in-memory implementation per receptionist; the graph epic replaces the body and keeps the id.
- `memory.file`: JSON file in the adapter's own directory under the receptionist; settings `directory` (default the adapter directory) and `fsync`; `doctor` checks path, mode and parse.
- One conformance suite both pass: default private, no cross-receptionist read, projection only, data of the previous adapter untouched after a swap.
- The visitor-facing path receives only the reader, handed over by the composition root.
- Not here: graph schema, FTS5 index, ingest, deletion by person, a separate public index (graph epic). FTS5 is a `doctor` warning.

DEPENDS ON: L4, L7 (builtin may later need storage), L3.

### Layer L11: Trust-boundary types

RESPONSIBILITY: make the two trust rules hold by type and by test.

FILES: `src/trust/template-reply.ts`, `src/trust/llm.ts`, `test/boundaries/*.test.ts`.

NEEDS:
- `TemplateReply` produced only by `renderTemplate(id, vars)` over a closed set of ids (`approved_with_link`, `clarify_questions`, `received_pending_review`, `async_redirect`) with an explicit field allowlist each; no template is rendered in this epic by any route.
- `LlmCapability.completeStructured(schema, prompt)` accepts no tool definitions and no secrets; type only, no adapter.
- Import-boundary tests: `public/` and the visitor-facing module cannot reach `capabilities/`, `adapters/`, `store/`, `SystemStore` or another receptionist's handle; `adapters/` cannot reach `store/`, `settings/`, `http/` or each other; `http/` cannot reach `SystemStore` directly.
- A prompt-injection fixture string used in the template and public-reader tests to show a hostile value changes no output field and leaks nothing.

DEPENDS ON: L4, L10, L9.

### Layer L12: Logging, audit and redaction

FILES: `src/log/redact.ts`, `src/log/logger.ts`, `src/log/audit.ts`.

NEEDS:
- One `redact()` used by the logger, `last_error` and audit writes; Pino redacts `authorization`, `x-*-signature` and cookie; bodies are never logged.
- `audit_log` columns fixed, opaque ids only, no `lane` column; kinds include `receptionist_created`, `settings_changed`, `adapter_changed`, `state_changed`, `receptionist_removed`.
- `system_audit` for creation and removal.
- Tests: a fake secret and body never appear in output; an audit row never holds a setting value.

DEPENDS ON: L8 (`Secret`), L7.

### Layer L13: Tooling

FILES: `package.json`, `package-lock.json`, `.npmrc` (`engine-strict`), `tsconfig.json`, `biome.json`, `vitest.config.ts`, `scripts/verify`, `scripts/smoke`, `scripts/hooks/pre-push`, `.gitignore`.

NEEDS:
- `package.json`: name `cardea`, `private: true`, version `0.1.0-dev.0`, `type: module`, `engines.node >=24.15`, `bin` for `cardea`, scripts `build`, `lint`, `typecheck`, `test`, `scan`, `verify`, `cardea`, `hooks:install`.
- Strict ESM TypeScript (`NodeNext`), `tsc` to `dist/`; Biome; vitest with temp-directory SQLite and no network; npm; pinned versions checked against `npm view` at install time.
- `scripts/verify`: `npm ci`, lint, typecheck, build, tests, scan, `npm audit --omit=dev`, Docker build when the Docker CLI exists (required for slices that touch the container), the smoke, then one summary line; CI runs this same script.
- `scripts/smoke`: fresh clone of `HEAD` into a temp directory, `npm ci`, build, `init --yes`, `doctor`, `start`, `receptionist add`, assert isolation and a swap, tear down; the exact README commands.
- Pre-push hook refuses `dev` and `main`; installed on request; `doctor` notes when it is missing.
- Tests honour `TMPDIR` and clean up.

DEPENDS ON: nothing; everything depends on it.

### Layer L14: CI, guard workflows and release gate

FILES: `.github/workflows/ci.yml`, `.github/workflows/guard.yml`, `.github/dependabot.yml`, `.github/pull_request_template.md`, `scripts/release-gate`, `test/release-gate/*.test.ts`.

NEEDS:
- `ci.yml`: one job named `ci`; on `pull_request` to `dev` and `main` and `workflow_dispatch`; `permissions: contents: read`; `persist-credentials: false`; every action pinned by full SHA; Node 24; runs `scripts/verify`; never `pull_request_target`; no secrets.
- `guard.yml`: on push to `dev` and `main`, fail and open an issue when a commit has no merged PR (detection only).
- Dependabot for actions.
- PR template that requires the `scripts/verify` output and the slice's demo command output.
- `scripts/release-gate`: checks annotated tag, commit on `main`, merge commit of a merged PR, green `ci`, tag equals `v` plus the `package.json` version, `-dev` versions refused; tested against temp git repositories; creates nothing.
- Tarball allowlist test for `npm pack`.
- NOT here: `release.yml` (graph epic, D12).
- Actions availability on this account is unverified; the first code PR proves it.

DEPENDS ON: L13.

### Layer L15: Container

FILES: `Dockerfile`, `compose.yaml`, `.dockerignore`.

NEEDS:
- Multi-stage, base image pinned by digest, `npm ci --omit=dev --ignore-scripts`, numeric non-root user, `/data` owned by it, `HEALTHCHECK` on `/health`, no secrets in build args.
- Compose: port published as `127.0.0.1:8752:8752`, one `/data` volume, read-only root with tmpfs `/tmp`, `cap_drop: [ALL]`, no second container on the same volume.
- `.dockerignore` excludes `.env*`, `.git`, `.pHive`, `node_modules`.
- First-run in Docker: `docker compose run --rm cardea init --yes ...`, then `up`; `docker compose exec cardea cardea token show`.
- CI builds the image; a test asserts the compose constraints and the digest pin.

DEPENDS ON: L13, L1, L5.

### Layer L16: Docs and repository hygiene

FILES: `README.md`, `KICKOFF.md`, `CLAUDE.md`, `docs/deep-dive/01-architecture-and-contracts.md`, `docs/deep-dive/03-oss-voice-telephony-and-cost-model.md`, `.pHive/CONTEXT.md`, `.pHive/project-profile.yaml`, `.pHive/teams/cardea-team.yaml`, `hive.config.yaml` (all modified); new: `LICENSE` (MIT), `SECURITY.md`, `docs/adapters.md`, `docs/first-run.md`, `docs/handoff-graph-epic.md`, `scripts/scan`, `scripts/scan-allow.txt`, `scripts/scan-history`, `scripts/scrub-host-paths`.

NEEDS:
- Reconcile stale text: README and KICKOFF Pantheon-first wording and the tack-on checklist, CLAUDE.md Pantheon notes, deep-dive 01 (`brand_id`, "Postgres-ready", shared domain reputation, the adapter section aligned with the descriptor), deep-dive 03 (hosted multi-tenant as the wrapper product), CONTEXT.md (rollout per receptionist, source paths once code lands), project profile and team config (build, lint and test commands; no "Postgres-ready").
- README first-run section that matches the wizard exactly, tested by the smoke.
- `docs/adapters.md`: what a capability and an adapter are, the descriptor, how to write one with `memory.file` as the worked example, the conformance suite, what is deliberately not supported (dynamic loading).
- Honest statements: not secure erase, backups unencrypted, 0600 limits, hook bypassable, D14 interim.
- Whole-tree personal-data scan over `git ls-files`: emails outside `example.com`, `example.org`, `.test`; hosts outside an allowlist; `/home/`, `/Users/`, `/pantheon/`; calendar URLs; token prefixes; runs in `scripts/verify`, CI and pre-commit. Allowlist for host paths while the scrub is pending, empty after.
- `scripts/scan-history` over every branch and tag; author emails noreply or rewritten; a gate before the repository goes public, not run as a release.
- Scrub (D15): `scripts/scrub-host-paths` rewrites known host prefixes to placeholders deterministically, with a `--check` mode; applied to `.pHive/`, `CLAUDE.md` and docs; scan then strict.
- `docs/handoff-graph-epic.md`: what the next epic can rely on (see the vertical plan).

DEPENDS ON: everything it documents; L13 for scripts.

## 3. Cross-Layer Dependencies

```
DEPENDENCIES (A needs B):

L1 CLI            -> L2 wizard, L3 settings, L4 registry (adapters commands), L5 home, L6/L7 stores, L8 token, L9 (start)
L2 Wizard         -> L4 descriptors (steps), L3 (writes settings), L7 (apply transaction), L8 (secret fields)
L3 Settings       -> L4 (validate adapter id and schema), L7 (settings table, audit), L6 (install secrets adapter)
L4 Registry       -> L8 (scoped resolver in ReceptionistRef), L10/L11 (contracts), L12 (warnings)
L4 Resolver       -> L3 (reads the adapter choice and revision), L7 (revision read)
L5 Home           -> L8 (file modes), L12
L6 Registry DB    -> L7 (sqlite adapter), L5 (home path)
L7 Store          -> L6 (slug -> path), L5 (home), L12 (audit)
L8 Secrets        -> L5 (files, guards)
L9 Listeners      -> L6 (receptionist lookup), L4 (resolver), L8 (token), L11 (boundary), L12
L10 Memory        -> L4 (descriptor, ref), L3 (adapter choice)
L11 Trust types   -> L4, L9, L10 (import-boundary tests span all)
L12 Logging       -> L8 (Secret redaction)
L14 CI            -> L13 (scripts/verify), L15 (Docker build)
L15 Container     -> L1, L5, L9 (health check and data volume)
L16 Docs/scan     -> every layer's final commands, names and file lists
```

Integration seams, where slices can cut:
1. **Store and registry seam (L6, L7).** Everything above needs `slug -> handle`. Cut: registry plus one receptionist file first.
2. **Descriptor seam (L4).** The registry, the settings model and the wizard all depend on the descriptor shape. Cut: descriptor and registry with one adapter first; the settings model and wizard consume it afterwards.
3. **Resolver and settings revision (L3, L4, L9).** A running service sees a CLI change only through the revision counter. Cut: settings storage before the resolver is called by a route.
4. **Secrets seam (L8, L4, L2).** Adapters declare secrets; the wizard collects them; `secrets.local` stores them. The secrets adapter must exist before the first wizard secret field.
5. **Memory contract (L10) and the visitor-facing boundary (L11).** The public reader is produced by an adapter and consumed by a module that cannot import adapters; the composition root is the only join.
6. **Version and gate seam (L13, L14).** The `-dev` version in `package.json` is read by `/health` (L9), by the release gate (L14) and by the pack check; one source of truth.
7. **Docs seam (L16).** README commands are executed by the smoke (L13), so a doc change and a command change must land together.
8. **Scan seam (L16, L14).** The scan is in `scripts/verify` from the start, with an allowlist for host paths; the scrub removes the allowlist last because `.pHive/` keeps changing while the epic runs.

## 4. Layer Map Diagram

```mermaid
graph TD
accTitle: Layer Map Diagram
accDescr: Relationships between the architectural layers of the Cardea foundation; arrows point from a layer to the layer it depends on
  L1[L1 CLI] --> L2[L2 Wizard framework]
  L1 --> L3[L3 Settings model]
  L1 --> L4[L4 Adapter registry]
  L2 --> L4
  L2 --> L3
  L3 --> L4
  L3 --> L7[L7 Receptionist store]
  L4 --> L8[L8 Secrets]
  L4 --> L10[L10 Memory seam]
  L4 --> L11[L11 Trust types]
  L7 --> L6[L6 Registry database]
  L6 --> L5[L5 Config and home]
  L8 --> L5
  L9[L9 HTTP listeners] --> L4
  L9 --> L6
  L9 --> L8
  L10 --> L11
  L12[L12 Logging and audit] --> L8
  L7 --> L12
  L15[L15 Container] --> L9
  L14[L14 CI and guards] --> L13[L13 Tooling]
  L14 --> L15
  L16[L16 Docs and hygiene] --> L13
```

```
HORIZONTAL LAYER MAP
────────────────────────────────────────────────────────────────────────────────────────────────
Layer            │ Items
─────────────────┼──────────────────────────────────────────────────────────────────────────────
L1  CLI          │ init  doctor  start  token  receptionist  settings  adapters  version
L2  Wizard       │ plan builder │ runner │ prompt + answers file │ core steps │ apply/rollback
L3  Settings     │ document │ presets │ settings table │ set/adapter │ revision │ audit
L4  Registry     │ capability ids │ descriptor │ registry │ resolver │ conformance │ adapters list
L5  Home/config  │ resolve │ guards │ YAML seed │ .env.example
L6  Registry DB  │ receptionists │ install_settings │ system_audit │ heartbeat
L7  Store        │ sqlite adapter │ slug rules │ migrations │ profile audit_log meta settings │ backup/remove
L8  Secrets      │ Secret │ secrets.local │ token │ fallback rule
L9  HTTP         │ operator listener │ public listener (off) │ bearer auth │ status/adapters/settings (read)
L10 Memory       │ contract │ PublicKnowledgeReader │ memory.builtin │ memory.file │ conformance
L11 Trust        │ TemplateReply │ zero-tool LLM type │ boundary tests │ injection fixture
L12 Logging      │ redact │ logger │ audit_log │ system_audit
L13 Tooling      │ package.json │ tsc │ Biome │ vitest │ verify │ smoke │ hooks
L14 CI/guards    │ ci.yml │ guard.yml │ dependabot │ PR template │ release-gate │ pack check
L15 Container    │ Dockerfile │ compose │ .dockerignore │ CI image build
L16 Docs/hygiene │ reconcile │ README/first-run │ adapters.md │ scan │ scan-history │ scrub │ LICENSE │ handoff
────────────────────────────────────────────────────────────────────────────────────────────────
```

## 5. Scope Summary

```
HORIZONTAL SCOPE:
  Layers affected: 16 (all new except L16, which is mostly modified docs plus new scripts)
  Total items: about 150 (commands 20, tables 9, routes 4, descriptor and contract types 12,
               adapters 3 real plus 2 test-only, workflows 3, scripts 8, docs 12, test suites 25+)
  New vs modified: all new except 9 modified docs and configs
  Estimated total effort: xlarge for one epic (first code in the repository)

  LARGEST LAYER: L16 docs and hygiene by file count; L7 store and L4 registry by code
  RISKIEST LAYER: L4 adapter registry (the design is new and later epics depend on its shape);
                  L14 (Actions availability on this account is unverified);
                  L7 (node:sqlite stability; the adapter and CI assert version and FTS5)
```

Weight: the code is concentrated in L4, L7, L3, L2 and L1. L8, L9, L10 and L11 are small but carry the security rules and so get the most tests per line. Layers that are small but easy to forget: L13 (the smoke that executes the README), L14 (the gate script), L16 (the scrub).
