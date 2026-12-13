# Cardea — Open-Source True Voice AI Receptionist, Phone Provisioning & Cost Model

## 1. Product Vision: Free, Open-Source AI Receptionist for Everyone

Cardea is designed from Day 1 as a **genuinely open-source (MIT/Apache-2.0) end-to-end AI receptionist** that anyone can:
1. **Run 100% locally for free** (browser WebRTC softphone + local STT/TTS + local or BYO LLM) for zero-cost development, testing, and personal privacy.
2. **Self-host with a real phone number** by plugging in a BYO SIP/PSTN carrier key (Telnyx, Twilio, Plivo) + standard OAuth/API connections to Google Calendar, Cal.com, Gmail/SMTP, or a local SQLite Rolodex.
3. **Use it through a hosted service run by a separate wrapper product** (D8, updated 2026-12-12): hosting many customers' receptionists, with accounts, billing, usage metering and secret injection, lives in its own repository that wraps Cardea; none of it is built in this repository. Such a hosted deployment could offer **1-click phone number signup** (auto-provisioned local or toll-free DID) and scale-to-zero voice workers — giving solo founders, consultants, trades, and small businesses a real AI receptionist as a free/low-cost community wedge.
4. **Optionally connect to Pantheon later** (an optional tie-in, not a requirement; D9) for zero-secret-in-LLM vaulting (**Portunus** `:7802`), local GPU voice (**Echo** `:8750`), multi-lane LLM routing (**Heimdall** `:4870`), unified contact/memory (**Rolodex** + **Mnemosyne**), and human-in-the-loop sign-off (**Consus** / **Janus**).

---

## 2. End-to-End Voice & Telephony Architecture

```mermaid
flowchart LR
    subgraph Callers["Inbound Callers & Visitors"]
        PSTN["Phone Call (PSTN / Mobile)"]
        WEB["Web Chat / WebRTC Call"]
    end

    subgraph Edge["Telephony & Realtime Voice Edge"]
        CARRIER["SIP Carrier (Telnyx / Twilio)<br/>DID Provisioning + Media Stream"]
        RTC["Voice Orchestrator<br/>(LiveKit Agents / Pipecat OSS)<br/>Silero VAD + Barge-In + Turn Detection"]
    end

    subgraph Speech["Pluggable Voice Pipeline"]
        STT["STT: Echo (:8750 Local Parakeet)<br/>or Deepgram Nova-3"]
        LLM["Isolated Intake Turn LLM<br/>(Heimdall / Gemini Flash / Local)<br/>ZERO direct tool access"]
        TTS["TTS: Local Kokoro-82M / Piper<br/>or Cartesia / Deepgram Aura"]
    end

    subgraph Core["Cardea Core (:8752) — Policy, Vetting & Actions"]
        VET["Provenance + OSINT Vetting"]
        POL["5-Way Policy Engine<br/>(APPROVE / ROLODEX_ONLY / CLARIFY /<br/>HOLD / DECLINE) + No-Show Tracker"]
        INT["Connector Layer<br/>Standalone: OAuth2 + REST APIs<br/>Pantheon: Portunus + Rolodex + Mnemosyne"]
    end

    PSTN --> CARRIER --> RTC
    WEB --> RTC
    RTC --> STT --> LLM --> TTS --> RTC
    RTC -- "Structured call summary + caller metadata" --> VET --> POL --> INT
```

### Key Voice Engineering Principles
- **Sub-800ms turn latency & real barge-in:** Use Silero VAD + streaming STT + sentence-chunked streaming TTS over WebRTC/SIP (LiveKit Agents OSS or Pipecat OSS). Callers can interrupt naturally without awkward 4-second dead air.
- **Same Prompt-Injection Firewall as Text Chat:** The live voice model NEVER holds credentials, calendar write tools, or Rolodex read tools. It conducts a warm, natural 60–180 second screening call, collects structured fields (`name`, `company`, `callback_email`, `goal`, `referral`, `urgency`, `is_vendor_or_partner`), and hands the structured transcript to Cardea Core's deterministic vetting & routing engine.
- **Instant Caller Outcomes During/Right After the Call:**
  - **Known VIP / active client (matched via caller ID + optional PIN/SMS check):** warm handoff or immediate SMS/email with a single-use priority booking link (or live warm transfer to the owner's forwarding number when explicitly enabled).
  - **Pure networking / partner / referral / vendor intro (`ROLODEX_ONLY`):** Cardea thanks them warmly, asks them to email a 1-pager if applicable, logs their structured record + transcript summary directly into **Rolodex**, and ends the call politely — **zero owner calendar time burned**.
  - **Qualified buyer / active hiring manager:** sends a single-use Cal.com booking link via SMS/email immediately (or queues to Consus/Janus for 1-click approval), and attaches **Call Openers + Cheatsheet + Dossier + Notes Link** to the owner's private calendar description / inbox.
- **No-Show & Circle-Back Automation:**
  - If a booked guest fails to join within a configurable grace window (e.g., T+5–7 minutes, detected via calendar/meeting telemetry or 1-click owner mark), Cardea automatically:
    1. Logs a `no_show` strike against the email & domain in `domain_reputation`.
    2. Downgrades future requests from that domain to `HOLD_FOR_REVIEW` or `ROLODEX_ONLY` (async 1-pager required before any reschedule).
    3. Drafts a firm, polite circle-back email asking why they booked, why they missed, and stating the policy clearly (mutual co-work/paid scope vs. async 1-pager into the Rolodex backlog) — ready for 1-click send.

---

## 3. Phone Number Signup & Provisioning Flow

| Deployment Mode | How the User Gets a Phone Number |
|---|---|
| **Local Dev / Testing (`docker compose up`)** | Zero carrier required: built-in **Browser WebRTC Softphone** (`http://localhost:8752/test-call`) lets you speak directly to Cardea locally using mic/speakers with full transcript, latency breakdown, and simulated caller IDs. |
| **Self-Hosted OSS (BYO Carrier)** | The setup wizard connects the carrier account and asks for its key when it is needed (D45); the key is stored by the receptionist's `secrets` adapter (Portunus in Pantheon mode). Cardea auto-configures the webhook/SIP ingress and lets you pick or bind an existing DID. |
| **Hosted, through the wrapper product (D8; not built in this repository)** | User signs up with the wrapper → picks area code → Cardea calls Telnyx/Twilio Number Provisioning API to purchase a dedicated DID (`~$1.00/mo`), binds it to the tenant's voice pipeline, and guides a 2-minute OAuth connect for Calendar + Email. |

---

## 4. Real-World Cost Model (Per-Minute & Hosting Estimates)

> Estimates based on standard 2026 published US carrier and API pricing; re-verify before launching a public hosted free tier.

### A. Fixed Per-Phone-Number Cost
- **Telnyx US Local DID:** `~$1.00 / month` (toll-free `~$2.00 / month`)
- **Twilio US Local DID:** `~$1.15 / month` (toll-free `~$2.15 / month`)

### B. Variable Per-Minute Voice Cost (3 Deployment Tiers)

| Tier | Stack | Telephony / min | STT + LLM + TTS / min | **Total / min** | **5-Min Screening Call** |
|---|---|---:|---:|---:|---:|
| **Tier 1 — Self-Hosted GPU (Echo + Local TTS)** | Telnyx SIP + Echo Parakeet STT + Kokoro-82M TTS + Gemini Flash / local LLM | `\$0.004` | `\$0.002–\$0.010` | **`~\$0.006–\$0.014`** | **`~\$0.03–\$0.07`** |
| **Tier 2 — Cloud Low-Latency APIs (Best Scale-to-Zero)** | Telnyx SIP (`\$0.004`) + Deepgram Nova-3 (`\$0.0043`) + Gemini Flash (`~\$0.002`) + Deepgram Aura / Cartesia (`\$0.015–\$0.030`) | `\$0.004` | `\$0.021–\$0.036` | **`~\$0.025–\$0.040`** | **`~\$0.13–\$0.20`** |
| **Tier 3 — Native Speech-to-Speech Realtime** | Telnyx SIP + Gemini Live / OpenAI Realtime API | `\$0.004` | `\$0.060–\$0.150` | **`~\$0.064–\$0.154`** | **`~\$0.32–\$0.77`** |

*(For comparison, commercial AI receptionist SaaS wrappers typically charge `\$0.15–\$0.50/min` or `\$49–\$299/mo` flat — Tier 1/2 OSS runs **3x–10x cheaper** while staying 100% transparent and self-hostable.)*

### C. Hosted Control Plane & Free-Tier Economics

> These are the economics of the separate wrapper product that would host many customers (D8). Cardea itself has no accounts, billing, metering or free tier; it is what each hosted receptionist runs.

- **Control Plane (wrapper control plane + Cardea instances with their SQLite stores + LiveKit Cloud free/starter or self-hosted LiveKit):** `\$15–\$40 / month` on Hetzner / Fly.io / Railway handles hundreds of low-volume solo operators because idle voice sessions consume near-zero CPU.
- **Abuse & Cost Guardrails for Public Free Tier:**
  - Hard call duration cap (default **5 minutes** for unverified inbound callers; graceful wrap-up at 4:30).
  - Per-caller-ID rate limit (e.g., max 2 calls/day per number; automatic spam/robocall drop).
  - Free hosted tier options: **BYO Carrier Key (100% free)** or **Shared Free Demo / WebRTC Receptionist (100% free, zero DID cost)**, with dedicated PSTN phone numbers offered at pass-through cost or sponsored beta quota (e.g., 30–60 free minutes/mo) so viral adoption can never produce a runaway telephony bill.

---

## 5. Standalone OSS Integrations vs. Pantheon Mode

Cardea must never require Pantheon to be useful — Pantheon is an **optional power-up**:

| Capability | Standalone OSS Mode (Default) | Pantheon-Connected Mode (Optional) |
|---|---|---|
| **Secrets & OAuth Tokens** | Per-receptionist `secrets.env` (mode 0600, unencrypted at rest) through the `secrets.local` adapter + standard OAuth 2.0 flows | **Portunus** (`:7802`) — zero-secret-in-LLM vaulting |
| **Email & Calendar** | Direct OAuth 2.0 / REST adapters (Google Calendar, Cal.com, Gmail, Resend/SMTP) | Same adapters with credentials brokered via Portunus |
| **Contacts / Rolodex** | Built-in local SQLite contacts table + CSV/webhook export (HubSpot/Pipedrive webhooks) | **Rolodex** + **Mnemosyne** (`:8477`) |
| **Voice STT / TTS** | Pluggable providers (Deepgram / Cartesia / OpenAI / local Kokoro / Whisper) | **Echo** (`:8750`) local GPU pipeline |
| **LLM Routing** | Direct API key (Gemini, Anthropic, OpenAI, Ollama) | **Heimdall** (`:4870`) multi-lane health-aware router |
| **Human Approval Queue** | Built-in Cardea web inbox + email/Slack/Discord webhook buttons | **Consus** (`:8722`) / **Votum** / **Janus** (`:8726`) |
