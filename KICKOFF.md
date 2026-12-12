# Kickoff: Cardea

## Problem

An ungated public booking link lets any cold salesperson, agency reseller, or casual networking intro claim 30 minutes of operator time with a 3-word note and zero context. Meanwhile, even legitimate bookings arrive on the calendar without provenance, openers, or pre-work — forcing manual detective work across email, LinkedIn, CRM, and WHOIS before every call.

## Goal

1. **Cardea takes the first call 100%.** Public visitors chat with Cardea first (text in S2, voice via Echo in S4+) instead of claiming raw calendar slots. If they just want to connect, be a future referral partner, or stay on the radar, Cardea handles the whole intro herself and files them cleanly into **Rolodex** — zero calendar time wasted.
2. **Zero blind meetings.** Every meeting that *does* earn a slot (or arrives externally via Retrofit Shield) gets automatic **Call Openers**, a **1-screen Cheatsheet**, an internal **Pre-Call Dossier**, and a **direct link to notes/pre-work** copied straight into the linked private/companion calendar description or emailed to the operator's linked inbox.
3. **Zero friction for people who belong there.** Verified clients, warm referrals, hiring managers tied to active GigRadar applications, and active Suada prospects fast-track cleanly.

## Epic order (as of 2026-12-11, D8–D24)

The core purpose is a conversational screener that joins phone calls and meetings (D21).

1. **Standalone foundation**: service, several receptionists per install, settings and setup wizard framework, adapter mechanism, secrets, CI. Merges to `dev` as a milestone.
2. **Conversation engine and phone calls**: an extractable back-and-forth conversation module with built-in memory (D22); phone number, call, speech and LLM adapters, each working with three providers from the start (D24); the wizard binds a number; the receptionist takes a call, screens it, forwards it if it fits, otherwise books on the calendar. The first release follows (D23).
3. **Joining meetings**: the same screener joins a meeting.
4. **Deeper memory and knowledge graph, response rules, receptionist types** (incoming calls only, full, internal call centre with a different memory adapter).
5. Later, order to be set: self-hosting guide, calendar briefings for existing bookings (Retrofit Shield, S1 below), web chat front desk (S2), operator queue (S3), tier tokens (S5), email intake (S6), Pantheon mode.

The slice table below is the original plan. Its descriptions still hold for the epics that implement them; its order and its Pantheon dependencies do not.

## Vertical Slices (original order)

| Slice | Name | What it ships | Depends on |
|---|---|---|---|
| **S0** | **Standalone Foundation** | TypeScript HTTP service + SQLite store + `/health`, the receptionist model (several per install, D10), a first-run path that stands up the first receptionist, connector interfaces with standalone implementations, CI and the release process (D11). No Pantheon attachment (D9). | — |
| **S1** | **Retrofit Shield + Calendar/Email Briefing Sync (Immediate Value)** | Cal.com webhook receiver (HMAC-SHA256) + Google Calendar watch. Every *existing* or externally created booking automatically triggers Provenance Lookup (Rolodex, Mnemosyne, Suada, GigRadar, Gmail metadata) + OSINT Vetting (RDAP, live site, red-flag detector), generates **Call Openers + Cheatsheet + Pre-Call Dossier + Notes Link**, and copies it into the linked private/companion calendar description and/or operator briefing email. Zero change to public URLs yet — immediate end to walking into calls blind. | S0 |
| **S2** | **Chat-First Front Desk + Rolodex-Only Graduation** | Hosted/embeddable **conversational receptionist chat** replacing raw public Cal.com embeds. Cardea takes the first call herself (prompt-injection firewalled), runs deterministic rules + Heimdall classification → `APPROVE` (mints single-use expiring Cal.com link via API), `ROLODEX_ONLY` (files vetted contact + capabilities/referral fit straight into Rolodex + Mnemosyne with warm wrap-up and no slot), `HOLD_FOR_REVIEW`, or `DECLINE_OR_REDIRECT`. | S1 |
| **S3** | **Operator Queue & Consus / Janus Surface** | Pending-request inbox in Janus + Consus/Votum decision webhook (`Approve 15m/30m`, `File to Rolodex Only`, `Ask Async`, `Polite Decline`, `Block Domain`), instant cheatsheet/opener lookup per upcoming calendar event, and 1-click post-call disposition write-back to Rolodex + Mnemosyne. | S2 |
| **S4** | **True Voice AI Receptionist + Phone Provisioning (OSS)** | End-to-end voice receptionist (local WebRTC softphone + **Echo** / Kokoro local GPU mode + Telnyx/Twilio SIP & 1-click DID signup + LiveKit/Pipecat barge-in + automated no-show/circle-back handling), packaged to run standalone OSS with standard OAuth/API connectors or plugged into Pantheon/Portunus. See `docs/deep-dive/03-oss-voice-telephony-and-cost-model.md`. | S2, S3 |
| **S5** | **Inbox & Identity Isolation + Tier Promotion** | Enforces strict separation between public/outreach calendars and protected client-only calendars/identities. Handles VIP/client/internal tier routing via signed personal/single-use tokens instead of security-by-obscurity static URLs. | S2 |
| **S6** | **Email-Thread Pre-Booking & Referral Fast-Track** | Inbound email reply / forward-to-Cardea (`cc` or forward a scheduling request) that vets the sender, extracts context, and replies with a Cardea chat link, a single-use slot, or a Rolodex-only follow-up on human approval. | S3, S5 |

> **Why S1 comes before S2:** S1 ("Retrofit Shield") delivers immediate daily value (automatic openers, cheatsheets, dossiers, and calendar/email delivery) without touching a single public link while rules are tuned in shadow mode. Once classifications are proven accurate on real traffic, S2 flips the public booking page from raw Cal.com embed to Cardea's chat-first front desk.

## Hard Lines

1. **Core stays generic & OSS-ready.** Zero personal emails, real prospect names, client domains, or hardcoded host paths in git. Everything personal lives in per-brand runtime config and Portunus.
2. **Never leak internal intelligence externally.** Internal dossiers, vetting scores, red flags, Rolodex entries, Mnemosyne memories, and private calendar availability/titles must NEVER appear in guest-facing chat replies, guest emails, or shared guest calendar invites. Calendar description writes containing internal dossiers/openers go *only* to a private host-only companion calendar or operator-only email.
3. **Strict prompt-injection firewall.** The LLM turn that chats with an untrusted visitor has *zero* tool access to Rolodex, Mnemosyne, Gmail, Portunus, or calendar writes. It only emits structured intake fields; an isolated server-side pipeline performs lookup, vetting, Rolodex filing, and policy evaluation.
4. **Inbox & identity boundary.** Protected client-only email/calendar identities are never exposed in public intake headers, reply-to fields, or unvetted calendar invites.
5. **Conservative automation defaults.** Unknown-sender auto-decline and auto-approve start **off** (shadow / `HOLD_FOR_REVIEW` mode) until the operator enables per-brand rules after reviewing live dossiers. (`ROLODEX_ONLY` filing is safe to enable early since it preserves the contact without exposing calendar time.)
6. **Single-use, expiring booking access.** Public visitors never receive a reusable raw Cal.com URL; approved visitors get a scoped, single-use, short-TTL booking token or server-created booking.
7. **Graceful degradation.** If an OSINT check times out or Heimdall is unavailable, Cardea never silently drops a real buyer — it falls back to `HOLD_FOR_REVIEW` with a polite confirmation and alerts the operator.

## Pantheon Tack-On Checklist (deferred: a separate, later piece of work per D9)

1. ~~Confirm remaining open decisions (D3–D7).~~ Done 2026-12-11: D1–D8 are all locked in `docs/deep-dive/02-decisions-and-open-questions.md`.
2. Add `cardea` entry to `pantheon-v2/pantheon.gods.yaml` (`phase: spec` → `building`) and reserve `CARDEA_PORT` (`8752`) in `pantheon-v2/docs/PORTS.md`.
3. Provision secrets in **Portunus** under tag `god:cardea` (`calcom_api_key`, `calcom_webhook_secret`, `gcal_oauth`, `gmail_readonly_oauth`, `gmail_send_oauth`, `resend_api_key`).
4. Add `cardea` compose service (internal network) + allowlisted public intake routes in `pantheon-v2/docker/edge/routes.map` (or thin server proxy in the operator's web property).
5. Run Minerva / `plugin-hive` kickoff against `KICKOFF.md` + `docs/deep-dive/` to generate Slice S0–S2 stories and open the initial Multica epic.
