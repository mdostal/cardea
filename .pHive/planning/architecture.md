# Architecture: Cardea v1

The canonical design is `docs/deep-dive/01-architecture-and-contracts.md` (topology, threat model, API, webhooks, MCP tools, adapters, data model). This file records the choices that planning needs on top of it, and which are settled.

## Settled (from the deep-dive and D1–D11)

| Area | Choice | Alternatives considered | Why |
|---|---|---|---|
| Service shape | One TypeScript HTTP service, internal port 8752, `api_version v1` | Split public edge and core into two services | One deployable for a solo operator; the boundary is enforced by listeners, routes and the zero-tool intake agent |
| Public surface | Only `/public/v1/intake/*` and `/webhooks/v1/calcom` cross the edge | Serving the chat UI from the Pantheon edge | D5: the marketing site renders the chat and proxies turns |
| Store | SQLite, one file per receptionist plus a registry (recommended, S0 decision A2) | One database; Postgres | Zero-ops for a standalone install; isolation by construction; hosting many customers is a separate product (D8) |
| Policy | Deterministic rules first, LLM classification only when unsettled | LLM-first | Cheaper, testable, and injection cannot move a rule |
| Booking | Cal.com API v2 private single-use links | Server-side slot proxy and booking | D6: least UI to maintain; the proxy stays optional later |
| Briefing delivery | Companion calendar and operator email, per receptionist | One of the two | D4: instant lookup plus guaranteed delivery |
| Rollout | `shadow`, then `hold`, then per-rule `active` | Active from the start | D3: prove verdicts on real traffic first |
| Modes | Connector layer; standalone implementations first, Pantheon implementations later | Pantheon-only | D9: OSS and standalone first; Pantheon is an optional later tie-in |

## Standalone foundation (D8 revised, D9, D10, D11)

- **Receptionist, not tenant.** The unit of scoping is the receptionist (D10): its own persona, policy, calendars, sender identities, records and knowledge graph. A brand is what a receptionist represents; several receptionists may share one. There are no accounts, tenants, billing or usage metering in this repository; a separate wrapper product may add them later (D8).
- **Isolation by file.** Recommended layout: an instance home outside the repo holding a small registry database (`instance.db`) and, per receptionist, a directory with its own SQLite file, seed config and secrets file. A store handle is obtained by receptionist id and can open only that file, so cross-receptionist reads are impossible by construction. Alternative: one database with `receptionist_id` on every row, composite foreign keys and a scoped repository. Open decision A2 in the S0 design discussion.
- **Standalone first.** Connector interfaces keep one standalone implementation each, real or a deterministic fake. Pantheon implementations (Rolodex, Mnemosyne, Consus, Portunus, Heimdall, Argus) are a later, separate epic behind the same interfaces (D9).
- **Knowledge.** Each receptionist's knowledge graph lives in its own database file, with a `public` or `internal` visibility on every entry. The visitor-facing agent never queries it; it receives only a public projection. S0 delivers the `KnowledgeStore` interface, the visibility type and the leak-test pattern; the graph itself is recommended as the next epic, before Retrofit Shield (open decision A1).
- **Background work.** A `jobs` table in each receptionist's database (claim, retry, lock expiry) serves calendar watch renewal and delivery retries. The worker runs when the first slice needs it.
- **Process.** Feature branch to `dev` by pull request, tested locally with `scripts/verify` and gated by the Pantheon gate before the review closer merges it (D43, D44; no GitHub Actions); `dev` to `main` per epic with the full suite; then a tag and GitHub release (D11).

## Components

1. **HTTP layer**: two listeners, each its own instance. Public (off by default; rate limit, bot check, receptionist scope, template-only responses) and internal (operator API, MCP). **CLI**: `init`, `doctor`, `start`, `receptionist add|list|remove|backup`.
2. **Intake**: normalizes widget, chat, webhook and email input into an intake session; owns the session state machine.
3. **Intake agent**: the visitor-facing model call. No tools, structured output only.
4. **Provenance**: fan-out to connectors with per-source timeouts.
5. **Vetting**: deterministic forensics, RDAP, DNS, the SSRF-safe fetcher, red-flag detector, 24h cache in `domain_reputation`.
6. **Policy**: rules, classifier call, verdict, rollout-mode gate.
7. **Fulfilment**: link minting, Rolodex-only filing, hold notification.
8. **Briefing**: openers, cheatsheet and dossier generation; delivery to calendar and email.
9. **Providers**: `CalcomProvider`, `GoogleCalendarProvider`, `EmailProvider`.
10. **Connectors**: secrets, LLM, contacts, memory, pipeline context, approvals, notifications, telemetry; standalone implementations only until the Pantheon epic.
11. **Store**: registry, per-receptionist handles, migrations, audit log, jobs, knowledge store.
12. **Chat UI**: the front-desk page and embed.

## Open, to settle in S0 (first stories)

1. HTTP framework and runtime version; test runner; linter and formatter (proposed: Node >=24.15, Fastify 5, vitest, Biome; open, S0 decision A3).
2. SQLite driver (proposed: `node:sqlite` behind an adapter) and migration approach (numbered SQL files, `schema_migrations`).
3. Repository layout (`src/`, `test/`, `ui/`, `migrations/`, `scripts/`), which fixes the team config domains.
4. Chat UI stack, and whether the D5 proxy snippet lives here or in the marketing site's repo.
5. Where the knowledge graph lands (S0 or the next epic) and how the standalone contacts and memory connectors read it.
6. How operator notifications are sent in S2 before Janus / Consus (email with signed action links is the default assumption).

## Risks

- **Knowledge is thin at first.** An empty graph means every sender is unknown and defaults to hold. Mitigation: connectors return "source unavailable", S1 delivers value from vetting and email metadata alone, and imports default to a non-privileged relation.
- **Branch protection is unavailable** on this private repository's plan, so D11 is a convention plus a guard check until the repo is public or upgraded.
- **Google Calendar watch channels expire and can miss changes.** Mitigation: renewal job plus periodic reconciliation.
- **Cal.com private-link API behaviour.** Mitigation: a spike in S2 before the minting story; D6 option B is the fallback.
- **Guest leak through a new field.** Mitigation: template allowlists and a payload test as a release gate.
- **Shadow verdicts are wrong.** Mitigation: D3 keeps gating off until the operator has reviewed real dossiers.
