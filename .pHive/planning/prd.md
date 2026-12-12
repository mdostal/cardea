# PRD: Cardea v1 (slices S0–S2)

Requirements for the first three slices. Details and rationale are in `docs/deep-dive/`. Every requirement is also subject to `.pHive/cross-cutting-concerns.yaml`.

## S0: Standalone foundation and first-run path

S0 is a standalone foundation (D8 to D19): someone pulls the repository down, stands up a first receptionist with a simple wizard, changes its settings later, and adds more receptionists. It has no Pantheon, account, billing or metering concerns. The knowledge graph is its own epic, next (D12); S0 delivers the store, the receptionist model, the adapter mechanism, the settings model, the wizard framework and a minimal memory seam with two adapters (R0.8, R0.14 to R0.16). S0 merges to `dev` with no release; `package.json` carries `0.1.0-dev.0` and the first release (0.1.0) follows the graph epic. S0 contains no telephony, voice, calendar or email adapter; their capability names are reserved only. Words: **capability** (a kind of external service or store), **adapter** (one interchangeable implementation of a capability). **Operator listener** (port 8752), **public listener**, knowledge visibility **public** or **private**.

### R0.1 Running service
A TypeScript HTTP service on `CARDEA_PORT` (default 8752) with install, build, lint, typecheck and test commands and a local `scripts/verify` gate. **Value:** something to build on that anyone can run.
- Given the service is started, when `GET /health` is called, then it returns `{"status":"ok","service":"cardea","version":"<semver>"}`.
- Given a fresh checkout, when the documented test command runs, then it passes with no network access.
- Given no `CARDEA_HOST` setting, when the service starts outside a container, then it binds `127.0.0.1`.

### R0.2 Receptionist model and store
A receptionist is a separate unit with its own persona, policy, identities, records and (later) knowledge. Each receptionist has its own SQLite database file under an instance home outside the repo, plus a small registry database. Per-receptionist tables in S0: `profile`, `audit_log`, `schema_migrations`, `settings` (R0.15) and a `meta` row; the registry holds slug, status, path, schema level, a system audit and a service heartbeat only. There is no `jobs` table (moved to S1, which defines it). Each later epic adds its own forward-only migrations. **Value:** one install can run several receptionists that cannot read each other, and deletion and backup are per receptionist.
- Given an empty instance home, when migrations run, then the registry and each receptionist database exist and running them again changes nothing.
- Given two receptionists, when records are read or written through the handle for A, then no record of B is returned or changed, including by id.
- Given a receptionist is removed, when its directory is deleted, then no other receptionist's data changes and the registry no longer lists it.
- Given a migration fails for one receptionist, when the service starts, then that receptionist is reported blocked and the others start.
- Given any state change, when it commits, then an `audit_log` row records it with typed columns only and no secret or message body; creation and removal are also recorded in the registry's system audit (opaque id and timestamp).
- Given a slug that is not `[a-z0-9-]{1,32}` without a leading hyphen, is reserved, or resolves outside `receptionists/` (`../x`, `a/b`, `..`, uppercase, unicode, NUL, symlink), when it enters through the CLI, YAML, a registry read or a route, then it is rejected and no path is built; a slug not in the registry is never turned into a path.
- Given a receptionist file whose `application_id` or `meta` receptionist id does not match, when it is opened, then the open fails.
- Given the default policy, when a receptionist is created, then its rollout mode is `shadow` with unknown-sender automation off and the verdict fallback is `HOLD_FOR_REVIEW`.

### R0.3 First-run path
`cardea init` (the wizard of R0.16: interactive, `--answers` file, flag-driven `--yes`, and `--example`), `cardea doctor` and `cardea start`. **Value:** a new user reaches a running receptionist in a few commands and knows what to do next.
- Given a clean checkout and no instance home, when `init` runs with a receptionist name, a brand name and a one-line description, then it creates the home (mode 0700), the registry, that receptionist, a 256-bit generated operator token in a 0600 file, and prints what it created, the resolved home and the one next command, without printing the token.
- Given `token show`, when the operator confirms, then the token is printed; given `token rotate`, then the old token stops working.
- Given the simplest path (a name, a brand and a one-line description, every other answer accepted as its default), when `init` runs, then a working receptionist exists with the built-in memory adapter and no network, key or account is needed.
- Given a secret, when `init` needs it, then it is read from stdin, a `--*-file` option, a `*_FILE` variable or the environment, never from a flag, and is not echoed.
- Given `init --example`, when it runs, then a demo receptionist for a fake brand exists using only `example.com` data.
- Given an existing home, when `init` runs again, then nothing is overwritten and it says what already exists.
- Given a missing or unsupported requirement (Node below 24.15, home inside this checkout or any git work tree, port in use, loose mode on a secret or database file, orphan registry row or directory), when `doctor` runs, then it names the problem, prints the fix and exits non-zero; absent optional items (no LLM key, no calendar) and a missing FTS5 are notes or warnings, not failures.
- Given Node below 24.15, when `npm ci` or the `cardea` command runs, then it fails at once naming the required version.
- Given an initialized home, when `start` runs, then every healthy receptionist is loaded, `GET /api/v1/status` lists each with its state, and the console prints the URL and one line per receptionist.
- Given a service already running on the same home, when `start` runs again, then it refuses.

### R0.4 More receptionists
`cardea receptionist add` (the same wizard as `init`), `list`, `remove` and `backup`. The service reads the registry per request, so `add` is live without a restart. **Value:** the operator adds a receptionist for another brand or use without touching the first.
- Given a running install, when `receptionist add personal` runs with a brand and description, then a second receptionist exists and the first is unchanged.
- Given two receptionists that share one brand name, when records are written to each, then each sees only its own.
- Given two receptionists with different memory adapters, when either's settings or adapter are changed, then the other's settings, adapter and data are unchanged.
- Given `backup studio`, when it runs (also while the service is running), then a consistent copy (`VACUUM INTO`) of that receptionist's database is written, mode 0600, outside the repo, and no other receptionist's data or `secrets.env` is included; the documentation says it is unencrypted and holds personal data.
- Given `remove studio`, when the typed slug matches and the service is not running, then the registry row is marked `removing`, the handle is closed, the directory is deleted, the row is deleted and a system audit row is written; given the service is running, it refuses. The documentation states this is not secure erase.

### R0.5 Configuration and secrets
Per-receptionist YAML seeds the receptionist once; the database is authoritative afterwards. Secrets are environment variables or 0600 files outside the repo and are never stored in the database; only an adapter of the `llm` capability may fall back from a receptionist's secret to the install-wide file, and `doctor` lists each receptionist that does. The documentation states that 0600 files protect against other local users only and that nothing is encrypted at rest. **Value:** the core stays generic and a reload cannot loosen policy.
- Given no receptionists, when the service starts, then it starts healthy and reports zero receptionists.
- Given a receptionist config with a missing required field, when it loads, then startup fails with a message naming the field.
- Given a config that omits policy fields, when it loads, then the policy is `HOLD_FOR_REVIEW`.
- Given an instance home whose realpath is inside this checkout or any git work tree, or a config value shaped like a token, when it loads, then it is rejected.
- Given a secret or database file readable by group or others, when `start` or `doctor` runs, then it fails (blocking).

### R0.6 Standalone connectors
The `secrets` capability (real adapter `secrets.local`), the `Secret` wrapper, `TemplateReply` and a zero-tool LLM type (a type, no adapter). The adapter mechanism that carries them is R0.14. Contracts for `telephony`, `stt`, `tts`, `calendar` and `email` land with the epic that implements their first adapter; telemetry, notifications and approvals are not capabilities of S0. A Pantheon seam is documentation, not code. **Value:** Cardea works with nothing else installed and later adapters follow the same pattern.
- Given nothing is configured and the network is unreachable, when the service starts, then it starts healthy.
- Given an adapter, when it is created, then it takes a `ReceptionistRef` (id, display name, scoped secret resolver, its own directory) and never the store handle, and a creation or call failure returns `unavailable` instead of throwing.
- Given a secret, when it is logged, serialized or inspected, then it reads `[redacted]`.
- Given the LLM interface, when `completeStructured` is called, then it accepts no tool definitions and no secrets.

### R0.7 Listeners and trust boundary
An operator listener serves `/health`, `/api/v1/status` and the operator API behind a bearer token; an optional public listener is off by default and serves no routes in S0. **Value:** the boundary exists before any public route does.
- Given a request to an operator route other than `/health` without the token, when it arrives, then it is rejected with 401.
- Given `/public/*` or `/webhooks/*`, when requested on the internal listener, then it returns 404; and operator routes return 404 on the public listener.
- Given both listeners configured to one port, when the service starts, then it refuses.
- Given the public module and the visitor-facing module, when their imports are checked, then they cannot reach connectors, the store, `SystemStore` or another receptionist's handle.
- Given a request, when a receptionist is resolved, then it is derived server-side from the route and a credential looked up through the registry, never from a body or client claim, and a webhook or session signature made for A fails against B.
- Given repeated failed authentication, when it is logged, then the token is not in the log; the token is compared in constant time and is not accepted on any visitor-facing route.

### R0.8 Knowledge interface (the `memory` capability)
The `memory` contract has `put`, `get` by key and `public()`, marked unstable until the graph epic. Two adapters implement it: `memory.builtin` (in-memory in S0; the graph epic replaces its body and keeps the id) and `memory.file` (a JSON file in the adapter's own directory). Entries are `public` or `private`, default `private`. `public()` returns a `PublicKnowledgeReader` whose methods return an allowlisted `PublicEntry` shape that cannot carry private data; the visitor-facing path receives only that reader. Public profile fields are display name and blurb only. **Value:** the next epic can build each receptionist's knowledge graph on a boundary that is already tested, and a person can already choose a different memory.
- Given two receptionists with knowledge, when the public projection is requested for A, then only A's `public` entries are returned, with no edges to private entries and no neighbour properties.
- Given an entry with no visibility, when it is written, then it is `private`.
- Given each memory adapter, when the conformance suite runs, then both pass the same tests (default private, no cross-receptionist read, public projection only).
- The graph's schema, FTS5 (a requirement from that epic; a `doctor` warning here), a separate public index or a filter before matching, ingest and deletion by person belong to the graph epic. Syncing or adapting to other memory products is a later adapter.

### R0.9 Logging, audit and personal-data hygiene
One redaction path for logs, errors and audit writes, and a scan of the whole tracked tree. **Value:** nothing personal or secret reaches the repo or the logs.
- Given a logged request with a fake secret and body, when the output is searched, then neither appears.
- Given the repository, when the scan runs over every tracked file, then it finds only placeholder values (emails on `example.com`, `example.org` or `.test`, allowlisted hosts, no host paths, calendar URLs or token prefixes); while the scrub is pending (D15) the `/pantheon/` and `/home/` host-path pattern is excused only for the files in `scripts/scan-allow.txt`; once the scrub slice is done the allowlist is empty and the rule is strict, so a host path anywhere in a tracked file, `.pHive/` and `CLAUDE.md` included, fails the scan.

### R0.10 Container
A Dockerfile and compose file with a data volume, for local container runs and CI, not a deployment. **Value:** the same first-run path works in Docker.
- Given the image, when the container runs, then it is non-root, its health check passes and its data lives on the volume.
- Given the compose file, when it is read, then the port is published on `127.0.0.1` only, one container uses a `/data` volume, and the base image is pinned by digest.

### R0.11 CI, branch rule and release gate (D11, D12, D14)
One CI workflow on pull requests to `dev` and `main`, a guard for the branch rule, a release gate that is tested without releasing, and `scripts/verify` as the gate of record. S0 creates no tag and no GitHub release; the `release.yml` workflow that creates one moves to the graph epic. **Value:** every change is tested before it merges, and the first release is reproducible.
- Given a pull request to `dev` or `main`, when CI runs, then it runs `scripts/verify` (lint, typecheck, build, tests, the scan, `npm audit`, a Docker build, the smoke); the workflow has read-only permissions, every action is pinned by full SHA, and it never uses `pull_request_target`.
- Given the first code pull request, when it is open, then Actions is shown to run on this repository; if it cannot, work stops for the operator.
- Given `scripts/release-gate` and a tag that is not annotated, whose commit is not on `main`, is not the merge commit of a merged PR, has no green `ci` check, does not equal `v` plus the `package.json` version, or carries a `-dev` version, when the gate runs against a test repository, then it fails; given a valid tag it passes. The gate creates nothing.
- Given `npm pack`, when the tarball is listed, then it holds only `dist/`, `package.json`, the lockfile, `LICENSE` and the README.
- Given branch protection is unavailable, when a commit is pushed directly to `dev` or `main`, then a guard check fails and opens an issue (detection only); the documentation says the pre-push hook is bypassable and the interim is an accepted risk until the repository is public (D14).
- Given every PR, when it opens, then its description carries the local `scripts/verify` output.
- Given the version in `package.json`, when S0 is complete, then it is a `-dev` pre-release and `GET /health` reports it.

### R0.12 Open-source readiness gate
The pieces that must exist before the repository's visibility changes or the first release is pulled by anyone else. **Value:** nothing personal or secret goes public.
- Given every branch and tag, when the history scan runs, then it finds no secret or personal data, and author emails are noreply or rewritten.
- Given the repository, when S0 is complete, then an MIT LICENSE and SECURITY.md exist, and `.pHive/` and the Pantheon notes in `CLAUDE.md` ship with host paths and personal data scrubbed (D15).
- Given the history scan script, when it runs, then it covers every branch and tag; running it clean is a gate before the repository goes public, and going public is not part of S0.

### R0.13 Documentation reconciliation (first slice)
Done in the first slices (F0 and F1 of the vertical plan), not at the end. **Value:** the first thing a newcomer reads matches the product.
- Given the docs slice (F1), when it is complete, then README.md, KICKOFF.md, the Pantheon wording in CLAUDE.md, `docs/deep-dive/01` (`brand_id`, "Postgres-ready", shared domain reputation), `docs/deep-dive/03` (hosted multi-tenant read as the wrapper product), `.pHive/CONTEXT.md` (rollout mode per receptionist, "cross the edge"), the project profile and the team config carry no stale Pantheon-first or Postgres statement.
- Given the adapter slice that adds `memory.file`, when it is complete, then `docs/adapters.md` explains how to write an adapter with `memory.file` as the worked example, and the README's first-run section matches the wizard.

### R0.14 Adapter mechanism (D17)
A closed list of capabilities (`secrets`, `memory`, `llm`, `stt`, `tts`, `telephony`, `calendar`, `email`), an adapter descriptor, a registry, a per-receptionist resolver and a conformance harness. Adapters are registered in code; nothing is loaded from disk or the network. **Value:** every external service can be wrapped and swapped the same way, and later epics add adapters without changing the core.
- Given the registry, when it is built, then an adapter whose id does not start with its capability, whose id repeats, that has settings or secrets but no wizard steps, that has no `doctor` check, or that sets `needsStorage` without being first-party, is rejected naming the adapter.
- Given an adapter descriptor, when it is read, then it declares id, capability, settings schema, required secrets, wizard steps, a `doctor` check and a factory that takes a receptionist handle.
- Given `adapters list`, when it runs, then every capability is listed with its adapters, and a capability with none says "not available in this version".
- Given a receptionist and a capability, when the resolver is asked for it, then it returns the adapter named in that receptionist's settings, created once and reused until the settings revision changes; given creation fails, then it returns `unavailable` with a reason.
- Given two receptionists, when each resolves `memory`, then each gets an instance bound to its own receptionist and neither can reach the other's data or secrets.
- Given the import graph, when the boundary tests run, then adapters cannot import the store, settings, HTTP or each other, and the visitor-facing module cannot import the registry, the resolver, adapters or the store.
- Given `memory.builtin` and `memory.file`, when a receptionist's memory adapter is swapped, then the swap takes effect on a running service without a restart and the other adapter's data is left untouched.
- Given an adapter `doctor` check that throws or exceeds five seconds, when `doctor` runs, then it reports a warning for that adapter and the run completes; no adapter check uses the network unless `doctor --online` is given.

### R0.15 Settings model (D16, D18, D19)
Each receptionist's settings record its type (`incoming-calls`, `full`, `internal-call-centre`), capability level (`basic`, `responding`), response rules (`may_respond`, default false) and, for each capability, the adapter and its settings or `null`. They live in the receptionist's own database, are validated on every write, are audited, and can be changed after setup from the CLI. **Value:** a person can choose and change what a receptionist uses, and the model already says what a basic, a full and an internal receptionist are.
- Given a new receptionist, when it is created, then its type, level and response rules are set from the chosen type, `may_respond` is false, `memory` is `memory.builtin` and every other capability is `null`.
- Given `settings set` with an unknown key, an adapter that does not belong to the capability, or settings the adapter's schema rejects, when it runs, then it fails naming the problem and nothing changes.
- Given a settings change, when it commits, then one `audit_log` row records the key and the new adapter id or level and no setting value or secret.
- Given a change from the CLI, when the service is running, then the next request for that receptionist sees it.
- Given a receptionist of type `internal-call-centre`, when it is created, then the wizard requires a memory adapter choice and its settings can name an adapter other than the built-in.
- Given a type that requires a capability with no adapter in this version, when `doctor` runs, then it lists a note, and `start` is not blocked.
- Given stored settings that name an adapter this version does not know, when the service starts, then that receptionist is reported blocked and the others start.
- Given `settings show`, when it runs, then it prints every setting and the adapter per capability and no secret value.

### R0.16 Wizard framework (D16)
One setup flow assembled from core steps and the steps each chosen adapter contributes, with an interactive front end and a scripted one, used by `init`, `receptionist add` and `settings wizard`. **Value:** setup stays simple as capabilities grow, and a later UI can render the same plan.
- Given the wizard, when it builds its plan, then it asks identity, type, one adapter choice for each capability the type asks about that has an adapter, each chosen adapter's own steps, a review and a verify, in that order.
- Given a capability with no adapter in this version, when the plan is built, then it is shown as unavailable and skipped, not asked.
- Given an adapter step with a `secret` field, when it is answered, then the value is read without echo, stored through the `secrets` adapter, and appears in no settings row, answers file, log or audit row.
- Given `--answers <file>` or `--yes`, when the wizard runs, then it asks nothing on a terminal and the same validation applies as in interactive mode.
- Given a failure during apply, when the wizard stops, then nothing it created remains and the message names the step.
- Given `settings wizard <slug> memory`, when it runs, then only the memory steps run, the receptionist's other settings are unchanged, and the result is audited.
- Given the answers for the simplest path, when the wizard is run by a test with scripted input, then it finishes and a following `doctor` and `start` succeed.

### Deferred: Pantheon tie-in (D9)
Not part of S0 or v1. Also deferred beyond S0: adapters for telephony (phone number providers), speech-to-text, text-to-speech, LLM providers, calendar and email, and the real knowledge graph behind `memory.builtin`. Recorded for the later Pantheon epic: entry in `pantheon.gods.yaml`, port reservation in `PORTS.md`, a compose profile and caller-registry entry, Portunus secrets through core-api, Heimdall lane selection, and Pantheon adapters for memory, contacts, approvals and notifications behind the S0 mechanism. These live in `pantheon-v2` and need the operator's go-ahead there.

## S1: Retrofit Shield and briefing sync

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
- BDD specs per requirement; injection, leak and isolation tests are release gates. Every change reaches `dev` by a pull request tested locally and in CI; epics merge `dev` to `main` with the full suite and a release (D11).
