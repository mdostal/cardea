# Product Brief: Cardea

Condensed from `README.md`, `KICKOFF.md` and `docs/deep-dive/`. Those remain the source of truth; this brief is the planning input.

## Problem

Public booking links cost a stranger 15 seconds and the operator 30 minutes. Cold pitches arrive disguised as partnership calls, networking contacts take slots they do not need, legitimate meetings arrive with no provenance, and public embeds can expose client-only identities.

## Target Users

1. **Operator** (primary): one person with several brands and uses, running one install with several receptionists.
2. **Visitors**: everyone who asks for time. Untrusted until verified.
3. **Self-hosters** (equally, from the first release): anyone who pulls down the open-source release and wants to stand up their own receptionist with little setup (D9).

Hosting many customers' receptionists, with accounts, billing and metering, is a separate wrapper product in another repository, not Cardea (D8).

## Core Features

**P0: v1, slices S0–S2**
- Standalone foundation (S0): service and health endpoint; a first-run path (`init`, `doctor`, `start`) that stands up the first receptionist; several separate receptionists per install, each with its own store (D10); standalone connector interfaces; the local verify gate and release process (D11, D44).
- Per-receptionist knowledge graph (what a receptionist knows about people, organizations, what the operator offers and what happened before, split into public and internal). Recommended as its own epic right after S0 and before S1; S0 delivers the store and the interface it builds on.
- Cal.com webhook receiver with HMAC verification and Google Calendar watch (S1).
- Provenance lookup across internal sources (S1).
- Deterministic vetting: email and domain forensics, RDAP, DNS/MX, SSRF-safe site fetch, red-flag detection (S1).
- Classification and shadow verdict (S1).
- Call openers, cheatsheet, dossier and notes link, delivered to the companion calendar and operator email (S1).
- Public intake API and chat front desk with a zero-tool intake agent (S2).
- Policy engine with five verdicts and three rollout modes (S2).
- OTP verification before any fast-track (S2).
- Single-use Cal.com link minting (S2).
- Rolodex-only filing to the receptionist's own contacts and memory (its knowledge graph; Rolodex and Mnemosyne in the later Pantheon mode) (S2).
- Allowlisted guest response templates (S2).
- Audit log (S0 onward).

**P1: S3 and S5**
- Operator queue and decision card in Janus / Consus; post-call dispositions.
- Signed invite tokens replacing static tier URLs; tier promotion.

**P2: S4, S6 and hosting**
- Voice receptionist, phone number provisioning, no-show handling.
- Email-thread intake.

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
- Customer accounts, tenants, billing, self-serve signup and usage metering are not in Cardea at all (D8); a separate wrapper product may add them.
- Pantheon registration and Pantheon connectors are a later, separate piece of work (D9); v1 is standalone.
- Records are scoped to a receptionist, and a receptionist never reads another receptionist's knowledge (D10).
