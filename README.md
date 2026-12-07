# Cardea, the pre-booking receptionist god

Cardea is the Roman goddess of the threshold and the hinge (*cardo*), entrusted by Janus with the power to open what is shut and shut what is open — admitting welcome guests while keeping pests outside the door.

In Pantheon, **Cardea** is the front desk that stands in front of your calendar. She vets inbound meeting requests *before* they claim a slot, fast-tracks known clients and warm referrals, politely deflects cold sales pitches and unqualified vendor calls, and attaches an internal-only **Pre-Call Dossier** to every meeting that reaches your calendar so you never walk into a call blind.

> **Working name**, chosen 2026-12-07. Rename freely before anything ships.

## The problem she solves

Public booking links (`cal.com/...`, Calendly, embedded site widgets) have an asymmetric cost problem:

1. **Zero-cost calendar hijacking.** Cold BDRs, ghostwriting agencies, and white-label partner recruiters grab 30-minute blocks with a 3-word note like `"Partnerships discovery call"` and zero prior relationship.
2. **Walking in blind.** When a meeting lands on the calendar, the organizer invite carries no provenance: *Where did they find me? Did we email or talk on LinkedIn? Did I apply to them? Is their company real or a 3-month-old pitch shell?*
3. **Broken VIP vs. stranger ergonomics.** Adding heavy friction hurts warm referrals, recruiters, and active clients; leaving links wide open floods the week with pitches.
4. **Inbox & identity leakage.** Public booking embeds often expose private organizer email addresses or bleed unvetted invites straight into protected client-only calendars.

## What Cardea does

1. **Replaces raw public booking links with an adaptive front desk.** Visitors hit a hosted receptionist surface (structured adaptive intake or short conversational chat) instead of an ungated calendar picker.
2. **Resolves provenance & trust in seconds.** Cross-checks **Rolodex** (contacts/clients/VIPs), **Suada** (sales/lead pipeline), **GigRadar** (job/recruiter pipeline), **Mnemosyne** (prior memory), and allow/blocklists. Known clients, warm referrals, and active pipeline contacts fast-track immediately.
3. **Runs automated OSINT & fit vetting on strangers.** Inspects domain registration age (RDAP), DNS/MX alignment, live company site footprint, claimed vs. actual business model, and cold-pitch / reseller / mismatch red flags.
4. **Enforces a 4-way routing policy.**
   - **`APPROVE` / `FAST_TRACK`**: mints a single-use, expiring, pre-filled booking link (or confirms the slot directly) in the right tier (`intro`, `client`, `vip`).
   - **`CLARIFY`**: asks 1–2 concise qualifying questions (inline or async) when the ask is vague (e.g. `"Partnerships"` with no scope).
   - **`HOLD_FOR_REVIEW`**: parks gray-area requests and sends a 30-second dossier card to **Consus** / **Janus** with 1-click approve, ask-async, decline, or block-domain actions.
   - **`DECLINE_OR_REDIRECT`**: politely steers cold vendors/agencies to an async dropbox without touching the calendar.
5. **Produces an internal-only Pre-Call Dossier for every booked meeting.** Even for bookings that bypass the front desk (caught via Cal.com webhook or Google Calendar watch in "retrofit shield" mode), Cardea answers four questions privately before the call:
   - *Where did this come from?*
   - *Who are they and what is the company really?*
   - *What do they actually want?*
   - *What should I ask first — and what is the 5-minute exit if it turns into a pitch?*
6. **Feeds outcomes back into Pantheon.** One-click post-call dispositions update Rolodex, Mnemosyne, Suada/GigRadar, and Cardea's domain reputation ledger.

## Where she sits in Pantheon

| Sibling god | Relationship |
|---|---|
| **Janus** (`:8726`) | Operator UI portal — renders Cardea's pending-request queue, vetted calendar dossiers, and policy/blocklist controls. |
| **Portunus** (`:7802`) | Secrets & credential vault — holds Cal.com API keys, Google Calendar/Gmail OAuth tokens, and enrichment keys; never exposed to LLM context. |
| **Heimdall** (`:4870`) | Health-aware LLM lane router — routes intake dialogue, OSINT synthesis, and classification across available model lanes. |
| **Rolodex** | Contacts & relationship SSOT — lookup for VIP/client/referrer fast-tracking and write-back of newly vetted people and touchpoints. |
| **Mnemosyne** (`:8477`) | Long-term memory — recall prior interactions/notes on a person or company; remember approved dossiers and post-call debriefs. |
| **Consus** (`:8722`) / **Votum** | Human sign-off & approval quorum — surfaces gray-area booking decisions for 1-click operator approval. |
| **Suada** | Outbound/inbound lead funnel — identifies whether an inbound booker matches an active prospect, referral partner, or offer campaign. |
| **GigRadar** (`:3015`) | Job & gig pipeline — identifies recruiters, hiring managers, and companies tied to active applications so interviews fast-track cleanly. |
| **Argus** (`:4327/4328`) | Observability — OTEL traces for intake latency, vetting accuracy, false positives/negatives, and calendar hours saved. |
| **Vesta** / **Vulcan** | Config registry & repo/service provisioning when Cardea is tacked into `pantheon-v2`. |

## L2 Service Contract (proposed)

- **Service ID**: `cardea` (`type: "service"`, `transport: "http"`, `api_version: "v1"`)
- **Proposed port**: `CARDEA_PORT` (default `8752`, loopback/internal compose network; public intake routes exposed exclusively through `pantheon-v2` edge allowlist or marketing-site server proxy)
- **Health endpoint**: `GET /health` → `{"status":"ok","service":"cardea","version":"..."}`
- **Multi-brand native**: every intake surface, policy set, calendar connection, and sender identity is scoped by `brand_id`.

## State

**Preface & deep-dive complete (pre-code).** Queued to tack into `pantheon-v2` and enter Minerva / `plugin-hive` planning as soon as Ariadne finishes.

- [`KICKOFF.md`](KICKOFF.md) — scope, vertical slices (S0–S6), hard lines, and Pantheon tack-on checklist
- [`docs/deep-dive/00-preface.md`](docs/deep-dive/00-preface.md) — problem anatomy, 6-stage pre-booking pipeline, dossier contract, and anti-abuse design
- [`docs/deep-dive/01-architecture-and-contracts.md`](docs/deep-dive/01-architecture-and-contracts.md) — system boundaries, threat model, API/MCP/webhook contracts, Cal.com/Google Calendar adapters, data schema, and Pantheon manifest
- [`docs/deep-dive/02-decisions-and-open-questions.md`](docs/deep-dive/02-decisions-and-open-questions.md) — locked defaults vs. founder decisions to settle at kickoff
