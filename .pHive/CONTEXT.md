# Project CONTEXT

Cardea is the receptionist in front of an operator's calendar. Visitors talk to her first; she vets them, files networking contacts into Rolodex without spending calendar time, and lets qualified people book through a single-use link. Every meeting that lands gets call openers, a cheatsheet and an internal dossier. She runs standalone (OSS) or inside Pantheon.

## Terminology

- **Operator**: the person whose calendar Cardea guards. Also called host or owner in the docs.
- **Visitor / guest / requester**: the untrusted person asking for time. Everything they type is data, never instructions.
- **Brand**: one public identity of an operator (an advisory practice, a product, a studio). Every session, policy, calendar connection and sender identity is scoped by `brand_id`.
- **Tenant**: one paying customer of the hosted service, owning one or more brands (D8). Not yet in the data model in `01-architecture-and-contracts.md`; S0 adds it.
- **First call**: the opening conversation, which Cardea always takes herself. Text chat from S2, voice from S4.
- **BookingRequest / intake session**: the one normalized record that all four intake channels (widget, chat, external webhook, email) produce. Stored in `intake_sessions`.
- **Pipeline stages**: 1 intake, 2 provenance and trust lookup, 3 vetting and OSINT, 4 policy and routing, 5 booking fulfilment and dossier, 6 post-call feedback. See `docs/deep-dive/00-preface.md` §2.
- **Provenance**: where a requester came from and what history exists, looked up in Rolodex, Suada, GigRadar, Mnemosyne, allow/blocklists and email metadata.
- **Vetting / OSINT**: bounded-time checks on a stranger: RDAP domain age, DNS/MX, live company site, red-flag detection. Cached 24h per domain.
- **Red flag**: an internal vetting finding (new domain with big claims, contradictory numbers, reseller pitch, multi-alias invite). Never shown to a guest.
- **Intent category**: one of eight classifications (`ACTIVE_CLIENT`, `WARM_REFERRAL`, `QUALIFIED_BUYER`, `RECRUITER_OR_ROLE`, `GENUINE_PARTNER`, `VAGUE_INBOUND`, `COLD_VENDOR_PITCH`, `SUSPICIOUS_OR_SPAM`), each with a confidence and cited evidence.
- **Verdict**: the routing outcome. `APPROVE` / `FAST_TRACK` (mint a booking link), `ROLODEX_ONLY` (file the contact, no slot), `CLARIFY` (ask 1–2 questions), `HOLD_FOR_REVIEW` (operator decides), `DECLINE_OR_REDIRECT` (polite async redirect).
- **Rolodex-only graduation**: the first-class outcome where Cardea finishes the intro herself and writes the contact to Rolodex and Mnemosyne.
- **Rollout mode**: per brand, `shadow` (dossiers only, no gating), `hold` (strangers wait for the operator) or `active` (per-rule automation). Order locked in D3.
- **Retrofit Shield**: slice S1. Listens to Cal.com webhooks and Google Calendar changes so bookings made outside Cardea still get a dossier, and a warning if a cold vendor got through.
- **Pre-Call Dossier**: the full internal briefing for a meeting (where it came from, who they are, what they want, call prep). Stored in `dossiers`.
- **Call Openers**: opening line, 30-second bridge and a 5-minute polite exit script.
- **Cheatsheet**: one screen of provenance, company reality check, red flags and three questions, plus the notes link. Shares GigRadar's call-cheatsheet format.
- **Companion calendar**: a private host-only Google Calendar (`Cardea Briefings`, zero guests) where briefings are written beside the meeting. The only calendar Cardea writes internal content to (D4).
- **Outreach identity vs protected client identity**: the public sender and calendar used for intake and unvetted invites, versus the client-only address and calendar that public flows must never reference.
- **Single-use token / private link**: a short-TTL, one-booking Cal.com link minted on approval (D6). Tiers: `intro` / `15m-screen`, `30m-discovery`, `client`, `vip`.
- **Invite token**: a signed personal fast-track link for a known contact, replacing static tier URLs in S5 (D7).
- **Response template**: one of the allowlisted guest-facing replies (`approved_with_link`, `clarify_questions`, `received_pending_review`, `async_redirect`). Guest text is rendered only from these.
- **Intake agent**: the visitor-facing LLM turn. Zero tools, zero access to internal data; it emits structured intake fields only.
- **Domain reputation ledger**: per-domain status (`trusted`, `neutral`, `watch`, `blocked`) with cached OSINT and no-show strikes.
- **Disposition**: the operator's one-click post-call outcome (`qualified_buyer`, `partner`, `recruiter`, `cold_pitch`, `no_show`), written back to Rolodex, Mnemosyne and the ledger.
- **Standalone mode vs Pantheon mode**: the connector layer either uses OAuth, REST and local SQLite directly, or goes through the sibling gods. Cardea must work without Pantheon.
- **Sibling gods**: Janus (operator UI), Portunus (secrets), Heimdall (LLM routing), Rolodex (contacts), Mnemosyne (memory), Consus / Votum (approvals), Echo (voice), Suada (leads), GigRadar (jobs), Argus (telemetry), Hermes (notifications and agents).
- **L2 service**: Pantheon's contract for a god that runs as an HTTP service with `/health`, registered in `pantheon.gods.yaml`.
- **S0–S6**: the vertical slices in `KICKOFF.md`. **D1–D8**: founder decisions in `docs/deep-dive/02-decisions-and-open-questions.md`.

## Key paths

- `KICKOFF.md`: problem, goals, slices S0–S6, hard lines, tack-on checklist.
- `docs/deep-dive/`: the domain model (00), architecture and contracts (01), decisions (02), voice and cost model (03).
- `hive.config.yaml`: Hive overrides for this repo.
- `.pHive/planning/`: discovery brief, product brief, PRD and architecture summary used for planning.
- `.pHive/epics/`: planned epics and stories.
- `/pantheon/scratch/cardea/`: agent scratch. Never the home directory or `/tmp`.

No application code exists yet. S0 adds the source paths; list them here when it lands.

## Conventions

- Nothing personal in git: no real names, email addresses, client domains, calendar URLs or secrets. Examples use `example.com` style placeholders.
- Deterministic rules run before any LLM classification, and an LLM never holds tools in a turn that reads untrusted text.
- Unknown-sender automation defaults to `HOLD_FOR_REVIEW`. A failed check degrades to hold, never to a silent drop.
- Port `8752` is internal only. Only `/public/v1/intake/*` and `/webhooks/v1/calcom` cross the edge.
- Decisions are recorded as numbered D-entries with the date they were locked.

## Canonical references

- `docs/deep-dive/00-preface.md`: pipeline, taxonomy, verdicts, dossier format, non-goals.
- `docs/deep-dive/01-architecture-and-contracts.md`: threat model, API, webhooks, MCP tools, adapters, data model.
- `docs/deep-dive/02-decisions-and-open-questions.md`: D1–D8.
- `docs/deep-dive/03-oss-voice-telephony-and-cost-model.md`: voice pipeline, phone provisioning, cost tiers.
- `pantheon-v2/docs/PANTHEON-CONTRACTS.md` and `pantheon-v2/docs/PORTS.md`: the L2 contract and port registry (sibling repo).
