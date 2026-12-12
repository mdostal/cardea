# Research Brief: cardea-s0-foundation

Sources: S0 raw findings (`$PANTHEON_ROOT/scratch/cardea/plan/s0/research-raw.md`, cited as S0 §n), the knowledge-graph, first-run and git-flow research (`$PANTHEON_ROOT/scratch/cardea/plan/s0/research-raw-knowledge.md`, cited as K §n), and the S1 and S2 raw findings where they affect the foundation. Sibling repos are in `$PANTHEON_ROOT/code`. No application code exists in Cardea yet. The direction changed at the first design gate (D8 revised, D9 to D11): this epic is a standalone foundation, so the Pantheon registration findings are kept only in the closing section.

## 1. Summary

The foundation must produce a TypeScript service on port 8752, a command-line first-run path (`init`, `doctor`, `start`, adding receptionists), a receptionist model with structural isolation, per-receptionist config and secrets outside the repo, connector interfaces with standalone implementations, a container, CI and a tag-driven release. The sibling gods mostly use ESM TypeScript, `node:sqlite` with inline migrations and Node 22 or newer (S0 §2). A small built-in property graph in Cardea's own SQLite fits the knowledge need better than either sibling (K Q2, Q3). GitHub branch protection is unavailable on this private repository's plan, so D11 is a convention today (K Q6).

## 2. Key files and surfaces

- `docs/deep-dive/02-decisions-and-open-questions.md`: D8 (standalone, no hosted customers), D9 (standalone first, Pantheon later), D10 (several receptionists, each with its own knowledge), D11 (branching and release).
- `docs/deep-dive/00-preface.md:57-71, 97-98, 153, 183-189`: provenance sources, referral check, dossier "prior history" and feedback loop; these define what the knowledge graph must answer (K §0).
- `docs/deep-dive/01-architecture-and-contracts.md:143-158`: data model keyed by `brand_id`, "Postgres-ready", and global domain reputation shared across brands. Conflicts with D8 and D10 and needs reconciliation (K risks 2, 3).
- Sibling code to mirror for tooling:
  - `rolodex` (`Dockerfile`, `src/lib/store.ts:37-60`, `.github/workflows/ci.yml`, `release.yml`): `node:24-slim` multi-stage build, `USER node`, healthcheck, WAL plus busy timeout, tag-driven release (K Q6).
  - `portunus/.github/workflows/ci.yml`: the standard CI gate, `on: pull_request` to `dev`, `main`.
  - `mnemosyne/.github/workflows/promote.yml`: the promote pattern; PRs opened with `GITHUB_TOKEN` do not trigger workflows (K Q6).
- `rolodex/src/lib/types.ts:4-44`, `src/mcp/server.ts:166-244`: the contact and interaction shapes a later Rolodex connector would map to (K Q2).

## 3. Patterns and conventions

- Gods use ESM TypeScript (`type: module`), `node:sqlite` `DatabaseSync` (mnemosyne uses better-sqlite3), `engines` >=22, zod 3.x, no migration tool. Test runner is split between vitest and node:test. No god uses ESLint or Prettier; only janus-shell uses Biome (S0 §2).
- Container conventions: non-root user, read-only root and tmpfs `/tmp`, named data volume, listen on `0.0.0.0` inside the container, healthcheck via `node -e fetch(...)`, `cap_drop ALL`.
- Health path is unversioned `/health`; port comes from an env var (`CARDEA_PORT`).
- Rolodex scoping template: every operation requires a scope set (`rolodex/src/serve/contract.ts`), a model for a store API that cannot omit the scope (S0 §6).
- First-run patterns from well-regarded self-hosted tools (K Q5, from memory): one command to start, an interactive but idempotent `init` that can be re-run, a seeded example, a `doctor` command that exits non-zero on blocking failures and prints next steps, and a Dockerfile plus compose with a data volume.

## 4. Constraints

- Operator: GitHub release at 0.1.0, BDD, standalone first, nothing personal in git, 8752 never public, feature branch to `dev` by PR, `dev` to `main` per epic with the full suite, then a tag and release. Nothing agent-made outside `$PANTHEON_ROOT`.
- `node:sqlite` is Stability 1.2 (release candidate) from Node v24.15.0; on Node 22 it is still 1.1. The class is renamed in Node 28 nightlies (DEP0210), so isolate it behind one adapter (K Q3). Declare `engines` `>=24.15`.
- Local checks on Node 24.18.1 / SQLite 3.53.1: FTS5 (including `trigram` and `porter unicode61`), JSON functions and recursive CTEs are compiled in. Rolodex's note that FTS5 is missing applies to Node 22.12 only (K Q3).
- SQLite `foreign_keys` is off by default per connection and must be enabled; WAL plus `busy_timeout` as Rolodex does.
- The Cal.com signature covers the raw body only, so the HTTP layer needs a raw-body path before S1 (S1 §1.1, §1.3).
- Edge allowlisting is an exact-match concern of the Pantheon edge and the D5 proxy, not of this epic; it returns at S2 (B1 in the design discussion).

## 5. Findings added for the new direction

### Knowledge graph (K Q1 to Q4)

- Principle: a fact store with a visibility label (`public` or `internal`) on every node, edge and property. The visitor-facing agent never queries the graph; a separate public projection (only `public` nodes of kind brand, offer, FAQ, policy, operator profile) feeds its prompt. Everything else is read by deterministic pipeline code.
- Minimum node kinds: person, organization, domain, offer, faq, policy, interaction, meeting, verdict, disposition, referral_claim, brand, operator_profile, note. `kind` is free text with a validator registered in code, so new kinds need no schema change. Edges include `works_at`, `has_domain`, `relates_to_operator` (with a validity window, mirroring the Rolodex relationship tags), `referred_by`, `attended`, `about`, `offers`, `governed_by`, `same_as`.
- Strict relational tables stay for sessions, tokens and the domain ledger; the graph holds soft knowledge. Putting transactional state in a generic JSON graph is the common mistake.
- Storage: `nodes`, `node_keys` (exact lookup by email or domain), `edges` with `valid_from` and `valid_to`, and FTS5 for text. Composite foreign keys can make cross-receptionist edges impossible in a shared database; a per-receptionist file makes them impossible by construction. At hundreds to low thousands of nodes a recursive CTE with `UNION` and a depth cap is sub-millisecond; no graph database and no vectors are warranted. sqlite-vec is pre-1.0 with a per-platform native binary and needs an embedding call, so it is deferred.
- Ingest by value and cost to the user: manual setup (brand, offers, FAQs, policy defaults) is the minimum; then allow and block seeds; CSV or vCard import with a non-privileged default relation so an import cannot fast-track a stranger; Google Contacts, past calendar events and sent-mail aggregates later; and Cardea's own outcomes, which compound with no effort. An empty graph is valid: every sender is unknown and defaults to hold.
- Rolodex (MIT, single-user Electron app, no organisation or domain entities, UI-oriented loopback HTTP) and Mnemosyne (`private: true`, needs Qdrant and an external Python tool, code and docs impact graph) cannot be embedded. In a later Pantheon mode they are mirrors behind connector interfaces, with one Mnemosyne scope per receptionist.
- Risks: a visibility leak (test with injection fixtures; keep the projection a separate code path), poisoned imports, scraped text stored as notes (mark untrusted, never place in prompts as instructions), third-party personal data needing retention and deletion by person.

### Receptionist isolation (K Q5)

- Option A, one database with `receptionist_id` on every row: one backup, simple cross-receptionist views, `receptionist add` is an INSERT. Isolation is query discipline; deletion is hard to prove; one heavy import blocks all writes.
- Option B, one SQLite file per receptionist plus a small registry: isolation by construction, deletion is removing a directory, per-receptionist backup is a file copy or `VACUUM INTO`, no cross-receptionist lock contention. Cost is N connections and N migration runs (fine at six) and routing via the registry.
- Recommendation in the research: B, with `receptionist_id` still stored on rows for export. If A is chosen, composite foreign keys, a scoped repository and two-receptionist leak tests (including FTS and recursive CTEs) are mandatory.

### First-run path (K Q5)

- Recommended: `npm ci && npm run build`, `cardea init` (interactive, with non-interactive flags and `--example`), `cardea doctor`, `cardea start`; `cardea receptionist add` for more. `doctor` checks Node version, FTS5 through `pragma_compile_options`, `foreign_keys`, a writable home outside any git repo, port free, secret-file modes, LLM key present or "deterministic only", calendar connector present or "links only". Secrets come from environment or files outside the repo, never plaintext in the graph, files mode 0600.
- Minimum for a useful first receptionist: brand and operator profile, a few offers or FAQs, policy defaults and one calendar target. The foundation can ask for less (name, brand, blurb) because the rest needs the graph.

### Git flow, CI and release (K Q6)

- `gh api` on this repository: private, personal account, default branch `main`, `dev` exists, neither branch protected. Branch protection and rulesets return 403 "Upgrade to GitHub Pro or make this repository public". Options: upgrade, make the repository public (protection is then free), or convention plus a local `pre-push` hook plus a workflow that detects direct pushes after the fact.
- When protection is available: require a pull request, require the stable `ci` check, block force pushes and deletions, zero required approvals for a solo maintainer (GitHub does not let an author approve their own PR), and optionally restrict `v*` tags.
- `ci.yml`: `on: pull_request` to `dev` and `main` plus `workflow_dispatch`, Node 24.x, `npm ci`, lint, typecheck, build, test; stable job name; `permissions: contents: read`; concurrency group. One job satisfies both "PR to dev" and "dev to main" gates.
- `release.yml`: on `v*` tags; a tag filter cannot restrict to `main`, so check the commit is an ancestor of `origin/main` (full fetch) and the tag equals `v` plus the `package.json` version; rerun the suite; `gh release create --generate-notes --verify-tag` with `contents: write`. Rolodex's lesson: create the release once before any parallel jobs.
- Promotion workflows that open the `dev` to `main` PR with `GITHUB_TOKEN` will not trigger CI on that PR; D11 makes promotion manual per epic, so no automation is proposed.

## 6. Risks

High:
- D11 cannot be enforced server-side on the current plan (K risk 1).
- Visibility leak from a mixed-visibility graph if the visitor-facing agent reads it directly (K risk 5).
- Cross-receptionist leakage in a shared database (K risk 6).

Medium:
- `01-architecture-and-contracts.md` still says `brand_id`, "Postgres-ready" and shared domain reputation across brands; the design discussion's F7 story reconciles it (K risks 2, 3).
- `node:sqlite` moving; engines range versus the tested range (K risk 4).
- Imported contacts can be poisoned; scraped text is untrusted data (K risks 7, 8).
- OAuth scope creep for later imports; the first run must work without any of it (K risk 10).

Low:
- Heimdall CI is billing-blocked; whether Cardea's Actions minutes are available is unverified. The local `scripts/verify` is the gate of record.
- `hive.config.yaml` says build and test commands live in README or KICKOFF, which do not exist yet; this epic adds them. `CONTEXT.md` needs source paths once code lands.
- Unverified: the exact `node:sqlite` stability label on 24.18.1 docs, the GitHub plan name, and the first-run comparisons (from memory).

## 7. Open questions

1. Where the knowledge graph lands: a slice in this epic or its own epic next (recommended).
2. One SQLite file per receptionist (recommended) or one database.
3. Confirm the stack: Node `>=24.15` with `node:sqlite`, Fastify 5, Biome, vitest.
4. How D11 is enforced: convention plus a guard check, upgrade, or make the repository public.
5. Later: how public routes name a receptionist (against D5 and R2.1); the third public path for Google Calendar watch; where self-hosting lands; how shared signals work without cross-receptionist reads; retention and deletion by person.

## 8. Recommendation (writer's synthesis)

Follow the rolodex pattern for container and CI and the Pantheon-wide pattern for the language and test stack: ESM TypeScript, `node:sqlite` behind an adapter, numbered SQL migrations tracked in `schema_migrations`, zod config, Fastify 5, `tsc` to `dist`. Give each receptionist its own SQLite file under an instance home outside the repo, with a small registry database. Keep the knowledge graph as its own epic planned next, with the foundation delivering the store, the `KnowledgeStore` interface and the visibility rule. The design discussion develops these.

## Deferred with the Pantheon tie-in (D9)

These findings are kept for the later Pantheon epic. None applies to this epic.

- Registration: the documented `gods.yaml` entry (nested, relative health path) does not match real entries (flat, full-URL `health_endpoint`, `working_branch: dev`, `human_merge: false`). `containerized: true` is test-pinned to `compose_services` (`lib/compose-services.test.ts`); echo omits both for an opt-in profile. `health_endpoint` is read by `bin/lib/smoke-spec.mjs:31`, `bin/pantheon-redeploy:218-231`, `lib/gods-adapter.ts:158` and `core/api/plugin-health.ts`. Port 8752 is free in `docs/PORTS.md`. Compose networks: core-api is on several, Heimdall and the edge on default only. `multica_project: null` at phase `building` makes the reconciler create a project.
- Caller registry: `config/pantheon-callers.yaml` has no Cardea entry; writes to other gods go through core-api facades (`POST /api/contacts/<op>`, `/api/memory/*`, `/api/secrets/inject`); contacts writes are 403 for `god` and `service` callers (`core/tenants/client-contacts.ts:119-142`); the Consus decisions caller is unverified. Real selectors use `provider=`, `project=`, `env=`, not `god:cardea`.
- Heimdall is a lane router: `POST /route` accepts only planning, build and review in code; it makes no completion call (GigRadar's `heimdall-router.ts` is the only precedent).
- Edge: exact-match allowlist on `"$request_method $uri"`; Funnel ports were all taken as of 2026-10-11; Google Calendar watch needs a third public path.
- "Tenant" in Pantheon means a Multica workspace or client org, which is another reason Cardea does not use the word.

## inconsistency_risk_signals

```yaml
inconsistency_risk_signals:
  - signal: unresolved tension
    where: "docs/deep-dive/01-architecture-and-contracts.md:143-158 vs D8, D10"
    detail: "brand_id keying, 'Postgres-ready' and domain reputation shared across brands vs per-receptionist scoping with no cross-receptionist reads and no hosted-customer concerns."
  - signal: hidden assumption
    where: "docs/deep-dive/01-architecture-and-contracts.md:99-100 vs D5 and PRD R2.1"
    detail: "Parameterized public routes and an exact-match edge allowlist; returns at S2."
  - signal: unresolved tension
    where: "D11 vs GitHub plan"
    detail: "No server-side branch protection on this private repository; D11 is enforced by convention."
  - signal: convention violation
    where: "KICKOFF.md checklist and README vs D9"
    detail: "Pantheon tack-on steps and 'queued to tack into pantheon-v2' remain in README; the checklist is marked deferred."
  - signal: unresolved tension
    where: "hive.config.yaml and teams/cardea-team.yaml"
    detail: "Team config still says 'Postgres-ready' and lint_commands empty; the epic sets both."
```
