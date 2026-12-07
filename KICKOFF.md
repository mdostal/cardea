# Kickoff: Cardea

## Problem

An ungated public booking link lets any cold salesperson, agency reseller, or unqualified stranger reserve 30 minutes of founder/operator time with a 3-word note and zero context. Meanwhile, even legitimate bookings arrive on the calendar stripped of provenance — forcing manual detective work across email, LinkedIn, CRM, and WHOIS just to learn who is on the call and why they are there.

## Goal

1. **Zero blind meetings.** Every meeting on the operator's calendar — whether booked through Cardea or via an external invite — has an automatic, internal-only **Pre-Call Dossier** attached before the call starts.
2. **Zero unvetted cold pitches on the calendar.** Public booking traffic passes through Cardea's front desk first; only known VIPs, active pipeline matches, verified referrals, or explicitly qualified requesters receive a single-use calendar slot.
3. **Zero friction for real humans who belong there.** Known clients, warm referrals, hiring managers tied to active applications, and active prospects fast-track in one click.

## Vertical Slices (ordered for fastest value)

| Slice | Name | What it ships | Depends on |
|---|---|---|---|
| **S0** | **Pantheon Tack-On & Provisioning** | Register `cardea` in `pantheon-v2` (`pantheon.gods.yaml`, `PORTS.md`, compose profile `cardea`), wire Portunus secret tags and Heimdall lane config, scaffold TypeScript L2 HTTP service + SQLite store + `/health`. | Ariadne wrap-up; founder answers in `02-decisions-and-open-questions.md` |
| **S1** | **Retrofit Shield (Immediate Value)** | Cal.com webhook receiver (HMAC-SHA256) + Google Calendar watch. Every *existing* or externally created booking automatically triggers Provenance Lookup (Rolodex, Mnemosyne, Suada, GigRadar, Gmail metadata) + OSINT Vetting (RDAP, live site, red-flag detector) and generates a private **Pre-Call Dossier** pushed to Janus / private calendar note / daily brief. Zero change to public URLs yet — immediate end to walking into calls blind. | S0 |
| **S2** | **Gated Front Desk (Structured Intake + Single-Use Links)** | Hosted/embeddable adaptive intake page replacing raw public Cal.com embeds. Evaluates deterministic rules + Heimdall classifier → `APPROVE` (mints single-use expiring Cal.com link via API), `CLARIFY`, `HOLD_FOR_REVIEW`, or `DECLINE_OR_REDIRECT`. | S1 |
| **S3** | **Operator Queue & Consus / Janus Surface** | Pending-request inbox in Janus + Consus/Votum decision webhook (`Approve 15m/30m`, `Ask Async`, `Polite Decline`, `Block Domain`), dossier viewer per upcoming calendar event, and 1-click post-call disposition write-back to Rolodex + Mnemosyne. | S2 |
| **S4** | **Conversational Receptionist Mode** | Bounded multi-turn chat receptionist (text first; Echo voice later) for ambiguous or high-touch visitors: asks targeted clarifying questions, gathers scope/budget/referral context, and hands off to the same deterministic policy engine. Prompt-injection hardened with strict context isolation. | S2, S3 |
| **S5** | **Inbox & Identity Isolation + Tier Promotion** | Enforces strict separation between public/outreach calendars and protected client-only calendars/identities. Handles VIP/client/internal tier routing via signed personal/single-use tokens instead of security-by-obscurity static URLs. | S2 |
| **S6** | **Email-Thread Pre-Booking & Referral Fast-Track** | Inbound email reply / forward-to-Cardea (`cc` or forward a scheduling request) that vets the sender, extracts context, and replies with a single-use slot or clarifying questions on human approval. | S3, S5 |

> **Why S1 comes before S2:** S1 ("Retrofit Shield") delivers immediate daily value without touching a single public link or risking lost leads while rules are tuned in shadow mode. Once dossiers and classifications are proven accurate on real traffic, S2 flips the public booking page from raw Cal.com embed to Cardea's gated front desk.

## Hard Lines

1. **Core stays generic & OSS-ready.** Zero personal emails, real prospect names, client domains, or hardcoded host paths in git. Everything personal lives in per-brand runtime config and Portunus.
2. **Never leak internal intelligence externally.** Internal dossiers, vetting scores, red flags, Rolodex entries, Mnemosyne memories, and private calendar availability/titles must NEVER appear in guest-facing chat replies, guest emails, or calendar invites.
3. **Strict prompt-injection firewall.** The LLM turn that talks to an untrusted visitor has *zero* tool access to Rolodex, Mnemosyne, Gmail, Portunus, or calendar writes. It only emits structured intake fields; an isolated server-side pipeline performs lookup, vetting, and policy evaluation.
4. **Inbox & identity boundary.** Protected client-only email/calendar identities are never exposed in public intake headers, reply-to fields, or unvetted calendar invites.
5. **Conservative automation defaults.** Unknown-sender auto-decline and auto-approve start **off** (shadow / `HOLD_FOR_REVIEW` mode) until the operator enables per-brand rules after reviewing live dossiers.
6. **Single-use, expiring booking access.** Public visitors never receive a reusable raw Cal.com URL; approved visitors get a scoped, single-use, short-TTL booking token or server-created booking.
7. **Graceful degradation.** If an OSINT check times out or Heimdall is unavailable, Cardea never silently drops a real buyer — it falls back to `HOLD_FOR_REVIEW` with a polite confirmation ("Thanks, we received your request and will send a booking link shortly") and alerts the operator.

## Tack-On Checklist (right after Ariadne finishes)

1. Confirm working name (`cardea` or chosen replacement) and settle the open decisions in `docs/deep-dive/02-decisions-and-open-questions.md`.
2. Add `cardea` entry to `pantheon-v2/pantheon.gods.yaml` (`phase: spec` → `building`) and reserve `CARDEA_PORT` (`8752`) in `pantheon-v2/docs/PORTS.md`.
3. Provision secrets in **Portunus** under tag `god:cardea` (`calcom_api_key`, `calcom_webhook_secret`, `gcal_oauth`, `gmail_readonly_oauth`, `resend_api_key`).
4. Add `cardea` compose service (internal network) + allowlisted public intake routes in `pantheon-v2/docker/edge/routes.map` (or thin server proxy in the operator's web property).
5. Run Minerva / `plugin-hive` kickoff against `KICKOFF.md` + `docs/deep-dive/` to generate Slice S0–S2 stories and open the initial Multica epic.
