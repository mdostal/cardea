# Architecture: Cardea v1

The canonical design is `docs/deep-dive/01-architecture-and-contracts.md` (topology, threat model, API, webhooks, MCP tools, adapters, data model). This file records the choices that planning needs on top of it, and which are settled.

## Settled (from the deep-dive and D1–D8)

| Area | Choice | Alternatives considered | Why |
|---|---|---|---|
| Service shape | One TypeScript HTTP service, internal port 8752, `api_version v1` | Split public edge and core into two services | One deployable for a solo operator; the boundary is enforced by listeners, routes and the zero-tool intake agent |
| Public surface | Only `/public/v1/intake/*` and `/webhooks/v1/calcom` cross the edge | Serving the chat UI from the Pantheon edge | D5: the marketing site renders the chat and proxies turns |
| Store | SQLite v1 with a Postgres-ready schema | Postgres from the start | Zero-ops for standalone and single operator; D8 hosting can move to Postgres |
| Policy | Deterministic rules first, LLM classification only when unsettled | LLM-first | Cheaper, testable, and injection cannot move a rule |
| Booking | Cal.com API v2 private single-use links | Server-side slot proxy and booking | D6: least UI to maintain; the proxy stays optional later |
| Briefing delivery | Companion calendar and operator email, per brand | One of the two | D4: instant lookup plus guaranteed delivery |
| Rollout | `shadow`, then `hold`, then per-rule `active` | Active from the start | D3: prove verdicts on real traffic first |
| Modes | Connector layer with standalone and Pantheon implementations | Pantheon-only | OSS goal; Pantheon is optional |

## Added at kickoff (D8)

- **Tenant boundary.** A `tenants` table sits above `brands`; every brand has a `tenant_id`. The single-operator deployment has one tenant. Queries go through a store API that requires a brand (and so a tenant) scope.
- **Usage metering.** A `usage_events` table (`tenant_id`, `brand_id`, `kind`, `quantity`, `unit`, `occurred_at`, `ref`) is written for each LLM call, outbound email and, later, voice minute and phone number. Billing reads it later; nothing bills in v1.
- **Hosted from day one.** The service is stateless apart from the database, so it can run as a compose service now and scale out later. Background work (calendar watch renewal, delivery retries) uses a job table in the same database, not in-process timers alone.

## Components

1. **HTTP layer**: two route groups with separate middleware. Public (rate limit, bot check, brand scope, template-only responses) and internal (operator API, MCP).
2. **Intake**: normalizes widget, chat, webhook and email input into an intake session; owns the session state machine.
3. **Intake agent**: the visitor-facing model call. No tools, structured output only.
4. **Provenance**: fan-out to connectors with per-source timeouts.
5. **Vetting**: deterministic forensics, RDAP, DNS, the SSRF-safe fetcher, red-flag detector, 24h cache in `domain_reputation`.
6. **Policy**: rules, classifier call, verdict, rollout-mode gate.
7. **Fulfilment**: link minting, Rolodex-only filing, hold notification.
8. **Briefing**: openers, cheatsheet and dossier generation; delivery to calendar and email.
9. **Providers**: `CalcomProvider`, `GoogleCalendarProvider`, `EmailProvider`.
10. **Connectors**: secrets, LLM, contacts, memory, pipeline context, approvals, notifications, telemetry.
11. **Store**: migrations, scoped queries, audit log, usage events, jobs.
12. **Chat UI**: the front-desk page and embed.

## Open, to settle in S0 (first stories)

1. HTTP framework and runtime version; test runner; linter and formatter (recommended for TypeScript: ESLint + Prettier, or Biome).
2. SQLite driver and migration approach.
3. Repository layout (`src/`, `test/`, `ui/`, `migrations/`), which fixes the team config domains.
4. Chat UI stack, and whether the D5 proxy snippet lives here or in the marketing site's repo.
5. Which sibling read APIs exist today (Rolodex, Suada, GigRadar, Mnemosyne, Consus), and the stub behaviour for those that do not.
6. How operator notifications are sent in S2 before Janus / Consus (email with signed action links is the default assumption).

## Risks

- **Sibling APIs may not be ready.** Mitigation: connectors with a "source unavailable" result; S1 delivers value from vetting and email metadata alone.
- **Google Calendar watch channels expire and can miss changes.** Mitigation: renewal job plus periodic reconciliation.
- **Cal.com private-link API behaviour.** Mitigation: a spike in S2 before the minting story; D6 option B is the fallback.
- **Guest leak through a new field.** Mitigation: template allowlists and a payload test as a release gate.
- **Shadow verdicts are wrong.** Mitigation: D3 keeps gating off until the operator has reviewed real dossiers.
