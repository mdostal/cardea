# Product Brief: Cardea

Condensed from `README.md`, `KICKOFF.md` and `docs/deep-dive/`. Those remain the source of truth; this brief is the planning input.

## Problem

Public booking links cost a stranger 15 seconds and the operator 30 minutes. Cold pitches arrive disguised as partnership calls, networking contacts take slots they do not need, legitimate meetings arrive with no provenance, and public embeds can expose client-only identities.

## Target Users

1. **Operator** (primary): one person, several brands, first deployment.
2. **Visitors**: everyone who asks for time. Untrusted until verified.
3. **Hosted tenants** (next): the operator's own clients, each with their own Cardea, paying a flat monthly fee plus call usage.
4. **Self-hosters** (later): anyone running the OSS release.

## Core Features

**P0: v1, slices S0–S2**
- Service scaffold, health endpoint, store, brand and tenant model, connector interfaces, Pantheon registration (S0).
- Cal.com webhook receiver with HMAC verification and Google Calendar watch (S1).
- Provenance lookup across internal sources (S1).
- Deterministic vetting: email and domain forensics, RDAP, DNS/MX, SSRF-safe site fetch, red-flag detection (S1).
- Classification and shadow verdict (S1).
- Call openers, cheatsheet, dossier and notes link, delivered to the companion calendar and operator email (S1).
- Public intake API and chat front desk with a zero-tool intake agent (S2).
- Policy engine with five verdicts and three rollout modes (S2).
- OTP verification before any fast-track (S2).
- Single-use Cal.com link minting (S2).
- Rolodex-only filing to Rolodex and Mnemosyne (S2).
- Allowlisted guest response templates (S2).
- Audit log and per-tenant usage events (S0 onward).

**P1: S3 and S5**
- Operator queue and decision card in Janus / Consus; post-call dispositions.
- Signed invite tokens replacing static tier URLs; tier promotion.

**P2: S4, S6 and hosting**
- Voice receptionist, phone number provisioning, no-show handling.
- Email-thread intake.
- Hosted multi-tenant signup and billing.

## Success Metrics

- 100% of calendar meetings carry a dossier and cheatsheet before the call.
- Zero false positives on non-approve verdicts in shadow mode before any rule goes active.
- Calendar hours saved per week, counted from `ROLODEX_ONLY` and redirect outcomes.
- Vetting completes in under 8 seconds.
- Zero guest-visible leaks of internal fields (enforced by tests).

## Scope Boundaries

- Cardea does not own contacts, memory, outbound campaigns, job pipelines, social posting or calendar availability.
- No personal data in the repository.
- No unknown-sender auto-approve or auto-decline until enabled per brand and rule.
- Port 8752 is never exposed to the internet.
- Billing and self-serve signup are out of v1; tenant scoping and usage metering are in.
