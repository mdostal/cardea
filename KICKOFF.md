# Kickoff: Cardea

## Problem

An ungated public booking link lets any cold salesperson, agency reseller, or casual networking intro claim 30 minutes of operator time with a 3-word note and zero context. Meanwhile, even legitimate bookings arrive on the calendar without provenance, openers, or pre-work — forcing manual detective work across email, LinkedIn, CRM, and WHOIS before every call.

## Goal

Cardea is a standalone, self-hosted receptionist first (D9): one install runs several receptionists (D10), every outside capability is an adapter chosen in the setup wizard (D16, D17), and customer accounts, billing and metering belong to a separate wrapper product (D8). Pantheon is an optional later tie-in; where the goals below name Rolodex or another Pantheon service, standalone Cardea uses its own built-in equivalent.

1. **Cardea takes the first call 100%.** Callers reach Cardea first, on a phone call first and in meetings next (D21, D23), instead of claiming raw calendar slots. If they just want to connect, be a future referral partner, or stay on the radar, Cardea handles the whole intro herself and files them as a contact (into **Rolodex** in Pantheon mode) — zero calendar time wasted.
2. **Zero blind meetings.** Every meeting that *does* earn a slot (or arrives externally via Retrofit Shield) gets automatic **Call Openers**, a **1-screen Cheatsheet**, an internal **Pre-Call Dossier**, and a **direct link to notes/pre-work** copied straight into the linked private/companion calendar description or emailed to the operator's linked inbox.
3. **Zero friction for people who belong there.** Verified clients, warm referrals, hiring managers tied to active GigRadar applications, and active Suada prospects fast-track cleanly.

## Epic order (as of 2026-12-12, D8–D40)

The order follows D20 to D24: calls come first (D20); the core is a conversational screener that joins phone calls and meetings, then forwards or books (D21); the conversation engine is an extractable module with no receptionist logic in it (D22); the first release takes a real call (D23); Cardea runs in a container, and every capability starts with three providers (D24). One agent is reachable on every channel over the same engine and memory (D30); the first release is phone only (D32).

1. **Standalone foundation** (eleven PRs): service, several receptionists per install, settings and setup wizard framework, adapter mechanism, secrets, one operations layer behind the CLI, an operator API and an MCP server (D27), a Dockerfile and a local container run (D24), the local verify gate and the Pantheon merge gate (D44, no GitHub Actions). Merges to `dev` as a milestone.
2. **Conversation engine and phone calls**: an extractable back-and-forth conversation module with built-in memory (D22); a voice runtime adapter built against Pipecat and LiveKit Agents together (D31); three phone carriers and three providers each for speech-to-text, text-to-speech and the LLM (D24); the wizard binds a number; the receptionist takes a call, screens it, forwards it if it fits, otherwise books on the calendar. One live call cuts the first release; all three carriers pass the contract suites and get live calls right after (D25). Recording is configurable per receptionist and per call (D26). The first slice is a local talk-to-it channel on the operator's machine with no phone number (D39); LiveKit Agents first, Pipecat second, with A/B comparison of runtimes (D34); a call ends by forwarding to the operator or taking a message (D35); conversation safety is built and tested (D38); acceptance order is local, then the operator's own agent-platform receptionist, then one live number; the cost and pricing study follows right after release (D40).
3. **Joining meetings**: the same screener joins a meeting, dial-in first, then browser-join and hosted-bot adapters. The headline: it handles a calendar invite and joins by itself (D35). Phone and meetings are the two top capabilities.
4. **Text channels**: Slack first through the Chat SDK behind the channel adapter, contact identity linking with operator approval, A2A exposure, shared memory across voice and text. Epics 3 and 4 may swap. Email outreach is a later part, gated on the email presentation study (D36). After planning, epics and stories are filed as tickets in the operator's agent platform and built there (D37).
5. **Deeper memory and knowledge graph, response rules, receptionist types** (incoming calls only, full, internal call centre with a different memory adapter).
6. Later, order to be set: self-hosting guide, calendar briefings for existing bookings (Retrofit Shield, S1 below), web chat front desk (S2), operator queue (S3), tier tokens (S5), email intake (S6), Pantheon mode.

The slice table below is the original plan. Its descriptions still hold for the epics that implement them; its order and its Pantheon dependencies do not.

## Vertical Slices (original order)

| Slice | Name | What it ships | Depends on |
|---|---|---|---|
| **S0** | **Standalone Foundation** | TypeScript HTTP service + SQLite store + `/health`, the receptionist model (several per install, D10), a first-run path that stands up the first receptionist, connector interfaces with standalone implementations, the local verify gate and the release process (D11, D44). No Pantheon attachment (D9). | — |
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
