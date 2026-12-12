# PRD: Cardea v1 (slices S0–S2)

Requirements for the first three slices. Details and rationale are in `docs/deep-dive/`. Every requirement is also subject to `.pHive/cross-cutting-concerns.yaml`.

## S0: Tack-on and provisioning

### R0.1 Running service
A TypeScript HTTP service on `CARDEA_PORT` (default 8752) with install, test, typecheck and lint commands. **Value:** something to build on and deploy.
- Given the service is started, when `GET /health` is called, then it returns `{"status":"ok","service":"cardea","version":"<semver>"}`.
- Given a fresh checkout, when the documented test command runs, then it passes with no network access.

### R0.2 Store and data model
SQLite store with migrations for `tenants`, `brands`, `intake_sessions`, `dossiers`, `single_use_tokens`, `domain_reputation`, `audit_log` and `usage_events`. **Value:** one schema that all slices share, ready for multi-tenant hosting.
- Given an empty database, when migrations run, then all tables exist and running them again changes nothing.
- Given two brands, when records are queried through the store for brand A, then no record of brand B is returned.
- Given any state transition, when it commits, then an `audit_log` row records it without secrets or message bodies.

### R0.3 Brand configuration
Per-brand runtime config (rollout mode, outreach identity, protected identity, calendar ids, delivery options, policy) loaded from outside the repo. **Value:** the core stays generic.
- Given no brand config, when the service starts, then it starts healthy and reports zero brands.
- Given a brand config with a missing required field, when it loads, then startup fails with a message naming the field.
- Given the repository, when it is searched, then it contains only placeholder values.

### R0.4 Connector interfaces
Interfaces for secrets, LLM, contacts, memory, pipeline context, approvals and notifications, each with a selectable standalone or Pantheon implementation. **Value:** Cardea works without Pantheon.
- Given standalone mode, when the service starts with no Pantheon services reachable, then it starts healthy.
- Given Pantheon mode, when a secret is needed, then it is fetched from Portunus under tag `god:cardea` and never logged.

### R0.5 Pantheon registration
`cardea` entry in `pantheon.gods.yaml`, port reserved in `PORTS.md`, compose profile `cardea` on the internal network, Portunus secret tags, Heimdall lane config. **Value:** the service runs with its siblings. This work is in the `pantheon-v2` repository and needs the operator's go-ahead there.
- Given the compose profile is enabled, when the stack starts, then `cardea` is healthy and reachable only on the internal network.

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
`POST /public/v1/intake/sessions`, `.../messages`, `.../verify`, brand-scoped, rate-limited, bot-protected. **Value:** a narrow, safe public surface.
- Given a valid brand, when a session starts, then a session id and the first prompt are returned.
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
- Given mode `active` and a rule not enabled for the brand, when it would fire, then the session is held.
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

- Tenant and brand scoping on every table, query and route; usage events for LLM calls, emails and (later) voice minutes.
- Secrets never enter LLM context or logs.
- Telemetry: intake latency, vetting duration, verdict counts, delivery failures (Argus in Pantheon mode).
- BDD specs per requirement; injection, leak and isolation tests are release gates.
