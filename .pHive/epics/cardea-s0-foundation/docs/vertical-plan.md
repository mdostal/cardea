# Vertical Plan: cardea-s0-foundation

Input: `horizontal-plan.md` (layers L1 to L16), `design-discussion.md` revision 4 (section 9), PRD S0 (R0.1 to R0.16), decisions D8 to D19. This improves on the F0 to F7 cut in the design discussion: it adds the adapter mechanism, the settings model and the wizard framework (D16, D17), moves the release workflow out (D12), pulls the guard forward (D14) and adds the scrub (D15). Slice ids F0 to F12 are the plan's; the design discussion's old F-numbers are superseded.

Conventions in this document: `$H` means `CARDEA_HOME="$(mktemp -d)"` exported for the demo; `cardea` means `npm run cardea --`; `AUTH` means `-H "Authorization: Bearer $(cardea token show --yes)"` (from F3). Commands are run from a clean clone after `npm ci && npm run build`.

## 1. Slicing Strategy

```
STRATEGY:
  Total horizontal items: about 150 across 16 layers
  Planned slices: 13 (F0 to F12) plus one planning PR (P0)
  First slice goal: a built, linted, tested service that answers /health, whose CI run
                    proves Actions works on this account and node:sqlite has FTS5 on the CI Node
  Final slice goal: scrubbed, scanned, documented foundation with a handoff for the graph epic

  Slicing rationale:
    - Riskiest assumptions first: Actions availability, node:sqlite and FTS5 (F0).
    - The store and registry seam (L6, L7) comes before anything that needs a receptionist (F2).
    - The service, auth and listeners come before the adapter mechanism, so the mechanism is
      exercised through a running service from the start (F3 before F5).
    - The container comes right after the service runs (F4), so image problems show early
      and every later slice is also tested in the image path.
    - The adapter mechanism is cut in three: registry plus the secrets capability (F5),
      settings plus the first memory adapter (F6), the second adapter and the swap (F7).
      The wizard framework (F8) consumes the descriptors, so it comes after there are two
      adapters of one capability to choose between.
    - More receptionists (F9) come after the wizard so `receptionist add` is the same flow,
      and the isolation tests can include different adapters per receptionist.
    - The release gate (F11) and the scrub (F12) are last: the gate needs the final version
      and tarball contents; the scrub needs the last planning documents, because Hive keeps
      writing host paths into `.pHive/` while the epic runs.
```

The first slice is thin and real: it is not setup only. It builds the service, runs it, answers `/health` with the real version, proves the SQLite adapter and the CI run. Slices F2 to F9 each leave something a person can run.

### How work reaches `dev` (D11, D14)

Recommendation: **one pull request per slice, to `dev`, merged in order. Not one epic PR.** Reasons: the epic is first code, thirteen slices; one PR would be unreviewable and one CI failure would hide which slice caused it, which is the thing vertical slicing is for. Without branch protection (D14), small PRs also make a direct push to `dev` easy to see.

- **P0** (planning PR) uses the existing branch `feat/cardea-s0-foundation`: `.pHive/` planning files, PRD, decisions D8 to D19, the CLAUDE.md and KICKOFF.md changes already in the working tree. Docs only; CI does not exist yet, so the PR description says so.
- Each slice branches from `dev` after the previous slice merged: `feat/cardea-s0-f<nn>-<name>`. Squash merge, one commit on `dev` per slice, the commit message is the slice's COMMIT REPRESENTS line. Merged by the operator after CI is green.
- Slices are sequential. A slice's PR is opened only when the slice is finished and verified. If a slice is waiting for review, the next slice's branch may be started from it, and is rebased on `dev` after the merge.
- F9 and F10 may be folded into a neighbour's PR if either is under about 300 changed lines. No other merging.
- No `dev` to `main` PR, no tag, no release in this epic (D12).

"Fully tested locally" means exactly this, run on the slice branch before the PR opens, with the tail of the output pasted in the PR description:

```
npm run verify
```

`scripts/verify` runs, in order and stopping at the first failure: `npm ci`; `npm run lint` (Biome); `npm run typecheck` (`tsc --noEmit`); `npm run build`; `npm test` (vitest, no network, temp-directory SQLite); `npm run scan` (personal-data scan over `git ls-files`); `npm audit --omit=dev`; `docker build` when the Docker CLI is present (and always for a slice that touches `Dockerfile` or `compose.yaml`); `scripts/smoke` (fresh clone of `HEAD`, the README commands, from F2 on). It ends with `VERIFY OK <commit> <date>`. The PR description also carries the slice's demo commands and their output. CI runs the same script, so a check added to one is added to both (concern `pr-and-release-process`). Before F0 exists, P0 is checked by `git diff --check` and a manual read.

### Where the release workflow lands (D12)

- In this epic: `scripts/release-gate` and its temp-repository tests, the `npm pack` allowlist test, the `-dev` version rule (F11). Proven without releasing.
- Not in this epic: `.github/workflows/release.yml` and the `v0.1.0-rc.1` dry run. They cannot be proven without cutting a release. The graph epic's last slice adds `release.yml` (it calls `scripts/release-gate`, reruns `scripts/verify`, then `gh release create --generate-notes --verify-tag`), bumps `package.json` to `0.1.0`, and the `dev` to `main` PR and first tag follow. Its first tag is the first real run of the workflow; the gate it relies on was exercised here.
- `package.json` carries `0.1.0-dev.0` from F0. `/health` reports it. Nothing in this epic changes it.

### Where the host-path scrub lands (D15)

Slice F12, last. Until then the scan runs with `scripts/scan-allow.txt` naming the files that still hold `/pantheon/` or `/home/` paths (`CLAUDE.md`, `.pHive/**`); every slice's PR may not add a path to that list except `.pHive/**`. F12 runs `scripts/scrub-host-paths`, empties the allowlist and turns the host-path rule strict; from then on CI fails any new host path anywhere. Files written after F12 by Hive tooling are covered by the strict scan; a story that adds `.pHive/` files after F12 uses placeholders.

## 2. Vertical Slice Plan

Notation: CLOSES lists PRD requirements (or the specific bullets) the slice completes; CONCERNS are the ids from `.pHive/cross-cutting-concerns.yaml` that bite. Every slice also carries `documentation`, `generic-core` and `pr-and-release-process`; only the ones that add something are listed.

---

## Step P0: Planning PR

WHAT WORKS AFTER THIS STEP:
  `dev` holds the decisions D8 to D19, the PRD, the design discussion, the plans and the project config. Nothing runs yet.

LAYERS TOUCHED: L16 only (docs and `.pHive/`).

COMMANDS: `git diff --check`; read the diff.

NOT YET: any code, CI, scan.

VERIFIED BY: manual read; markdown renders; no secret or personal address in the diff (checked by hand until F1).

COMMIT REPRESENTS: Plan the standalone foundation: decisions D8 to D19, PRD S0, design discussion, horizontal and vertical plans.

---

## Step F0: Walking skeleton and CI proof

BUILDS ON: P0

WHAT WORKS AFTER THIS STEP:
  A person builds the repository, starts the service and gets `/health` with the real version; the same checks run in Actions on a draft PR. This proves the toolchain, `node:sqlite` with FTS5 on the CI Node, and that Actions runs on this account.

COMMANDS:
```
npm ci && npm run build
cardea version                                   # 0.1.0-dev.0
cardea start &                                   # binds 127.0.0.1:8752, no home needed in this slice
curl -s http://127.0.0.1:8752/health             # {"status":"ok","service":"cardea","version":"0.1.0-dev.0"}
npm run verify                                   # VERIFY OK <commit> <date>
```
On Node below 24.15: `npm ci` fails at once naming the required version.

LAYERS TOUCHED:
  Tooling (L13): `package.json` (`0.1.0-dev.0`, `engines`, `bin`, scripts), `.npmrc`, `tsconfig.json`, `biome.json`, `vitest.config.ts`, `scripts/verify`, `.gitignore`
  CLI (L1): `src/cli/main.ts` with the Node check, `version` and a bare `start`
  HTTP (L9): `src/http/operator.ts` with `/health`, `src/core/main.ts`
  Store (L7): `src/store/sqlite.ts`, the only `node:sqlite` import; exposes `sqlite_version()` and FTS5 check
  Secrets/Logging (L8, L12): `Secret`, `redact()`, logger with Pino redaction
  CI (L14): `.github/workflows/ci.yml` running `scripts/verify`
  Docs (L16): README quickstart for exactly these commands

NOT YET: any home, receptionist or token; `doctor`; auth; the public listener; Docker; guard; scan. `start` ignores the home (F3 changes that and says so in the README).

VERIFIED BY:
  - vitest: health shape and version equals `package.json`; default bind is `127.0.0.1`; the Node-version check function; `sqlite_version()` and FTS5 present; `Secret` reads `[redacted]` in `toString`, `JSON.stringify` and `util.inspect`; `redact()` removes a fake secret and body from a log line
  - `npm run verify` locally
  - A draft PR shows `ci` green. If Actions cannot run, work stops and the operator decides (assumption C9).

CLOSES: R0.1 (all three bullets); R0.9 first bullet; R0.11 first two bullets (CI run; Actions proof).
CONCERNS: easy-standalone-setup (Node check names the version), generic-core, pr-and-release-process (verify and CI are one script).

COMMIT REPRESENTS: Walking skeleton: TypeScript service with /health, SQLite adapter proof, redaction, verify script and CI.

---

## Step F1: Process guards, docs reconciliation and tree scan

BUILDS ON: F0

WHAT WORKS AFTER THIS STEP:
  What a newcomer reads matches the product (standalone, receptionists, no Pantheon-first text), a pre-push hook and a guard workflow protect `dev` and `main` as far as D14 allows, and the personal-data scan runs on every tracked file.

COMMANDS:
```
npm run scan                                     # exits 0; lists the allowlisted host-path files
npm run hooks:install
git push origin HEAD:dev                         # the hook refuses
```
Read `README.md`, `KICKOFF.md`, `CLAUDE.md`.

LAYERS TOUCHED:
  Docs (L16): README, KICKOFF.md (tack-on checklist marked deferred), CLAUDE.md Pantheon wording, `docs/deep-dive/01` (`brand_id`, Postgres-ready, shared domain reputation), `docs/deep-dive/03` (hosted multi-tenant as the wrapper product), `.pHive/CONTEXT.md`, project profile, team config (build, lint, test commands), `LICENSE` (MIT), `.env.example`
  Scan (L16): `scripts/scan`, `scripts/scan-allow.txt` (host-path files only), tests with fixtures that must pass and must fail
  Tooling (L13): `scripts/hooks/pre-push`, `npm run hooks:install`
  CI/guard (L14): `guard.yml`, `.github/pull_request_template.md`, Dependabot for actions; `scan` added to `verify` and CI

NOT YET: `docs/adapters.md`, `SECURITY.md` (F11), the scrub (F12), any history scan.

VERIFIED BY:
  - vitest on the scan: a planted address, a calendar URL, a token prefix and a `/home/` path each fail; `example.com`, `example.org` and `.test` pass; a `/pantheon/` path passes only in an allowlisted file
  - A throwaway push to `dev` from a test branch makes `guard.yml` fail and open an issue (checked once, by hand, then the issue is closed)
  - A grep-based docs check in `verify` that the stale strings ("Postgres-ready", "queued to tack into") no longer appear

CLOSES: R0.13 (docs bullet); R0.9 second bullet (with the temporary allowlist); R0.11 guard and PR-description bullets; R0.12 LICENSE part.
CONCERNS: documentation, generic-core, pr-and-release-process.

COMMIT REPRESENTS: Align the docs with the standalone product, add the personal-data scan, MIT licence, pre-push hook and branch guard.

---

## Step F2: Instance home, registry, receptionist store and `init`

BUILDS ON: F1

WHAT WORKS AFTER THIS STEP:
  A person runs one command and gets an instance home with a registry, a first receptionist in its own SQLite file, and an operator token. Running it again changes nothing. Nothing is started yet.

COMMANDS:
```
export CARDEA_HOME="$(mktemp -d)"
cardea init --yes --receptionist studio --brand "Example Studio" --blurb "Design consulting."
cardea init --yes --receptionist studio --brand "Example Studio" --blurb "Design consulting."   # says it exists, changes nothing
cardea init --yes --example                      # a demo receptionist on example.com data
cardea receptionist list                         # slug, brand, state
ls -l "$CARDEA_HOME" "$CARDEA_HOME/receptionists/studio"      # 0700 directories, 0600 files
CARDEA_HOME=./inside-checkout cardea init --yes ...           # refused: home inside a git work tree
```

LAYERS TOUCHED:
  Config/home (L5): `src/home/*`: resolution, realpath guards, modes, `umask 077`, receptionist YAML seed schema
  Registry DB (L6): `instance.db`, `receptionists`, `system_audit`, `schema_migrations`
  Store (L7): per-receptionist file, slug rules, `application_id` and `meta` guard, migration runner with per-receptionist failure isolation, `profile`, `audit_log`, `schema_migrations`, `meta`; default policy row (`shadow`, `HOLD_FOR_REVIEW`)
  Secrets (L8): operator token generated (256-bit) into the install `secrets.env`, 0600, not printed
  Logging (L12): audit writer; `receptionist_created` in both audits
  CLI (L1): `init` (flag-driven, `--yes`, `--example`; the wizard arrives in F8), `receptionist list`

NOT YET: `start` loading receptionists, `doctor`, `token show|rotate`, settings, adapters, `receptionist add|remove|backup`, the interactive wizard. Secrets are read from stdin or `*_FILE` only where needed; there are none to read yet.

VERIFIED BY:
  - vitest, BDD names mirroring R0.2: migrations on an empty home and a re-run no-op; two receptionists cannot read each other, including by id; slug attack inputs (`../x`, `a/b`, `..`, uppercase, unicode, NUL, symlink) rejected and no path built; wrong-file guard; one failed migration blocks only that receptionist; audit rows typed only, no secret or body; default policy
  - `scripts/smoke` added to `verify`: fresh clone, build, `init --yes`, `receptionist list`
  - Tests set `CARDEA_HOME` to a temp directory and clean it up

CLOSES: R0.2 (all bullets except the removal bullet, closed in F9, and the cross-adapter bullet, closed in F9); R0.3 bullets on `init` creation, idempotence, `--example`, secrets-not-flags; R0.5 bullet on a home inside a git tree and token-shaped values.
CONCERNS: receptionist-scoping, easy-standalone-setup, generic-core, standalone-and-pantheon-modes (nothing Pantheon).

COMMIT REPRESENTS: Add the instance home, registry and per-receptionist SQLite store with migrations, and a non-interactive `init`.

---

## Step F3: Start, status, auth, listeners and `doctor`

BUILDS ON: F2

WHAT WORKS AFTER THIS STEP:
  `start` loads every healthy receptionist, `/api/v1/status` lists them behind the operator token, the public listener exists but is off and empty, `doctor` names every blocking problem, and the token can be shown and rotated.

COMMANDS:
```
cardea doctor                                    # ok; notes "no LLM key", "no calendar"; non-zero on a bad mode
cardea start &                                   # prints the URL and one line per receptionist
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8752/api/v1/status    # 401
curl -s AUTH http://127.0.0.1:8752/api/v1/status                                # lists studio, state ready
cardea start                                     # second start: refuses
CARDEA_PUBLIC_PORT=8752 cardea start             # refuses: one port for both listeners
CARDEA_PUBLIC_PORT=8753 cardea start &; curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8753/health   # 404
cardea token rotate                              # the old token stops working
chmod 644 "$CARDEA_HOME/secrets.env"; cardea doctor    # fails with the fix
```

LAYERS TOUCHED:
  HTTP (L9): operator listener auth, `/api/v1/status`, public listener off and empty, port refusal, 404 rules, binding-rule helper
  Registry DB (L6): service heartbeat and single-service refusal
  CLI (L1): `start`, `doctor`, `token show|rotate`; `start` now requires an initialized home
  Home/secrets (L5, L8): mode checks, orphan checks, token rotate
  Trust (L11): first import-boundary tests (`http/`, `public/`)
  Logging (L12): failed-auth logging without the token

NOT YET: adapters or settings in `doctor` or in status; read-only settings route; any public route; any route that renders a template.

VERIFIED BY:
  - vitest with Fastify `inject`: 401 without token, constant-time compare helper, failed auth log contains no token, 404 on the wrong listener, one-port refusal, bearer token not accepted on a visitor-facing route, heartbeat refusal, binding rule (a test credential for A fails against B)
  - `doctor` cases: Node version, FTS5 warning, `foreign_keys`, home in the checkout, loose modes on `.db`, `-wal`, `-shm`, `secrets.env`, port in use, orphan row and orphan directory; absent optional items are notes
  - Start with nothing configured and the network off
  - `scripts/smoke` now also starts the service and curls `/health` and `/api/v1/status`

CLOSES: R0.3 (doctor, start, Node check, token, second-start bullets); R0.5 (no receptionists healthy; missing field; loose-mode blocking); R0.7 (all bullets); R0.6 first bullet (starts healthy with nothing configured).
CONCERNS: trust-boundary and guest-leak-prevention (listener separation), receptionist-scoping (routes resolve one receptionist), conservative-automation (a blocked receptionist degrades alone), easy-standalone-setup.

COMMIT REPRESENTS: Run the service: start and status behind a bearer token, an empty public listener that is off, doctor and token commands.

---

## Step F4: Container

BUILDS ON: F3

WHAT WORKS AFTER THIS STEP:
  The same first-run path works in Docker, with data on a volume, as a non-root user, published on loopback only.

COMMANDS:
```
docker build -t cardea:dev .
docker compose run --rm cardea init --yes --receptionist studio --brand "Example Studio" --blurb "Design consulting."
docker compose up -d
curl -s http://127.0.0.1:8752/health
docker compose exec cardea cardea token show --yes
docker compose ps                                # healthy
```

LAYERS TOUCHED:
  Container (L15): `Dockerfile`, `compose.yaml`, `.dockerignore`
  CI (L14): Docker build step in `ci.yml`; `verify` builds the image
  Tooling (L13): a compose-constraints test
  Docs (L16): README Docker section

NOT YET: any deployment, reverse proxy or TLS (a later self-hosting epic, B3).

VERIFIED BY:
  - `docker build` in `verify` and CI
  - A test that reads `compose.yaml` and `Dockerfile`: digest-pinned base, numeric user, port `127.0.0.1:8752:8752`, one `/data` volume, read-only root, `cap_drop ALL`, no secret in build args
  - Manual: the commands above, once, on the dev host; `docker inspect` shows a non-root user and a healthy check

CLOSES: R0.10 (both bullets).
CONCERNS: easy-standalone-setup, generic-core (`.dockerignore` keeps `.env*` and `.pHive` out).

COMMIT REPRESENTS: Add the Dockerfile and compose file for local container runs.

---

## Step F5: Capability registry and the secrets capability

BUILDS ON: F4

WHAT WORKS AFTER THIS STEP:
  The adapter mechanism exists and is visible: the capabilities are listed, the secrets capability has its first real adapter, adapters get a scoped receptionist handle and never the store, and `doctor` runs adapter checks.

COMMANDS:
```
cardea adapters list                             # eight capabilities; secrets.local; the rest "not available in this version"
cardea adapters show secrets.local               # settings schema, secrets declared, wizard steps, doctor
cardea adapters check studio secrets             # doctor findings plus a self-test resolve/set/delete of a probe name
cardea doctor                                    # now includes the adapter findings and the LLM-fallback listing
curl -s AUTH http://127.0.0.1:8752/api/v1/adapters
npm test -- capabilities                         # registry build rules, resolver, conformance harness
```

LAYERS TOUCHED:
  Registry (L4): `ids.ts`, `contracts.ts` (`secrets` fixed, `memory` and `llm` typed, five placeholders), `descriptor.ts`, `registry.ts`, `resolver.ts` (create, cache by revision, `unavailable`), `ref.ts`, conformance harness, `src/adapters/index.ts`, `adapters/secrets/local.ts`
  Secrets (L8): `secrets` contract; scoped resolution; per-receptionist then install fallback for `llm`-capability specs only
  Registry DB (L6): `install_settings` (secrets adapter id, default `secrets.local`)
  CLI (L1): `adapters list|show|check`
  HTTP (L9): `GET /api/v1/adapters`
  Trust (L11): boundary tests for `adapters/` (no `store/`, `settings/`, `http/`, no other adapter)
  Docs: first part of `docs/adapters.md` (capabilities and descriptor)

NOT YET: receptionist settings, wizard steps in use, the memory capability, any adapter other than `secrets.local` (test-only adapters aside).

VERIFIED BY:
  - Registry build tests (R0.14 first bullet): wrong id prefix, duplicate id, settings without wizard steps, missing `doctor`, `needsStorage` on a non-first-party adapter are each rejected with the adapter named
  - Resolver tests: create once and reuse; revision change rebuilds; creation failure returns `unavailable`; two receptionists get separate instances
  - `secrets.local`: conformance suite; resolution order; fallback allowed for an `llm` spec in a test adapter and refused for any other capability; `doctor` lists the receptionists that fall back
  - `doctor` aggregation: a check that throws becomes a warning; a check over five seconds is cut; no network without `--online`
  - A secret never appears in a log, an audit row or the `adapters show` output

CLOSES: R0.14 bullets 1 to 6 and 8 (all but the swap bullet); R0.6 bullets 2 and 3 (ReceptionistRef, redaction).
CONCERNS: standalone-and-pantheon-modes (the standalone adapter is real and tested; no Pantheon import), trust-boundary (secrets never in LLM context), conservative-automation (unavailable degrades, never throws), easy-standalone-setup.

COMMIT REPRESENTS: Add the adapter mechanism: capability registry, descriptor, resolver, conformance harness and the secrets.local adapter.

---

## Step F6: Settings model and the built-in memory adapter

BUILDS ON: F5

WHAT WORKS AFTER THIS STEP:
  Each receptionist records a type, a capability level, response rules and an adapter per capability, and a person can show and change them. Memory is served by `memory.builtin`. A home created in F2 is upgraded by the new migration on start.

COMMANDS:
```
cardea settings show studio                      # type, level, response rules, adapter per capability (memory.builtin; others none)
cardea settings set studio level responding
cardea settings set studio response_rules.may_respond true
cardea settings set studio level nonsense        # fails, names the allowed values, nothing changes
cardea doctor                                    # notes: type requires telephony, stt, tts, llm, calendar: not available in this version
curl -s AUTH http://127.0.0.1:8752/api/v1/receptionists/studio/settings
cardea adapters check studio memory              # memory.builtin: doctor ok, self-test put/get/public
```

LAYERS TOUCHED:
  Settings (L3): `schema.ts`, `presets.ts`, `service.ts`, `migrate.ts`; revision counter
  Store (L7): migration 0002 adds the `settings` table and `meta.settings_revision`; seeds settings for a new receptionist
  Memory (L10): `MemoryCapability`, `KnowledgeStore`, `PublicKnowledgeReader`, `PublicEntry`, `memory.builtin`, the conformance suite
  Registry (L4): the resolver reads the adapter choice from settings and rechecks the revision per call
  CLI (L1): `settings show|set`
  HTTP (L9): `GET /api/v1/receptionists/:slug/settings`
  Logging (L12): `settings_changed` audit kind

NOT YET: `settings adapter` and `settings wizard` (F7, F8), a second memory adapter, the interactive wizard, any write route.

VERIFIED BY:
  - Settings tests (R0.15): defaults for a new receptionist; invalid key, adapter or settings rejected with nothing changed; one audit row per change with no value; a CLI change seen by a running service on its next request; `internal-call-centre` has no default memory in the plan; unknown stored adapter makes only that receptionist blocked; `settings show` prints no secret
  - Migration test: a home created with the F2 build upgrades in place and a re-run changes nothing
  - Memory conformance on `memory.builtin`: default private; A never reads B; public projection holds only `PublicEntry`; an injection-string value changes no output field
  - Smoke extended: settings show after init

CLOSES: R0.15 (all bullets except the wizard-created internal-call-centre bullet, closed in F8); R0.8 bullets 1 and 2 (projection, default private).
CONCERNS: receptionist-scoping, trust-boundary and guest-leak-prevention (public reader), conservative-automation (a receptionist with a missing capability is a note, not a failure).

COMMIT REPRESENTS: Add per-receptionist settings (type, level, response rules, adapter per capability) with the built-in memory adapter and the knowledge seam.

---

## Step F7: Second memory adapter and swap

BUILDS ON: F6

WHAT WORKS AFTER THIS STEP:
  A person swaps a receptionist's memory between two adapters from the CLI, on a running service, without losing either adapter's data; a second receptionist keeps its own choice. This is the proof that the adapter pattern works.

COMMANDS:
```
cardea adapters list --capability memory         # memory.builtin, memory.file
cardea settings adapter studio memory memory.file --yes
cardea adapters check studio memory              # memory.file: path, mode 0600, parse ok, self-test passes
curl -s AUTH http://127.0.0.1:8752/api/v1/receptionists/studio/settings    # adapters.memory.id is memory.file, no restart
cardea settings adapter studio memory memory.builtin --yes
cardea settings adapter studio memory none       # allowed: memory unset; doctor notes it
```

LAYERS TOUCHED:
  Memory (L10): `adapters/memory/file.ts` (settings `directory`, `fsync`; its own directory under the receptionist; wizard steps; `doctor`), conformance run against both
  Settings (L3): `setAdapter` (validates, audits `adapter_changed`, bumps revision, refuses while blocked), data-not-moved message and `--yes`
  Registry (L4): resolver rebuilds on revision change, calls `dispose()` on the old instance
  CLI (L1): `settings adapter`
  Docs (L16): `docs/adapters.md` complete, with `memory.file` as the worked example and the statement that adapters are static (no dynamic loading)

NOT YET: the wizard front end; a sync or copy between memory adapters (a later adapter's job); any external memory adapter.

VERIFIED BY:
  - Both memory adapters pass the one conformance suite
  - Swap test: put under builtin, swap to file, put, swap back, assert each side's data is untouched and the public projection is identical in shape
  - Isolation: receptionist B's adapter and data unchanged when A swaps
  - Live swap: an in-process service sees the change on the next request
  - `memory.file` hardening: path stays under the adapter directory (a `directory` of `../x` is rejected); file mode 0600
  - Boundary: `memory.file` cannot import the store; public module still cannot import adapters

CLOSES: R0.14 swap bullet; R0.8 conformance bullet; R0.13 adapters doc bullet.
CONCERNS: receptionist-scoping, trust-boundary, standalone-and-pantheon-modes.

COMMIT REPRESENTS: Add memory.file as a second memory adapter and swap a receptionist's memory from the CLI.

---

## Step F8: Wizard framework

BUILDS ON: F7

WHAT WORKS AFTER THIS STEP:
  `init` is a wizard. A person answers three questions (name, brand, blurb) and presses Enter through the rest, or feeds an answers file, and gets the same result as the flags. Adapters contribute their own steps, shown in the order they were chosen. `settings wizard` reconfigures one capability.

COMMANDS:
```
export CARDEA_HOME="$(mktemp -d)"
cardea init                                      # interactive: identity, type, memory adapter, review
printf 'studio\nExample Studio\nDesign consulting.\n\n\n\n\n' | cardea init     # scripted, accepts every default
cardea init --answers ./answers.example.yaml     # non-interactive; same validation
cardea settings wizard studio memory             # only the memory steps; other settings unchanged
cardea doctor && cardea start
```
`answers.example.yaml` is tracked and uses placeholder values.

LAYERS TOUCHED:
  Wizard (L2): plan builder, runner, prompt and answers front ends, core steps, no-echo secret field, apply transaction with rollback, verify step
  CLI (L1): `init` and `settings wizard` run the wizard; flags map to answers
  Registry (L4): descriptors' `wizardSteps` consumed; `memory.file` contributes its steps
  Settings/store (L3, L7): apply writes profile, settings, audit in one transaction
  Secrets (L8): a secret field goes to the `secrets` adapter only
  Docs (L16): README first-run section rewritten around the wizard; `docs/first-run.md`

NOT YET: a graphical front end; capability steps for telephony, voice, calendar, email (shown as "not available in this version"); `receptionist add` through the wizard (F9).

VERIFIED BY:
  - Pure tests of `buildWizardPlan`: step order; a capability with no adapter is listed unavailable and skipped; `when` filters; the same plan is JSON-serializable
  - Scripted-input tests with a test-only adapter that has a conditional step and a secret field: the secret reaches the `secrets` adapter and appears in no settings row, answers file, log or audit row; a failure injected at apply leaves nothing behind
  - Simplest-path test: name, brand, blurb, defaults, then `doctor` and `start` succeed with the built-in memory only
  - `internal-call-centre` type: the plan requires a memory choice and has no default
  - Smoke: README commands now use the scripted wizard; a person who did not write it follows the README once, timed (manual)

CLOSES: R0.16 (all bullets); R0.3 simplest-path bullet; R0.15 internal-call-centre bullet.
CONCERNS: easy-standalone-setup (the main one), documentation, trust-boundary (secret handling).

COMMIT REPRESENTS: Add the wizard framework: setup assembled from adapter-contributed steps, with interactive and scripted front ends.

---

## Step F9: More receptionists

BUILDS ON: F8

WHAT WORKS AFTER THIS STEP:
  A person adds a second and a sixth receptionist for another brand or use, with a different type and a different memory adapter, backs one up and removes it. The first is never disturbed.

COMMANDS:
```
cardea receptionist add personal                 # same wizard as init; choose type internal-call-centre and memory.file
cardea receptionist list                         # studio, personal, with type, level, memory adapter, state
cardea settings show personal                    # differs from studio
cardea receptionist backup studio                # consistent copy, mode 0600, no secrets.env
cardea receptionist remove personal              # refuses while the service runs; works when stopped, needs the typed slug
```

LAYERS TOUCHED:
  CLI (L1): `receptionist add|remove|backup`
  Store (L7): `backup` (`VACUUM INTO`), `remove` order (mark, close, delete directory, delete row, system audit), `removing` state recovery on start
  Registry DB (L6): `removing` status, `receptionist_removed` system audit
  Wizard (L2): `add` runs the wizard against an existing home
  HTTP (L9): the running service sees `add` without a restart
  Docs (L16): README "add another receptionist", backup and removal caveats (not secure erase, backups unencrypted)

NOT YET: restore from backup (a documented manual copy for now); export by person (graph epic).

VERIFIED BY:
  - Two and then six receptionists: no cross-read or cross-write by id, and no cross-effect when one changes adapter or is removed
  - Two receptionists sharing one brand name each see only their own records
  - Backup while running is consistent and excludes `secrets.env`; refused inside the repo
  - Remove: refuses while running, requires the typed slug, leaves the other receptionist's data unchanged, writes the system audit
  - Smoke now adds a second receptionist with a different memory adapter and asserts isolation

CLOSES: R0.4 (all bullets); R0.2 removal bullet and the cross-adapter bullet.
CONCERNS: receptionist-scoping (the main one), easy-standalone-setup, documentation.

COMMIT REPRESENTS: Add, list, back up and remove receptionists, each with its own settings and memory adapter.

---

## Step F10: Trust-boundary types

BUILDS ON: F9 (may fold into the F9 or F11 PR if small)

WHAT WORKS AFTER THIS STEP:
  The two trust rules hold by type and by test: guest text comes only from an allowlisted template, and the LLM interface cannot be given tools. Library-level: the demonstration is the test run.

COMMANDS:
```
npm test -- boundaries                           # import-boundary, template, LLM-type and injection tests
npm run typecheck                                # a call passing `tools` to completeStructured fails to compile
```

LAYERS TOUCHED:
  Trust (L11): `TemplateReply` and `renderTemplate` over the closed set of four template ids with field allowlists; `LlmCapability` (`completeStructured`, no tools, no secrets); the full import-boundary suite; a type-level test file
  Registry (L4): `llm` slot in the contract map now points at the real type (still no adapter)
  Docs: `docs/adapters.md` section on what an adapter may and may not receive

NOT YET: any route that renders a template; any LLM adapter; any visitor-facing module beyond its empty shell.

VERIFIED BY:
  - Template tests: a field not on a template's allowlist is dropped or rejected; a hostile string renders inside its field only
  - Type tests (`expectTypeOf` or `@ts-expect-error`): `completeStructured` accepts no tool definitions and no `Secret`
  - Boundary tests across `http/`, `public/`, `adapters/`, `capabilities/`, `store/`; the injection fixture reaches neither a public reader output nor a template outside its field
  - `doctor` still passes

CLOSES: R0.6 bullet 4 (LLM interface); R0.7 import-boundary bullet (final form).
CONCERNS: trust-boundary, guest-leak-prevention.

COMMIT REPRESENTS: Add TemplateReply, the zero-tool LLM type and the full import-boundary tests.

---

## Step F11: Release readiness without a release

BUILDS ON: F10

WHAT WORKS AFTER THIS STEP:
  The release gate, the package contents check and the history scan exist and are tested, and a person can follow the README from a fresh clone. No tag, no release, no `release.yml`.

COMMANDS:
```
npm run release:gate -- --tag v0.1.0-dev.0       # fails: a -dev version is never releasable
npm run release:gate -- --self-test              # builds temp git repos, runs every pass and fail case
npm pack --dry-run                               # lists dist/, package.json, lockfile, LICENSE, README only
npm run scan:history                             # every branch and tag; exits 0
npm run verify
```

LAYERS TOUCHED:
  CI/gate (L14): `scripts/release-gate`, `test/release-gate/*`, pack-contents test, added to `verify` and CI
  Docs/hygiene (L16): `SECURITY.md`, `scripts/scan-history`, `docs/releasing.md` (the procedure the graph epic uses, including where `release.yml` goes), author-email check
  Tooling (L13): `files` allowlist in `package.json`; fresh-clone walkthrough added to the manual checks

NOT YET: `release.yml`, the rc dry run, a tag, a GitHub release, `0.1.0` (graph epic); making the repository public.

VERIFIED BY:
  - Gate tests against temp repositories: lightweight tag, commit not on `main`, not a merge of a merged PR (stubbed `gh` output), no green `ci`, tag not equal to `v` plus the version, and `-dev` version each fail; a valid tag passes; the script writes nothing outside its temp directory
  - Pack test: tarball file list equals the allowlist; no `.pHive`, `test`, `scripts` or `.env*`
  - History scan fixtures: a planted secret and a personal address in a temp history are found
  - Manual: a person who did not write it follows the README from a fresh clone on Node 24.15 or newer, and sees the clear error on an older Node

CLOSES: R0.11 gate, pack and version bullets; R0.12 SECURITY.md and history-scan bullets.
CONCERNS: pr-and-release-process, generic-core, documentation.

COMMIT REPRESENTS: Add the release gate, package contents check, SECURITY.md and history scan, without creating a release.

---

## Step F12: Scrub host paths, make the scan strict, hand off

BUILDS ON: F11 (runs last, after the final planning documents are written)

WHAT WORKS AFTER THIS STEP:
  No tracked file holds a host path or personal data, including `.pHive/` and `CLAUDE.md`; the scan is strict with an empty allowlist; the next epic has a written handoff.

COMMANDS:
```
npm run scrub:host-paths -- --check              # lists files that would change; after the scrub, exits 0
npm run scan                                     # strict: scripts/scan-allow.txt is empty
npm run verify
```

LAYERS TOUCHED:
  Docs/hygiene (L16): `scripts/scrub-host-paths` and its tests; the scrub applied to `.pHive/`, `CLAUDE.md` and docs; `scripts/scan-allow.txt` emptied and the rule made strict; `.pHive/CONTEXT.md` updated with the source layout; `docs/handoff-graph-epic.md`
  CI (L14): the strict scan is what CI already runs; no workflow change

NOT YET: going public, the history gate run for real, branch protection.

VERIFIED BY:
  - Scrub tests on fixtures: each known host prefix maps to a placeholder; nothing else changes; running twice changes nothing
  - Strict scan passes on the repository; a planted `/home/x` path fails
  - The planning documents still read correctly after the rewrite (read by hand)
  - Definition of done checklist below, run in full

CLOSES: R0.9 second bullet (final); R0.12 shipping-decision bullet; R0.13 final check.
CONCERNS: generic-core, documentation.

COMMIT REPRESENTS: Scrub host paths from tracked files, make the scan strict and write the handoff for the graph epic.

---

## 3. Overlay Diagram

```mermaid
graph TD
accTitle: Overlay Diagram
accDescr: Vertical slices F0 to F12 in delivery order, each pointing to the slice it builds on
  P0[P0 planning PR] --> F0[F0 skeleton and CI proof]
  F0 --> F1[F1 guards, docs, scan]
  F1 --> F2[F2 home, registry, store, init]
  F2 --> F3[F3 start, auth, listeners, doctor]
  F3 --> F4[F4 container]
  F4 --> F5[F5 capability registry and secrets]
  F5 --> F6[F6 settings and builtin memory]
  F6 --> F7[F7 second adapter and swap]
  F7 --> F8[F8 wizard framework]
  F8 --> F9[F9 more receptionists]
  F9 --> F10[F10 trust types]
  F10 --> F11[F11 release gate, no release]
  F11 --> F12[F12 scrub and handoff]
```

```
VERTICAL SLICE OVERLAY (x = slice builds or changes the layer; X = main work of the slice)
────────────────────────────────────────────────────────────────────────────────────────────
                    F0  F1  F2  F3  F4  F5  F6  F7  F8  F9  F10 F11 F12
L1  CLI             x       X   X           x   x   x   X   X
L2  Wizard                                                  X   x
L3  Settings                                        X   x   x   x
L4  Adapter reg.                                X   x   x   x
L5  Config/home             X   x
L6  Registry DB             X   x           x                   x
L7  Store                x   X           x       x   x   x   X
L8  Secrets          x       x   x           X       x
L9  HTTP             X           X       x       x   x
L10 Memory seam                                     X   X
L11 Trust types                      x       x   x           X
L12 Logging/audit    X       x   x           x   x   x   x
L13 Tooling          X   x   x   x   x                           x
L14 CI/guards/gate   X   X               x                       X
L15 Container                            X
L16 Docs/hygiene     x   X   x       x   x       X   X   x       X   X
────────────────────────────────────────────────────────────────────────────────────────────
```

The matrix is an approximation of where the main work lands; the per-slice "LAYERS TOUCHED" lists are the reference. Each column is a commit-worthy, working state.

Requirements by slice: F0 R0.1, R0.9a, R0.11a; F1 R0.9b (temporary), R0.11 guard, R0.12 licence, R0.13; F2 R0.2, R0.3 (init), R0.5 (home); F3 R0.3, R0.5, R0.6a, R0.7; F4 R0.10; F5 R0.14, R0.6b-c; F6 R0.15, R0.8a-b; F7 R0.14 swap, R0.8c, R0.13 adapters doc; F8 R0.16, R0.3 simplest path; F9 R0.4, R0.2 removal; F10 R0.6d, R0.7 boundary; F11 R0.11 gate, R0.12; F12 R0.9b (final), R0.12, R0.13. Every R0.1 to R0.16 appears at least once.

## 4. Deferred Items

```
DEFERRED (not in this slice plan):
  - Real knowledge graph behind memory.builtin, FTS5 index, ingest, deletion by person,
    separate public index                          -> graph epic (next); the first release 0.1.0 follows it
  - release.yml, rc dry run, tag, GitHub release   -> graph epic's last slice (D12)
  - Adapters for telephony / phone number providers, STT, TTS, LLM providers, calendar, email
    and their capability contracts                  -> the epic that implements each first adapter
  - Capability level behaviour (take or join calls, forward, book, answer within response rules)
    -> telephony, calendar and responding epics; only the settings shape exists now
  - External memory adapters (the operator's own memory system, others) and sync between memory
    systems                                         -> after the graph epic, through the same descriptor
  - Dynamic loading of third-party adapters         -> a later trust decision
  - Write routes for settings and a UI              -> the Janus / UI epic; the service functions exist
  - Public routes, webhooks, raw-body path, jobs table, session secrets  -> S1, S2
  - Pantheon tie-in                                 -> separate epic (D9)
  - Self-hosting guide, reverse proxy, TLS          -> a small epic after the graph epic (B3)
  - Restore command, backup encryption              -> later; documented manual restore
  - Real branch protection, running the history gate, going public -> when the repository is public (D14, D15)
  - Accounts, billing, metering, secret injection for customers    -> never in this repository (D8)

RATIONALE: each deferred item either has no caller yet (so its contract would be a guess),
needs the graph, or needs a decision that is not this epic's. Settings and the descriptor
already have a slot for each capability, so none of it forces rework (design discussion 9.5).
```

## 5. Risk by Slice

```
RISK PER SLICE:
  P0:  Low    docs only
  F0:  High   Actions may be unavailable on this account; node:sqlite or FTS5 may differ on the CI image.
              Mitigation: first thing built; work stops for the operator if Actions cannot run.
  F1:  Medium the scan produces false positives on existing docs; docs rewrite touches many files.
              Allowlist for host-path files; review the diff by hand.
  F2:  Medium slug and path guards are security code; migration isolation per receptionist.
              Attack-input tests first.
  F3:  Medium auth and listener separation; single-service heartbeat on crash leaves a stale row.
              Heartbeat has a timeout; test a stale row.
  F4:  Medium Docker may be absent on some dev hosts; digest pin goes stale.
              Dependabot for the base image is a follow-up; the compose test checks the pin exists.
  F5:  High   the descriptor shape is what later epics build on; a wrong shape costs the most here.
              Mitigation: a test-only adapter with a secret, a conditional step and a failing create
              proves each field of the descriptor is used before it is frozen; review at the gate.
  F6:  Medium the first forward migration on an existing file; the revision protocol between CLI and service.
  F7:  Medium swap while the service runs (instance disposal, in-flight calls); `memory.file` path handling.
  F8:  High   "very simple" is subjective; the plan can grow unwieldy as capabilities arrive.
              Mitigation: the simplest-path test and a manual timed read-through; unavailable capabilities are skipped.
  F9:  Medium removal and backup are destructive; `removing` state recovery.
  F10: Low    types and tests only.
  F11: Medium the gate's `gh` calls and merged-PR check are hard to test offline; stubbed in tests,
              first real use is the graph epic's release.
  F12: Medium the scrub rewrites planning docs; Hive may add new host paths between F11 and merge.
              Strict scan in CI catches reintroduction; F12 is rebased last.
```

## 6. Moldability Notes

- **Order that can change:** F4 (container) can move later, even after F9, if Docker is a problem on the dev host; nothing depends on it except the README. F9 and F8 can swap if `receptionist add` is wanted before the wizard (it would take flags first). F10 can move anywhere after F5.
- **Merge candidates:** F10 into F9 or F11; F1 into F0 if the scan and docs diff are small.
- **Split candidates:** F5 splits into the registry and the secrets capability if the descriptor review runs long; F8 splits into the framework and the `settings wizard` command.
- **Droppable if scope shrinks:** `memory.file` and F7 are the only way the swap is proven; do not drop them. `settings wizard` and `--answers` can slip to the next epic without breaking the rest. The history scan script can slip to the first release preparation.
- **New slices that might be needed:** a slice for restore if backup proves unusable; a slice for Dependabot on the Docker base image; a slice if the F0 CI proof fails (a local-only gate and a documented stop).
- **Learning loop:** F5 and F7 may change the descriptor; the design discussion's section 9.4 is amended in the same PR, and later slices' plans are updated, not the finished ones.

## 7. Definition of Done and Handoff

### Definition of done for the epic

All of these, checked at F12:

1. Every slice F0 to F12 is merged to `dev` by its own pull request, each with `npm run verify` output in the description and CI green.
2. `npm run verify` is green on `dev` from a fresh clone, including the smoke and the Docker build.
3. Every requirement R0.1 to R0.16 has at least one passing BDD spec whose name mirrors its Given/When/Then, and the slice table above shows where each closed.
4. The mechanism is demonstrated: two memory adapters pass one conformance suite; a swap works on a running service; the wizard builds its plan from adapter-contributed steps; a test-only adapter proves a secret field and a failure rollback; two receptionists have different memory adapters and do not affect each other.
5. A person who did not write the README follows it from a fresh clone and has a running receptionist; the timed read-through is recorded in the F8 PR.
6. The docs are reconciled (R0.13) and `docs/adapters.md`, `docs/first-run.md`, `SECURITY.md`, `LICENSE` exist.
7. The scan is strict with an empty allowlist; the scrub is done; the history scan script exists and passes on current history.
8. `package.json` is `0.1.0-dev.0`; there is no tag, no GitHub release and no `release.yml`; no `dev` to `main` PR was opened.
9. `docs/handoff-graph-epic.md` is written and `.pHive/CONTEXT.md` lists the source layout.

### Handoff: what the graph epic can rely on

- **A receptionist model with structural isolation.** One SQLite file per receptionist, reached only through a registry lookup. The graph tables are migration 0003 onward in that file. No `receptionist_id` filtering is needed for isolation; it is still stored on rows for export.
- **The `memory` capability and `memory.builtin`.** The graph epic replaces the body of `memory.builtin` and keeps its id, so no settings change. It may set `needsStorage` (first-party) to get a `ReceptionistStorage` for its own file. It adds methods to the contract under `features` (`graph`, `search`) and extends the conformance suite; `memory.file` keeps passing the minimum suite.
- **`PublicKnowledgeReader` and `PublicEntry`.** The visibility rule and the projection tests exist. The graph epic owes: a separate public index or a filter before FTS matching, and a test that FTS and recursive CTEs leak nothing private.
- **The resolver and settings revision.** A change to a receptionist's memory adapter is already live without restart.
- **The wizard and settings.** The graph epic adds its own steps (offers, FAQs, policy defaults) to the built-in memory descriptor and its fields to `response_rules` through a settings migration.
- **The migration runner, `audit_log` kinds and `redact()`.** The graph epic adds migrations and kinds, never edits an applied migration.
- **`doctor`.** FTS5 is a warning here; the graph epic makes it a failure for receptionists whose memory is `memory.builtin`.
- **Tooling and gates.** `npm run verify`, the smoke, the scan, `scripts/release-gate` and the pack check. The graph epic's last slice adds `release.yml`, sets `0.1.0`, and cuts the first release by the `dev` to `main` PR.
- **What it must not assume:** `KnowledgeStore` is two methods and unstable; no jobs table; no public routes; the LLM type has no adapter; `node:sqlite` is behind `src/store/sqlite.ts` only.

### Escalation flags

```
ESCALATION_FLAGS:
  - trigger: security:plan-audit
    placement: pre-exec
    severity: major
    stories: [adapter-registry-and-secrets, receptionist-store-and-slug-guards, listeners-and-auth]
    reason: "New trust boundaries: adapters receive secrets, slug-to-path handling, bearer token on the operator API, a public listener that must stay empty. Review the descriptor and resolver before F5 merges."
    raised_by: tpm
  - trigger: security:impl-audit
    placement: post-exec
    severity: moderate
    stories: [wizard-framework, memory-file-adapter]
    reason: "Secret fields in the wizard and a file-backed adapter with a configurable directory are input-validation surfaces."
    raised_by: tpm
```
