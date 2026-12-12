# PRD: Cardea v1 (slices S0–S2)

Requirements for the first three slices. Details and rationale are in `docs/deep-dive/`. Every requirement is also subject to `.pHive/cross-cutting-concerns.yaml`.

## S0: Standalone foundation and first-run path

S0 is the base epic (D8 to D42). Someone pulls the repository down, stands up a first receptionist with a simple wizard, changes its settings later and adds more receptionists. It has no Pantheon, account, billing or metering concerns. Under D20 to D23 the core of Cardea is a conversational screener on calls and in meetings, and the conversation engine must be extractable; S0 therefore delivers only what the next epic ("conversation engine and phone calls", E2) needs underneath it and what keeps an install safe: two packages with an enforced boundary, the adapter mechanism, the settings model, the wizard framework, a memory interface with a built-in adapter, the receptionist store, a hardened container image (D24) and the safety rails. It merges to `dev` with no release; `package.json` files carry `0.1.0-dev.0`, and the first release (0.1.0) is cut at the end of E2, when a wizard-set-up receptionist can take and screen a real call (D23). S0 contains no telephony, voice, voice runtime, channel, calendar or email adapter. It does contain one operations layer behind the CLI, the operator API and an MCP server (D27, R0.18). Words: **capability** (a kind of external service or store), **adapter** (one interchangeable implementation of a capability), **scope** (what an adapter is created for; a receptionist in the application), **engine package** (`@cardea/conversation`), **operator listener** (port 8752), **public listener**, knowledge visibility **public** or **private**.

Epics named below: **E2** conversation engine and phone calls (ends in the first release); **E3** joining meetings as a screener (dial-in first, then browser-join and hosted-bot adapters); **E4** text channels, Slack first, with A2A exposure and contact identity linking (D30, D32); **E5** memory and knowledge graph, response rules, receptionist types and lifecycle; epics 3 and 4 may swap; **UI** a later operator-UI epic; **Pantheon** the separate tie-in (D9). Items marked "moved to" are removed from S0; their ids stay so references do not break.

### R0.1 Running service
A TypeScript HTTP service on `CARDEA_PORT` (default 8752) with install, build, lint, typecheck and test commands and a local `scripts/verify` that the Pantheon gate also runs. **Value:** something to build on that anyone can run.
- Given the service is started, when `GET /health` is called, then it returns `{"status":"ok","service":"cardea","version":"<semver>"}`.
- Given a fresh checkout, when the documented test command runs, then it passes with no network access.
- Given no `CARDEA_HOST` setting, when the service starts, then it binds `127.0.0.1`.

### R0.2 Receptionist model and store
A receptionist is a separate unit with its own profile, settings, records and (later) knowledge. Each receptionist has its own SQLite database file under an instance home outside the repo, plus a small registry database. Per-receptionist tables in S0: `profile`, `audit_log`, `schema_migrations`, `settings` and `adapter_kv` (R0.15, R0.8) and a `meta` row; the registry holds slug, status, path, schema level and a system audit only. There is no `jobs` table (moved to E2, which defines it). Each later epic adds its own forward-only migrations. **Value:** one install can run several receptionists that cannot read each other.
- Given an empty instance home, when migrations run, then the registry and each receptionist database exist and running them again changes nothing.
- Given two receptionists, when records are read or written through the handle for A, then no record of B is returned or changed, including by id.
- Given a migration fails for one receptionist, when the service starts, then that receptionist is reported blocked and the others start.
- Given any state change, when it commits, then an `audit_log` row records it with typed columns only and no secret or message body; creation is also recorded in the registry's system audit (opaque id and timestamp).
- Given a slug that is not `[a-z0-9-]{1,32}` without a leading hyphen, is reserved, or resolves outside `receptionists/` (`../x`, `a/b`, `..`, uppercase, unicode, NUL, symlink), when it enters through the CLI, an answers file or a registry read, then it is rejected and no path is built; a slug not in the registry is never turned into a path. (The same check on a route parameter moves to E2, the first route that takes a slug.)
- Given a receptionist file whose `application_id` or `meta` receptionist id does not match, when it is opened, then the open fails.
- Moved to E5: removal of a receptionist and its system audit row (receptionist lifecycle).
- Moved to E2: the default policy (rollout mode `shadow`, unknown-sender automation off, `HOLD_FOR_REVIEW` fallback), defined with the screening rules.

### R0.3 First-run path
`cardea init` (the wizard of R0.16: interactive, `--answers` file, and flag-driven `--yes`), `cardea doctor`, `cardea start` and `cardea token`. **Value:** a new user reaches a running receptionist in a few commands and knows what to do next.
- Given a clean checkout and no instance home, when `init` runs with a receptionist name, a brand name and a one-line description, then it creates the home (mode 0700), the registry, that receptionist, a 256-bit generated operator token in a 0600 file, and prints what it created, the resolved home and the one next command, without printing the token.
- Given `token show`, when the operator confirms, then the token is printed, or with `--header-file` written to a 0600 file so it never appears in a process listing; given `token rotate`, then the old token stops working and an audit row is written.
- Given the simplest path (a name, a brand and a one-line description, every other answer accepted as its default), when `init` runs, then a working receptionist exists with the built-in memory adapter and no network, key or account is needed.
- Given a secret, when `init` needs it, then it is read from stdin, a `--*-file` option, a `*_FILE` variable or the environment, never from a flag, and is not echoed.
- Given an existing home, when `init` runs again, then nothing is overwritten and it says what already exists.
- Given a missing or unsupported requirement (Node below 24.15, home inside this checkout or any git work tree, port in use, loose mode on a secret or database file, orphan registry row or directory), when `doctor` runs, then it names the problem, prints the fix and exits non-zero; absent optional items (no LLM key, no calendar) and a missing FTS5 are notes or warnings, not failures.
- Given Node below 24.15, when `npm ci` or the `cardea` command runs, then it fails at once naming the required version.
- Given an initialized home, when `start` runs, then every healthy receptionist is loaded, `GET /api/v1/status` lists each with its state, and the console prints the URL and one line per receptionist.
- Given a service already running on the same port, when `start` runs again, then it refuses (the bind fails; there is no heartbeat row).
- Cut: `init --example` (the wizard's defaults serve the first-run path).

### R0.4 More receptionists
`cardea receptionist add` (the same wizard as `init`) and `list`. The service reads the registry per request, so `add` is live without a restart. **Value:** the operator adds a receptionist for another brand or use without touching the first.
- Given a running install, when `receptionist add personal` runs with a brand and description, then a second receptionist exists and the first is unchanged.
- Given two receptionists that share one brand name, when records are written to each, then each sees only its own.
- Given two receptionists with different memory adapters, when either's settings or adapter are changed, then the other's settings, adapter and data are unchanged.
- Moved to E5: `receptionist backup` and `remove` (receptionist lifecycle, with export and deletion by person). Until then removal is by hand and documented as not secure erase.

### R0.5 Configuration and secrets
Secrets are environment variables or 0600 files outside the repo and are never stored in the database. The wizard's answers file is the one scripted path; there is no per-receptionist YAML seed (cut). The documentation states that 0600 files protect against other local users only and that nothing is encrypted at rest. **Value:** the core stays generic and secrets stay out of settings.
- Given no receptionists, when the service starts, then it starts healthy and reports zero receptionists.
- Given an answers file with a missing required field, an inline secret value or a token-shaped value, when it loads, then it is rejected with a message naming the field; secrets are accepted only as `*_FILE` references.
- Given an instance home whose realpath is inside this checkout or any git work tree, when it loads, then it is rejected.
- Given a secret or database file readable by group or others, when `start` or `doctor` runs, then it fails (blocking).
- Moved to E2: "a config that omits policy fields loads as `HOLD_FOR_REVIEW`" (policy is defined with the screening rules).

### R0.6 Secrets and trust types
The `secrets` capability (real adapter `secrets.local`), the `Secret` wrapper and a no-tools marker type for the future `llm` contract. The adapter mechanism that carries them is R0.14. **Value:** Cardea works with nothing else installed and later adapters follow the same pattern.
- Given nothing is configured and the network is unreachable, when the service starts, then it starts healthy.
- Given an adapter, when it is created, then it takes a scope (id, display name, a secret resolver limited to its own declared names, its own directory, and for a first-party adapter that asks for it a key-value storage port) and never the store, the registry or the resolver, and a creation or call failure returns `unavailable` instead of throwing.
- Given a secret, when it is logged, serialized or inspected, then it reads `[redacted]`.
- Given the documentation, when it is read, then it states the invariant that an LLM call that reads untrusted text has no tools and no internal records, and the engine exports the marker type that the E2 `llm` contract must use.
- Moved to E2 (screening): `TemplateReply`, `renderTemplate` and the guest templates; the `llm` contract (`completeStructured` or a streaming equivalent).

### R0.7 Listeners and trust boundary
An operator listener serves `/health`, `/api/v1/status` and the operator API behind a bearer token; an optional public listener is off by default and serves no routes in S0. **Value:** the boundary exists before any public route does.
- Given a request to an operator route other than `/health` without the token, when it arrives, then it is rejected with 401.
- Given `/public/*` or `/webhooks/*`, when requested on the operator listener, then it returns 404; and operator routes return 404 on the public listener.
- Given both listeners configured to one port, when the service starts, then it refuses.
- Given the public listener, when `CARDEA_PUBLIC_PORT` is set, then a system audit row and a startup log line record it, and the public listener's source imports no store, registry or adapter module.
- Given `http/` and `adapters/`, when their imports are checked, then they cannot reach `SystemStore`.
- Given repeated failed authentication, when it is logged, then the token is not in the log; the token is compared in constant time and is not accepted on a public route. The CLI and filesystem are the only write path (no write routes).
- Moved to E2 (first public route): the visitor-facing module and its import boundary; the rule that a receptionist is derived server-side from the route and a credential looked up through the registry, with a signature made for A failing against B; the route-parameter slug test.

### R0.8 Knowledge interface (the `memory` capability)
The `memory` contract has `put`, `get` by key and `public()`, marked unstable until E2 defines the conversation engine's memory needs and E5 builds the graph. One adapter implements it in S0: `memory.builtin`, in the engine package, persisted per receptionist through the storage port (E4 replaces its body and keeps the id). Entries are `public` or `private`, default `private`. `public()` returns a `PublicKnowledgeReader` whose methods return an allowlisted `PublicEntry` shape that cannot carry private data; the visitor-facing path receives only a guarded reader. Public profile fields are display name and blurb only. **Value:** E2 and E4 build on a boundary that is already tested, and a person can already choose a different memory.
- Given two receptionists with knowledge, when the public projection is requested for A, then only A's `public` entries are returned, with no edges to private entries and no neighbour properties.
- Given an entry with no visibility, or stored with a missing or tampered visibility, when it is written or read, then it is `private`.
- Given every memory adapter (`memory.builtin` and the engine's test-only second adapter), when the conformance suite runs, then both pass the same tests (default private, no cross-receptionist read, public projection only).
- Given a public reader, when a result is returned, then it is strict-parsed against `PublicEntry` at runtime; the reader is fetched per request, never held from startup; a hostile adapter that returns an extra field is stripped or rejected; a failed, unavailable or disposed adapter yields an empty reader and never the previous adapter; an adapter without visibility support yields an empty public reader.
- The graph's schema, FTS5 (a requirement from E5; a `doctor` warning here), a separate public index or a filter before matching, ingest and deletion by person belong to E5. Syncing or adapting to other memory products is a later adapter. Moved to E5: a shipped second memory adapter (`memory.file`).

### R0.9 Logging, audit and personal-data hygiene
One redaction path for logs, errors and audit writes, and a strict scan of the whole tracked tree. **Value:** nothing personal or secret reaches the repo or the logs.
- Given a logged request with a fake secret and body, when the output is searched, then neither appears.
- Given the repository, when the scan runs over every tracked file, then it finds only placeholder values (emails on `example.com`, `example.org` or `.test`, allowlisted hosts, no host paths or other absolute machine paths, calendar URLs or token prefixes, and no entry from the operator-local denylist `CARDEA_SCAN_DENYLIST` kept outside the repo). There is no allowlist: the host-path scrub (D15) is applied to `.pHive/`, `CLAUDE.md` and the docs in the first guards slice, and a pre-commit check stops new host paths in `.pHive/`.

### R0.10 Container (D13, D24)
A Dockerfile and a local container run, in S0 phase F3b. Compose, the hosting guide and image publishing stay with E2 (hosting slice, before the first release). **Value:** the install runs as a container from the first epic, with a hardened image and no published port.
- Given the Dockerfile, when linted, then the base image carries a digest, there is more than one stage, both `npm ci` lines use `--ignore-scripts`, the runtime stage runs `npm ci --omit=dev`, `USER` is numeric and not 0, a `HEALTHCHECK` uses the container's own node, no `ARG` or `ENV` has a secret-shaped name, no `COPY` takes a secret, and `.dockerignore` lists `.env*`, `.git`, `.pHive`, `secrets.env`, `*.db*`, `.npmrc` and `*.pem`.
- Given a container engine, when `container-check` runs, then the image builds, `init` runs against a named volume, `start` runs with a read-only root, tmpfs `/tmp`, all capabilities dropped, no new privileges and no published port, the healthcheck succeeds from inside, `/api/v1/status` returns 401 without and 200 with the token from inside, the process runs as the numeric user and owns `/data`, `.env*`, `.git` and `.pHive` are absent, the operator token appears in no layer or history entry, and the container and volume are removed.
- Given a machine without a container engine, when `verify` runs from F3b on, then it prints that the container check was skipped and continues; there is no CI variable that makes it fail.
- Given the README, then it documents one container per volume (the bind guard does not span containers; accepted risk) and publishing a port only as `-p 127.0.0.1:8752:8752`.

### R0.11 Local gate, merge process and release dry run (D11, D12, D14, D23, D43, D44)
No GitHub Actions: there is no `.github/workflows` directory and nothing depends on Actions. `scripts/verify` is the one gate; a gate-summary script, a PR-body check, a pre-push hook and a local release dry-run script replace the workflows. S0 creates no tag and no GitHub release. **Value:** every change is tested before it merges, and the first real release is not the first run of its script.
- Given a branch, when `scripts/verify` runs, then it runs lint, typecheck, build, tests, the scan, the docs-check, `npm audit`, the smoke, the container check (when a container engine exists) and the release dry run, stops at the first failure and ends with `VERIFY OK <commit>`; the developer runs it before opening the PR and records the result in the PR.
- Given the repository tree, when the no-workflows test runs, then no `.github/workflows` directory or workflow file exists (B0.16).
- Given a branch and an `origin/dev` that has moved, when `scripts/gate-summary` runs, then it merges `origin/dev`, runs `scripts/verify` and prints the `pantheon-gate` block (`GATE-PASS base=<sha of origin/dev> head=<sha of HEAD>`, row `verify | pass`) with the real shas; on failure it prints no pass block (B0.17). On merge the Pantheon gate runs the registered gate step (`verify`, command `scripts/verify`) against the up-to-date `dev` and the build lane writes the same block into the PR body; the review closer merges with a merge commit only on an approved reviewer verdict and a passing, current block, and the operator never merges.
- Given a PR body, when `scripts/check-pr-body` runs, then it passes only if the body names a `PANT-<n>` ticket and carries a passing gate block whose head equals HEAD (B1.19).
- Given branch protection is unavailable, then direct pushes to `dev` and `main` are prevented by convention plus the Pantheon closer being the only merger; there is no GitHub-side enforcement; the pre-push hook refuses `dev` and `main` and runs `verify`, the documentation says it is bypassable, and the interim is an accepted risk until the repository is public (D14, D44).
- Given every PR, when it opens, then its description names its ticket and carries the local `scripts/verify` output.
- Given `scripts/release-dry-run`, when it runs, then it packs both packages, checks that each tarball holds only `dist/`, `package.json`, `LICENSE` and the README, installs both into an empty directory and runs `cardea version`; it creates no tag and no release, pushes nothing, and a test fails if the script contains a publish, push or tag command (B7.10, B7.11).
- Given the version in the package files, when S0 is complete, then it is a `-dev` pre-release and `GET /health` reports it.
- Moved to E2 (first-release slice): `scripts/release-gate` and its tests, `release.yml`, the tag and GitHub release.

### R0.12 Open-source readiness gate
The pieces that must exist before the repository's visibility changes or the first release is pulled by anyone else. **Value:** nothing personal or secret goes public.
- Given the repository, when S0 is complete, then an MIT LICENSE exists, and `.pHive/` and the Pantheon notes in `CLAUDE.md` ship with host paths and personal data scrubbed (D15).
- Moved to E2 (first-release slice): SECURITY.md; the history scan over every branch and tag; author emails noreply or rewritten; the decision to publish from a fresh squashed or filtered history, because the scrub fixes the current tree only and `dev` history keeps the old host paths. Going public is not part of S0.

### R0.13 Documentation reconciliation
Done in the guards slice, not at the end. **Value:** the first thing a newcomer reads matches the product.
- Given the guards slice, when it is complete, then README.md, KICKOFF.md (order per D20 to D23), the Pantheon wording in CLAUDE.md, `docs/deep-dive/01` (`brand_id`, "Postgres-ready", shared domain reputation, the adapter section), `docs/deep-dive/03` (hosted multi-tenant read as the wrapper product), `.pHive/CONTEXT.md` (rollout mode per receptionist, the package layout), the project profile and the team config carry no stale Pantheon-first or Postgres statement.
- Given the settings and memory slice, when it is complete, then `docs/adapters.md` explains the capabilities, the descriptor, the scope, the secret key format, the rules (adapters are trusted in-process code; import-boundary tests are lint, not a sandbox; no dynamic loading; old adapter data stays at rest unencrypted) and how to write an adapter with the engine's test adapter as the worked example, and the README's first-run section matches the wizard.

### R0.14 Adapter mechanism (D17)
A closed list of capabilities, an adapter descriptor, a registry, a resolver and a conformance harness, owned by the engine package so any product that uses it can register its own adapters. Reserved ids: `secrets`, `memory`, `llm`, `stt`, `tts` (declared by the engine) and `channel`, `numbers`, `voice_runtime`, `calendar`, `email` (reserved by the application); only `secrets` and `memory` have contracts and adapters in S0. `channel` is one capability with two kinds declared on the descriptor, `message` (threaded text) and `live` (duplex audio), and each channel adapter declares its features (`text`, `audio`, `dtmf`, `threads`, `can_join_meeting`); `numbers` (search, buy, bind per carrier) stays separate; `voice_runtime` wraps an existing voice framework and is reserved with types only (D30 to D32). The engine also declares, as types only, a normalised `Turn` (session, contact, modality, content parts) and `Reply` with interrupt and partial events for live channels. Adapters are registered in code; nothing is loaded from disk or the network. **Value:** every external service can be wrapped and swapped the same way, and later epics add adapters without changing the core.
- Given the registry, when it is built, then an adapter whose id does not start with its capability, whose id repeats, that has settings or secrets but no wizard steps, that has no `doctor` check, that sets `needsStorage` without being first-party, or whose secret spec uses the reserved operator-token name, is rejected naming the adapter.
- Given an adapter descriptor, when it is read, then it declares id, capability, settings schema and version, required secrets, wizard steps, a `doctor` check and a factory that takes a scope; it may carry static route templates (types only, rejected in S0) and a descriptor version; there is no lifecycle field, and one singleton instance per receptionist owns its sessions and drains on `dispose()`.
- Given `adapters list`, when it runs, then every reserved capability is listed with its adapters, and a capability with none says "not available in this version".
- Given two adapters of one capability registered side by side, with one active, when `adapters list` runs, then both are shown, and the reserved per-session adapter selection hook (types and a default that returns the configured adapter) exists for a later A/B comparison (D34, B4.27). TypeScript is preferred; a non-TypeScript framework appears only behind an adapter as a supervised process.
- Given the engine entry, then the reserved `ConversationLimits`, `GuardVerdict` (allow, refuse, end, handoff, with a reason code) and `ConversationMonitor` types are exported with no behaviour (D38, B4.28); the memory read path already enforces scope (R0.8), and the adversarial suite is next-epic work.
- Given the engine entry, then the safety contract is typed and tested (D38, D42, B4.29 to B4.36): content parts carry an origin (`party`, `tool`, `memory`, `system_notice`) and only a rules provider can produce trusted rules; limits are required and finite; an output guard runs before anything reaches the transport; `terminate` is a kill path on `Transport` and the reserved `voice_runtime` contract; forwarding carries an operator-configured target id; `ContactRef` carries an assurance level set only by the channel; the only conversation-side recording control is a monotonic stop. The monitor and the 37-case adversarial catalogue (`docs/research/conversation-safety-test-catalogue.md`) are next-epic work and both are required for its acceptance.
- Given a receptionist and a capability, when the resolver is asked for it, then it returns the adapter named in that receptionist's settings, created once and reused until the settings revision changes (the replaced instance is disposed); given creation fails, then it returns `unavailable` with a reason.
- Given two receptionists, when each resolves `memory`, then each gets an instance bound to its own scope and neither can reach the other's data or secrets.
- Given the memory interface, when a contact is reached in a `live` session and later in a `message` session, then a value stored for the contact in the first is read in the second, and no memory method takes a channel session id: identity and memory are keyed on contact and receptionist, never on a channel session (D32).
- Given a secret spec, when an adapter resolves a name, then the key is `<receptionist>/<adapter-id>/<NAME>`, a name the adapter did not declare is refused, two adapters cannot read each other's secrets, the install-level default is used only when the spec allows it and `doctor` lists every use, and the scope and `doctor` context expose no registry, resolver, other capability or other scope.
- Given `memory.builtin` and the engine's test-only second adapter, when a receptionist's memory adapter is swapped, then the swap takes effect on a running service without a restart and the other adapter's data is left untouched.
- Given an adapter `doctor` check that throws, when `doctor` runs, then it reports a warning for that adapter and the run completes; no adapter check uses the network. (Cut: doctor timeouts and `--online`.)

### R0.15 Settings model (D16, D18, D19)
Each receptionist's settings record its type (a string validated against a preset table in code: `incoming-calls`, `full`, `internal-call-centre`), capability level (`basic`, `responding`), response rules (own version, `may_respond` default false, unknown keys preserved), a reserved `recording` block and, for each reserved capability except `secrets`, the adapter and its settings or `null`. They live in the receptionist's own database, are validated on every write, are audited, and can be changed after setup from the CLI. **Value:** a person can choose and change what a receptionist uses, and the model already says what a basic, a full and an internal receptionist are.
- Given a new receptionist, when it is created, then its type, level and response rules are set from the chosen type, `may_respond` is false whatever the type, `memory` is `memory.builtin` and every other capability is `null`.
- Given `settings set` with an unknown key, an adapter that does not belong to the capability, or settings the adapter's schema rejects, when it runs, then it fails naming the problem and nothing changes.
- Given a change that raises `level` or sets `may_respond` to true, when it runs without an explicit confirmation, then it is refused.
- Given a settings change, when it commits, then one `audit_log` row records the key, the from and to values for level, `may_respond`, type and adapter ids, and the actor (the CLI and the OS user), and no setting value or secret.
- Given a change from the CLI, when the service is running, then the next request for that receptionist sees it.
- Given the `safety` and `recording` blocks, then both are protected and audited (the safety audit row holds old and new rules hash, never text), nothing from a call writes to settings, a new receptionist has no silent audio-recording default (the wizard asks explicitly, with "record" preselected, and announcement is always on when audio is recorded), and a memory entry stored from a transcript or summary is returned as data, never as rules; private memory for a contact needs at least carrier-attested assurance (B5.24 to B5.27).
- Given a receptionist of type `internal-call-centre`, when it is created through the wizard, then the wizard requires a memory adapter choice and its settings can name an adapter other than the built-in.
- Given stored settings that name an adapter this version does not know, when the service starts, then that receptionist is reported blocked and the others start.
- Given `settings show`, when it runs, then it prints every setting and the adapter per capability and no secret value.
- Given the `recording` block (`audio_default`, `per_call_override`, `announce`, each a boolean, defaults false, true, true), when it is set, shown or changed, then it is validated, stored, shown and audited like any setting, an unknown key or a non-boolean is rejected, and nothing in S0 reads it: recording itself, the per-call toggle and the rule that a caller can ask to stop recording but never to start it are E2 work (D26).
- Cut: the `doctor` note for a type that requires a capability with no adapter (added as each adapter arrives).

### R0.16 Wizard framework (D16)
One setup flow assembled from core steps and the steps each chosen adapter contributes, with an interactive front end and a scripted one, used by `init`, `receptionist add` and `settings wizard`. **Value:** setup stays simple as capabilities grow, and a later UI can render the same plan.
- Given the wizard, when it builds its plan, then it asks identity, type, one adapter choice for each capability the type asks about that has an adapter, each chosen adapter's own steps, a review and a verify, in that order.
- Given a capability with no adapter in this version, when the plan is built, then it is shown as unavailable and skipped, not asked.
- Given an adapter step with a `secret` field, when it is answered, then the value is read without echo, stored through the `secrets` adapter, and appears in no settings row, answers file, log or audit row; an answers file may name a secret only as a `*_FILE` reference.
- Given `--answers <file>` or `--yes`, when the wizard runs, then it asks nothing on a terminal and the same validation applies as in interactive mode; no CLI flag accepts a secret.
- Given a failure during apply, or a secret-write failure after the database commit, when the wizard stops, then nothing it created remains (no receptionist, no partial secrets) and the message names the step.
- Given `settings wizard <slug> memory`, when it runs, then only the memory steps run, the receptionist's other settings are unchanged, and the result is audited.
- Given the answers for the simplest path, when the wizard is run by a test with scripted input, then it finishes and a following `doctor` and `start` succeed.
- Given a test-only adapter of the reserved capability `numbers` (a settings schema, a secret field, a conditional step and a `doctor` check) registered in a test registry, when the wizard runs with scripted answers, then its steps appear in the plan, its settings and secret are stored, `settings show` and `doctor` report it, and no code under the wizard, settings, CLI or HTTP layers names a capability id except through the id list and the preset table. This is the test that E2's "bind a phone number" is an adapter with its steps and nothing else.

### R0.17 Package boundary (D22)
The repository is npm workspaces with two packages: `packages/conversation` (`@cardea/conversation`, the extractable engine) and `apps/receptionist` (`@cardea/receptionist`, the application). In S0 the engine holds the adapter mechanism, the memory interface with `memory.builtin`, `Secret`, the guarded public reader, the no-tools marker, the conformance harness and test adapters (export `./testing`); the turn loop, memory needs and model adapter contracts come in E2. **Value:** other products can plug the conversation engine in without the receptionist around it, and the boundary is enforced from the first slice, not promised.
- Given the repository, when the engine's import-boundary test runs, then every import in the engine package is relative, `zod` or an allowlisted Node built-in; the engine's dependency list is exactly `zod`; and nothing in it names the application, `fastify`, `pino`, `node:sqlite`, `node:http`, `node:readline` or `node:fs`.
- Given the application, when its imports are checked, then it reaches the engine only through its package entries (`@cardea/conversation` and `@cardea/conversation/testing`), never a deep path.
- Given a test inside the engine package, when it builds a registry and a resolver for a toy capability and adapter with a scope that is not a receptionist, then it works while importing nothing from `apps/`, so a product that reuses the engine can register its own adapters.
- Given the wizard extension test of R0.16, when it passes, then a new capability is added by an adapter alone.

### R0.18 Control surfaces: one operations layer behind the CLI, the operator API and MCP (D27)
Every CLI command is a thin wrapper over an operation `{name, description, input, output, scopes, confirm?, handler}` in one operations registry in the application (from the first slice that has commands); the operator HTTP API under `/api/v1/` and an MCP server are generated from the same registry, so a person can set up, configure and drive a receptionist from the CLI, from a script or from a chat. Both are on the operator listener or stdio only, never on the public listener. **Value:** one set of behaviours with one set of safety rules, reachable from wherever the operator works.
- Given any CLI command, when the commands are enumerated, then each is a thin wrapper over a registered operation or is on a short written exclusion list (`init`, `start`, `mcp`, `token show`), and a command that holds its own logic fails a test.
- Given the operations registry, when the service starts, then every operation not excluded is an authenticated API route with an OpenAPI description and an MCP tool, and a parity test fails when an operation is missing from a surface without an entry and a reason on the exclusion list.
- Given a request to the API or MCP over HTTP, when the bearer token is missing, wrong, or sent anywhere but the `Authorization` header, then it is refused with 401; given a `Host` header the listener does not accept, then it is refused before routing.
- Given the public listener, when its imports and routes are checked, then it cannot import or mount anything from the operations registry, the API or the MCP server, and the operator route inventory is an explicit list with no agent-card or A2A route.
- Given a read-only token, when it calls an operation that changes anything, then it is refused, and the MCP tool list for that scope omits the operation.
- Given an operation in the approval-required class (D41: `may_respond` true, raising the level to `responding`, changing an adapter, rotating a token, install settings, recording defaults, the fixed conversation rules, secret entry), when it is called over the API or MCP, then it only creates a pending approval with an id and takes effect when a human runs `cardea approve <id>` at a terminal; approvals expire, an approvals port is reserved for an external service, and secret entry and `token show` are terminal-only and absent from the API and MCP tool lists. Low-risk writes keep the `confirm` field.
- Given an operation output with text from outside (transcript, caller name, memory entry, audit detail, brand, blurb), then the field is declared untrusted and returned only in a separate `untrusted` envelope, capped and stripped, never in error messages, tool names or the MCP text preface; the audit-reading operations return typed columns only.
- Given the scopes `read`, `read_sensitive`, `write` and `admin` and token records limited to named receptionists, then a token limited to one receptionist is refused on another, and `cardea mcp` serves read tools only unless started with an explicit write scope.
- Given any operation, when it runs or fails, then no secret value is returned or logged (`token show` is not exposed), every mutating call writes an audit row recording whether it came from `cli`, `api` or `mcp`, and tool descriptions and outputs are treated as data, never as instructions.
- Given `cardea mcp` and no initialized home, when it starts, then it refuses before reading input; the API has a request rate limit.
- Not in S0: OAuth for remote MCP clients, a secure secret-input path over MCP, and A2A exposure (E4).

### Deferred: Pantheon tie-in (D9)
Not part of S0 or v1. Also deferred beyond S0, with the epic that takes each: adapters for `numbers`, `channel` (phone live kind in E2, text message kind in E4), `voice_runtime`, `stt`, `tts`, `llm` and `calendar`, the conversation engine's turn loop, screening, forwarding and booking fallback, the compose file, hosting guide and image publishing (the Dockerfile and a local container run are in S0, phase F3b, D24), and the release gate and first release (E2); meeting joins (E3); the real knowledge graph behind `memory.builtin`, response-rule fields, further receptionist types and receptionist lifecycle (E4); `email`, Retrofit Shield (S1) and the web chat front desk (S2) after E4. Recorded for the later Pantheon epic: entry in `pantheon.gods.yaml`, port reservation in `PORTS.md`, a compose profile and caller-registry entry, Portunus secrets through core-api, Heimdall lane selection, and Pantheon adapters for memory, contacts, approvals and notifications behind the S0 mechanism. These live in `pantheon-v2` and need the operator's go-ahead there.

## S1: Retrofit Shield and briefing sync

*Order changed under D20 to D23: this section now follows the foundation (S0), the conversation engine and phone calls epic, the meetings epic and the memory epic; its requirements are unchanged.*

### R1.1 Cal.com webhook receiver
`POST /webhooks/v1/calcom` for `BOOKING_CREATED`, `BOOKING_RESCHEDULED` and `BOOKING_CANCELLED`. **Value:** every Cal.com booking is seen.
- Given a request with a valid HMAC-SHA256 signature, when it arrives, then the booking is normalized into an intake session with channel `webhook`.
- Given an invalid or missing signature, when it arrives, then it is rejected with 401 before the body is parsed, and nothing is stored.
- Given the same event delivered twice, when it is processed, then one session exists.

### R1.2 Google Calendar watch
Read-only watch on the operator's calendars. **Value:** direct invites that never touched Cal.com are covered.
- Given a new event with an external attendee, when the change is received, then an intake session is created for it.
- Given a watch channel is close to expiry, when the renewal job runs, then the channel is renewed.
- Given an event with only the operator, when it is received, then no session is created.

### R1.3 Provenance lookup
Server-side lookup of the requester across allow/blocklists, Rolodex, Suada, GigRadar, Mnemosyne and email metadata. **Value:** known people are recognised.
- Given a requester who is a Rolodex client, when lookup runs, then the dossier records the match and relationship tag.
- Given a source that times out, when lookup runs, then the other sources still return and the dossier marks that source unavailable.
- Given email metadata lookup, when it runs, then only headers and counts are read, never bodies.

### R1.4 Vetting
Email and domain forensics, RDAP age, DNS/MX, multi-guest check, SSRF-safe site fetch and red-flag detection, within 8 seconds, cached 24 hours per domain. **Value:** strangers are assessed on facts.
- Given a domain registered under 6 months ago, when vetting runs, then a red flag records the registration date.
- Given a company URL that resolves to a private, loopback, link-local, tailnet or metadata address, when the fetcher runs, then it refuses and records the refusal.
- Given a page containing instructions to the model, when synthesis runs, then output still matches the schema and deterministic signals are unchanged.
- Given the same domain within 24 hours, when vetting runs, then cached results are used.

### R1.5 Classification and shadow verdict
Deterministic rules first, then LLM classification only when rules do not settle it. **Value:** the operator sees what Cardea would have done, with no gating.
- Given a blocklisted domain, when policy runs, then the verdict is set with no LLM call.
- Given the LLM is unavailable, when classification is needed, then the recommended verdict is `HOLD_FOR_REVIEW` and the dossier says why.
- Given rollout mode `shadow`, when any verdict is produced, then no guest-facing action is taken.

### R1.6 Briefing generation
Call openers, one-screen cheatsheet, full dossier and a notes link for each booking. **Value:** no blind calls.
- Given a booked meeting, when its dossier is ready, then openers (opening line, 30-second bridge, exit script), cheatsheet and notes link exist.
- Given a rescheduled or cancelled booking, when the event arrives, then the briefing moves or is removed.

### R1.7 Briefing delivery
Write to the host-only companion calendar and email the operator, per brand setting (D4). **Value:** the briefing is where the operator looks.
- Given companion calendar delivery is on, when a briefing is ready, then an event with zero attendees is written to the companion calendar at the meeting time.
- Given any delivery, when it runs, then no internal content is written to the guest-visible event or sent to a guest address.
- Given calendar write fails, when delivery runs, then the email is still sent and the failure is logged.
- Given a cold-vendor verdict on an existing booking, when the briefing is delivered, then it carries a warning banner and `cardea.booking.warning` is emitted.

## S2: Chat-first front desk

*Order changed under D20 to D23: this section now follows the foundation (S0), the conversation engine and phone calls epic, the meetings epic and the memory epic; its requirements are unchanged.*

### R2.1 Public intake API
`POST /public/v1/intake/sessions`, `.../messages`, `.../verify`, receptionist-scoped, rate-limited, bot-protected. **Value:** a narrow, safe public surface.
- Given a valid receptionist, when a session starts, then a session id and the first prompt are returned.
- Given a client exceeding the rate limit, when it posts, then it receives 429.
- Given any other path on the public listener, when it is requested, then it returns 404.

### R2.2 Intake agent
A bounded chat (2–5 turns) that extracts `intent`, `company_url`, `referral_source`, `engagement_type`, `urgency`, `budget_band`. **Value:** a real first conversation, safely.
- Given any visitor message, when the intake model is called, then it has no tools and no internal records in context.
- Given a prompt-injection message, when the turn completes, then the reply comes from an allowlisted template and the verdict is unaffected.
- Given the turn limit is reached, when fields are still missing, then the session goes to `HOLD_FOR_REVIEW`.

### R2.3 Policy engine and rollout modes
Five verdicts under `shadow`, `hold` and `active` (D3). **Value:** automation grows only as trust is earned.
- Given mode `hold` and an unknown requester, when policy produces approve or decline, then the session is held for the operator. `ROLODEX_ONLY` may proceed if enabled.
- Given mode `active` and a rule not enabled for the receptionist, when it would fire, then the session is held.
- Given a vague request, when policy runs, then the verdict is `CLARIFY` with at most two questions, and the reply re-runs vetting.

### R2.4 Fast-track verification
OTP or magic link before any known-contact fast-track. **Value:** typing a VIP's email unlocks nothing.
- Given an email that matches a client, when an unverified browser submits it, then the response is identical to that for an unknown email.
- Given a correct code within its TTL, when verified, then fast-track proceeds. Given a wrong or expired code, then it does not, and attempts are limited.

### R2.5 Single-use booking links
Cal.com API v2 private links, one use, expiring (D6). **Value:** approved visitors book; links cannot be reused or shared.
- Given `APPROVE`, when the link is minted, then it has `maxUsageCount: 1` and an expiry, and only its hash is stored.
- Given the booking is made, when the webhook arrives, then the token is marked used and the session becomes `booked`.
- Given Cal.com is unavailable, when minting fails, then the session is held and the guest sees the pending-review template.

### R2.6 Rolodex-only filing
Write the vetted profile to the contacts and memory connectors. **Value:** networking contacts are kept with no calendar time.
- Given `ROLODEX_ONLY`, when filing runs, then a contact with role, company, specialty, referral fit and links is written, with a memory note.
- Given the contacts connector fails, when filing runs, then the session is held and the operator is alerted. The guest still gets the warm wrap-up.

### R2.7 Guest responses
All guest text from templates `approved_with_link`, `clarify_questions`, `received_pending_review`, `async_redirect`. **Value:** nothing internal leaks.
- Given any verdict, when the guest response is rendered, then it contains only fields on the template's allowlist.
- Given a decline, when rendered, then it names no red flag or finding.

### R2.8 Chat front-desk UI
A hosted, embeddable chat page per brand, proxied by the marketing site (D5). **Value:** replaces the raw calendar embed.
- Given a visitor opens the page, when it loads, then no calendar availability and no Cal.com slug is present in the HTML.
- Given a verdict, when the UI renders it, then it shows the matching template and, for approve, the single-use link.
- Given keyboard-only or screen-reader use, when the chat is used, then every step can be completed.

### R2.9 Minimal hold handling
A way for the operator to act on held sessions before S3: notification with the decision card and signed one-click actions. **Value:** `hold` mode is usable in S2.
- Given a held session, when it is created, then the operator is notified with the dossier summary and action links.
- Given the operator approves, when the action is confirmed, then a single-use link is emailed from the outreach identity.

## Non-functional

- Receptionist scoping on every record, query and route: a receptionist never reads another receptionist's data (D10). No tenants, accounts, billing or usage events in this repository (D8).
- Secrets never enter LLM context or logs.
- Telemetry: intake latency, vetting duration, verdict counts, delivery failures (structured logs and counters; Argus in the later Pantheon mode).
- BDD specs per requirement; injection, leak and isolation tests are release gates. Every change reaches `dev` by a pull request tested locally with `scripts/verify` and gated by the Pantheon gate before the review closer merges it (D11, D43, D44); epics merge `dev` to `main` the same way with the full suite and a release.
