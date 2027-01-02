# Cardea — Architecture, Threat Model & Pantheon Contracts

> **How to read this document (updated 2026-12-12).** It was written when Cardea was planned as a Pantheon service. Later decisions change three things. Cardea ships **standalone first** (D9): it runs with no Pantheon services, and the Pantheon gods below (Portunus, Heimdall, Rolodex, Mnemosyne, Consus, Janus, Argus) are the **optional, later Pantheon-mode** connectors behind the same adapter interfaces; standalone Cardea provides each capability itself. Records are scoped by **receptionist**, not by brand (D10): where this document says `brand_id`, read `receptionist_id`, and a brand is only a label on a receptionist. Hosting many customers, with accounts, billing and metering, is a separate wrapper product, not Cardea (D8). The threat model and the trust rules in sections 1 and 2 hold in both modes.

## 1. System Topology & Network Boundary

Cardea is split across a **strict trust boundary** between a thin untrusted public intake edge and the trusted internal Pantheon service:

```mermaid
flowchart LR
    subgraph Public["Untrusted Public Zone"]
        V["Visitor Browser"]
        CAL["Cal.com Webhooks"]
        PROXY["Marketing Site Proxy<br/>or Pantheon Edge (:3014)<br/>(Allowlisted routes only)"]
    end

    subgraph Internal["Trusted Internal Pantheon Network"]
        CARDEA["Cardea Service (:8752)<br/>Intake + OSINT + Policy + Dossier"]
        DB[("SQLite, one file per receptionist<br/>Sessions, Dossiers, Reputation")]
        PORT["Portunus (:7802)<br/>Secrets & OAuth Broker"]
        HEIM["Heimdall (:4870)<br/>LLM Lane Router"]
        ROLO["Rolodex<br/>Contacts SSOT"]
        MNEM["Mnemosyne (:8477)<br/>Memory SSOT"]
        SUADA["Suada / GigRadar<br/>Pipeline Context"]
        CONS["Consus (:8722) / Votum<br/>Human Approvals"]
        JANUS["Janus (:8726)<br/>Operator UI"]
        ARGUS["Argus (:4327/4328)<br/>OTEL Telemetry"]
    end

    V --> PROXY
    CAL --> PROXY
    PROXY -- "POST /public/intake<br/>POST /webhooks/calcom" --> CARDEA
    CARDEA --> DB
    CARDEA --> PORT
    CARDEA --> HEIM
    CARDEA --> ROLO
    CARDEA --> MNEM
    CARDEA --> SUADA
    CARDEA --> CONS
    JANUS --> CARDEA
    CARDEA --> ARGUS
```

### Critical Security Rules
1. **Never expose `:8752` directly to the internet.** Only two narrow public paths cross the edge:
   - `POST /public/v1/intake/*` (rate-limited, Turnstile/honeypot protected, brand-scoped)
   - `POST /webhooks/v1/calcom` (HMAC-SHA256 signature verified before body parsing)
2. **All operator, dossier, policy, and MCP endpoints stay strictly on the internal Pantheon / tailnet network.**
3. **SSRF-safe OSINT fetcher:** The domain/website vetting worker enforces strict egress controls — resolves DNS first, blocks RFC1918 / loopback / link-local / Tailscale (`100.64/10`) / metadata (`169.254.169.254`) ranges, caps redirects (max 3), caps response size (e.g. 512 KB), and enforces a hard timeout (4s per fetch).

---

## 2. Prompt-Injection & Information-Leakage Threat Model

Cardea processes **two untrusted text streams**: (a) what the visitor types into the intake form/chat, and (b) text scraped from the visitor's website. A malicious or clever visitor could type text that tells the model to drop its rules, hand out a VIP slot and name the other people on the calendar.

Cardea neutralizes this structurally rather than relying on prompt wording alone:

| Threat | Structural Defense |
|---|---|
| **Prompt injection in chat / form notes** | The visitor-facing intake agent has **zero tools** and **zero access** to Rolodex, Mnemosyne, Gmail, calendars, or Portunus. It only extracts structured intake fields and asks scripted clarifying questions. |
| **Prompt injection inside scraped website HTML** | OSINT synthesis runs in a dedicated **data-only classification pass** (strict JSON schema output, no tool calls) and its findings are validated against deterministic signals (RDAP age, MX, allow/blocklists) before policy evaluation. |
| **Email spoofing to hijack VIP fast-track** | Public requests matching a VIP/client email in Rolodex never unlock slots or confirm existence in the browser response until the sender proves control of the mailbox via a short-TTL OTP / magic link (or already holds a signed invite token). |
| **Leaking internal dossier / red flags to guest** | Guest-facing responses are rendered exclusively from **allowlisted response templates** (`approved_with_link`, `clarify_questions`, `received_pending_review`, `async_redirect`). Internal dossier fields (`red_flags`, `rolodex_match`, `confidence`, `notes`) are never passed into guest-facing templates or guest calendar descriptions. |
| **Booking link sharing / scraping** | Approved guests receive a **single-use, short-TTL Cal.com booking link** (or server-created booking). Raw Cal.com event slugs are hidden/unlisted and never rendered in public HTML. |
| **Client-only inbox exposure** | Each brand explicitly separates `outreach_identity` (public intake & discovery invites) from `protected_client_identity` (never referenced by public intake or unvetted flows). |

---

## 3. Pantheon L2 Service Contract

This section applies to Pantheon mode only, a later optional tie-in (D9). Standalone Cardea serves `GET /health` and its own operator API (`docs/control-surfaces.md`) without any Pantheon registration. Per `pantheon-v2/docs/PANTHEON-CONTRACTS.md`:

### Proposed `pantheon.gods.yaml` Entry
```yaml
  - name: cardea
    repo: mdostal/cardea
    local: cardea
    role: "Pre-booking receptionist & calendar gatekeeper — vets inbound meeting requests, mints single-use slots, and attaches internal pre-call dossiers."
    phase: spec
    service:
      id: cardea
      type: service
      transport: http
      port: 8752                 # env: CARDEA_PORT (proposed; confirm in PORTS.md at S0)
      health_endpoint: /health
      api_version: v1
      capabilities:
        - intake.prebooking
        - vetting.osint
        - dossier.precall
        - calendar.gatekeeper
```

### Health & Internal HTTP API (v1)

| Endpoint | Network | Purpose |
|---|---|---|
| `GET /health` | Internal | L2 health check: `{"status":"ok","service":"cardea","version":"0.1.0"}` |
| `POST /public/v1/intake/sessions` | Edge-allowlisted | Start a brand-scoped intake session (form or chat) |
| `POST /public/v1/intake/sessions/:id/messages` | Edge-allowlisted | Submit form fields or chat turn; returns next question, confirmation, redirect, or single-use booking URL |
| `POST /public/v1/intake/sessions/:id/verify` | Edge-allowlisted | Verify email OTP for VIP/client fast-track unlock |
| `POST /webhooks/v1/calcom` | Edge-allowlisted | Cal.com HMAC-verified webhook receiver (Retrofit Shield + booking confirmation sync) |
| `GET /api/v1/requests` | Internal (Janus) | List pending, clarified, approved, and declined requests with filters |
| `GET /api/v1/requests/:id/dossier` | Internal (Janus) | Fetch complete internal Pre-Call Dossier |
| `POST /api/v1/requests/:id/decide` | Internal (Janus / Consus) | Operator decision (`approve`, `clarify`, `decline`, `block_domain`) |
| `GET /api/v1/meetings/upcoming` | Internal (Janus / Hermes) | Upcoming calendar meetings joined with their internal Pre-Call Dossiers |
| `POST /api/v1/meetings/:id/disposition` | Internal (Janus / Hermes) | Post-call outcome write-back (`qualified_buyer`, `partner`, `recruiter`, `cold_pitch`, `no_show`) |
| `POST /api/v1/tokens/invite` | Internal (Janus / Suada / GigRadar) | Mint a signed personal fast-track invite link for a known contact (bypasses cold vetting) |
| `GET/PUT /api/v1/brands/:brandId/policy` | Internal (Janus / Vesta) | Read/update brand policy rules, booking tiers, allow/blocklists, and rollout mode (`shadow` / `hold` / `active`) |

### Outbound Pantheon Webhooks (HTTP, L2 Event Envelope)
- `cardea.request.received` — new public intake submitted
- `cardea.dossier.ready` — OSINT & provenance dossier completed (for both gated intake and Retrofit Shield bookings)
- `cardea.decision.needed` — pushed to **Consus** / **Votum** when verdict is `HOLD_FOR_REVIEW`
- `cardea.booking.confirmed` — vetted booking placed on calendar (triggers Rolodex touchpoint & Mnemosyne note)
- `cardea.booking.warning` — Retrofit Shield detected an unvetted/cold-vendor booking that bypassed the front desk

### MCP Tool Surface (for Hermes / Agents)
- `cardea_list_upcoming_dossiers(window_hours)` — inspect upcoming calls with full internal briefings
- `cardea_vet_request(email, name, company_url, note, brand_id)` — run provenance + OSINT vetting on demand (useful for manual email requests!)
- `cardea_mint_vip_link(email, name, tier, brand_id, ttl_hours)` — generate a clean single-use fast-track link for a warm intro or active client
- `cardea_record_disposition(meeting_id, outcome, notes)` — log post-call outcome and update reputation/Rolodex

---

## 4. Adapters

Every outside capability sits behind an adapter: interchangeable implementations of one capability, chosen in the setup wizard and changed in settings (D16, D17). The capability ids, the descriptor, the scope and its secrets, the key grammar and the limits are in [`docs/adapters.md`](../adapters.md), the contract for adapter authors. Adapters are compiled into the build from one static list; there is no dynamic loading, and an adapter is trusted in-process code. The calendar and email adapters below are the planned first implementations of the `calendar` and `email` capabilities; in standalone mode their credentials are stored per receptionist by the `secrets` adapter, and in Pantheon mode they may come from Portunus.

### Calendar & email adapters (planned)

Cardea isolates external booking tools behind clean provider interfaces so Cal.com is the default without lock-in:

1. **Cal.com Adapter (`CalcomProvider`):**
   - Uses Cal.com API v2 (key stored by the receptionist's `secrets` adapter; Portunus under `god:cardea` in Pantheon mode).
   - Supports **single-use booking links** (`privateLinks` / `maxUsageCount: 1` + expiry) per event type (`15m-screen`, `30m-discovery`, `client`, `vip`), pre-populating guest name/email/notes where supported.
   - Verifies incoming webhooks (`BOOKING_CREATED`, `BOOKING_RESCHEDULED`, `BOOKING_CANCELLED`) with constant-time HMAC-SHA256 verification.
   - Marks public event types as unlisted/hidden once Slice S2 goes live so strangers cannot bypass Cardea via direct Cal.com URLs.
2. **Google Calendar Adapter (`GoogleCalendarProvider`):**
   - Read-only watch on the operator's calendars for Retrofit Shield coverage (catches direct invites that never touched Cal.com).
   - Optional write access **strictly scoped to a private host-only companion calendar** (`Cardea Briefings`) to place internal Pre-Call Dossiers beside meetings with zero guest attendees.
3. **Email Adapter (`EmailProvider` — Resend / SMTP / Gmail read-only):**
   - Sends OTP codes, approved single-use booking links, clarifying questions, and polite async redirects from the brand's configured **outreach/front-desk sender** (never the protected client-only address).
   - Optional read-only Gmail metadata search (`from:` / `to:` domain match count + last interaction timestamp) for Stage 2 provenance — fetches headers/subjects only, never bulk-dumps mailbox bodies.

---

## 5. Core Data Model (SQLite)

Cardea stores data in SQLite: a registry `instance.db` for the install and one `cardea.db` per receptionist, which no other receptionist opens (D10; the store layout is in the README, "Store and migrations"). The tables below are the planned intake model; each lives in the receptionist's own file, so `brand_id` columns become the receptionist scope and `brands` becomes the receptionist's profile.

- **`brands`** — `id`, `slug`, `display_name`, `rollout_mode` (`shadow` | `hold` | `active`), `outreach_sender`, `calendar_config_json`, `policy_json`
- **`intake_sessions`** — `id`, `brand_id`, `channel` (`widget` | `chat` | `email` | `webhook`), `state` (`collecting` | `verifying` | `vetting` | `clarifying` | `held` | `approved` | `declined` | `booked`), `requester_email`, `requester_name`, `company_url`, `stated_goal`, `referral_claimed`, `utm_json`, `transcript_json`, `created_at`, `updated_at`
- **`dossiers`** — `id`, `session_id`, `external_booking_id`, `provenance_json` (Rolodex/Suada/GigRadar/Mnemosyne/Mail hits), `osint_json` (RDAP age, DNS/MX, scraped summary, red flags), `classification`, `confidence`, `recommended_verdict`, `summary_markdown`, `prep_questions_json`, `exit_script`, `created_at`
- **`single_use_tokens`** — `id`, `token_hash`, `brand_id`, `tier`, `recipient_email`, `calcom_private_link`, `expires_at`, `used_at`, `issued_by` (`policy` | `operator` | `mcp`)
- **`domain_reputation`** — `domain`, `brand_id`, `status` (`trusted` | `neutral` | `watch` | `blocked`), `rdap_created_at`, `last_osint_at`, `osint_cache_json`, `reason`, `updated_at`
- **`audit_log`** — append-only record of every state transition, policy rule fired, Heimdall model lane used, operator click, and outbound email sent (with full secret/PII hygiene).

---

## 6. Receptionist Isolation

One install runs several receptionists (D10), for example one per brand or use:
- Every session, dossier, policy, allowlist/blocklist override, booking link, memory entry and secret belongs to a single receptionist and lives in its own store. A brand (an advisory practice, a SaaS product, a studio) is a label on a receptionist; two receptionists may share a brand and stay separate.
- Domain reputation is not shared: each receptionist keeps its own `domain_reputation` ledger and never reads another's. A shared, install-wide list (for example known disposable-email domains) would be an operator setting copied into each receptionist, not a cross-receptionist read.
