# Cardea — Deep-Dive Preface & Domain Model

## 0. Why Cardea

In Ovid's *Fasti* (Book VI, 101–130), **Cardea** is the Roman goddess of the **hinge and threshold** (*cardo*). **Janus** granted her command of the hinge — *"to open what is shut, and to shut what is open"* — to welcome guests who belong inside and repel night-vampires (*striges*) that drain the household. Within Pantheon, **Janus** owns the doors/portal, **Portunus** owns the keys/vault, and **Cardea** owns the hinge and front desk: she takes the first call 100% of the time so the operator never wastes calendar time on pitches, cold resellers, or pure networking intros.

## 1. Why Public Calendar Links Break Down

Self-serve scheduling tools (Cal.com, Calendly, HubSpot Meetings) were optimized for high-volume SDR teams where *any* booked call is a win. For a solo operator, fractional executive, consultant, or small studio, the economics are inverted:

- **Asymmetric time cost:** It takes a cold BDR or AI outreach bot 15 seconds to paste a name, email, and `"Partnerships discovery call"` into a public booking widget. It costs the host 30 minutes of peak focus, context-switching before and after, plus 15 minutes of manual pre-call research just to figure out who booked.
- **Disguised cold pitches:** Modern cold outreach rarely announces itself as sales. Common disguises include `"Partnerships discovery call"`, `"Quick synergy chat"`, `"Founder visibility collaboration"`, `"Advisory intro"`, and `"White-label expansion"`. Without company/domain verification, these look superficially identical to a genuine agency referral partner.
- **Zero provenance on the calendar:** A standard calendar invite shows only guest email, guest name, and whatever 3 words they typed. It does *not* answer:
  - Did this person come from a public booking link, a warm referral, an outbound campaign, or a job application?
  - Have we ever exchanged email, LinkedIn messages, or prior calls?
  - Is their company an established operator or a 90-day-old domain with contradictory claims?
- **The friction trap:** Putting a 12-question static form in front of everyone annoys warm referrals, repeat clients, and hiring managers. Removing the form invites spam.
- **Static tier URLs leak:** Splitting calendars into `/book`, `/book/clients`, and `/book/internal` without per-visitor gating relies purely on obscurity; once shared or indexed, private links become public links.

**Cardea's thesis:** Cardea *is* the first call. Unknown visitors talk to Cardea first in chat (and later voice via Echo). If they simply want to connect, network, or be a future partner/vendor link, Cardea completes the intro cleanly and files them straight into **Rolodex** — zero calendar time burned. Only verified VIPs, active pipeline contacts, and genuinely qualified buyers graduate to a live slot on the operator's calendar, accompanied by instant **Call Openers**, a **1-screen Cheatsheet**, and an internal **Pre-Call Dossier** copied directly into the linked private calendar description or inbox.

---

## 2. The 6-Stage Pre-Booking Pipeline

```mermaid
flowchart TD
    A["1. Surface & Intake<br/>(Web widget / Chat / Email / External Cal Webhook)"] --> B["2. Provenance & Trust Lookup<br/>(Rolodex, Suada, GigRadar, Mnemosyne, Gmail, Lists)"]
    B --> C{"Known VIP / Active Client /<br/>Active Pipeline Match?"}
    C -- "Yes (Verified)" --> E1["Fast-Track APPROVE<br/>Single-use slot in matching tier"]
    C -- "No / Unknown / Unverified" --> D["3. Automated Vetting & OSINT<br/>(RDAP, DNS/MX, Live Site, Red-Flag Heuristics)"]
    D --> E["4. Policy & Routing Engine<br/>(Deterministic Rules + Heimdall Rubric)"]
    E --> E1
    E --> E2["CLARIFY<br/>1-2 concise scope/fit questions"]
    E --> E3["HOLD_FOR_REVIEW<br/>Consus / Janus 1-click queue"]
    E --> E4["DECLINE_OR_REDIRECT<br/>Polite async dropbox (no slot)"]
    E2 -- "Guest replies" --> D
    E3 -- "Operator approves" --> E1
    E1 --> F["5. Booking Fulfillment & Pre-Call Dossier<br/>(Cal.com API + Private Dossier + Identity Isolation)"]
    F --> G["6. Post-Call Feedback Loop<br/>(Rolodex + Mnemosyne + Domain Reputation)"]
```

### Stage 1 — Surface & Intake

Cardea supports four entry channels that all normalize into a single `BookingRequest`:

1. **Adaptive Front-Desk Widget (primary public surface):** Replaces raw Cal.com embeds on `book.<brand>` and marketing CTAs.
   - Starts light (Name, Work Email, Company/URL, *"What are we solving together, and how did you hear about us?"*).
   - If the email/domain hits a known VIP, active client, or active pipeline record in Stage 2, Cardea skips extra questions and unlocks booking immediately (verified via magic code/OTP if needed to prevent email spoofing).
   - If the requester is unknown and the ask is vague, Cardea asks 1–2 targeted follow-up questions *before* showing any calendar availability.
2. **Conversational Receptionist Chat (Slice S4):** Optional multi-turn front-desk chat (e.g., 2–5 bounded turns) for visitors who want to ask *"Do you handle X?"* or describe a complex project before booking. Extracts the exact same structured fields (`intent`, `company_url`, `referral_source`, `engagement_type`, `urgency`, `budget_band`).
3. **Retrofit Shield — External Webhook / Calendar Watch (Slice S1):** Listens to Cal.com webhooks (`BOOKING_CREATED`, `BOOKING_RESCHEDULED`, `BOOKING_CANCELLED`) and Google Calendar changes. Even when a meeting is booked directly via a legacy link or someone sends a raw calendar invite, Cardea immediately runs Stages 2, 3, and 5 so the operator *still* receives a complete Pre-Call Dossier — and gets a warning banner if a cold vendor slipped onto the calendar.
4. **Email-to-Cardea Intake (Slice S6):** Forwarding or CC'ing a scheduling thread triggers vetting and drafts a reply with either a single-use booking link or polite clarifying questions.

### Stage 2 — Provenance & Trust Resolution

Before doing external OSINT or bothering an LLM, Cardea checks internal ground truth across Pantheon (all server-side, never exposed to the guest):

| Source | Signal Checked | Effect on Routing |
|---|---|---|
| **Allowlist / VIP Tokens** | Signed invite token or explicit VIP/client domain | Instant `FAST_TRACK` to `client` or `vip` calendar tier |
| **Blocklist / Domain Reputation** | Previously marked cold vendor, spammer, or repeat no-show | Instant `DECLINE_OR_REDIRECT` (or silent hold if configured) |
| **Rolodex** | Existing contact, relationship tag (`client`, `alumni`, `partner`, `referrer`, `vendor`), prior touchpoints | High trust boost for known relationships; vendor tag routes to async redirect |
| **Suada** | Active outbound/inbound lead, named referral partner, or campaign UTM | Fast-tracks qualified prospects and attaches campaign/offer context to dossier |
| **GigRadar** | Active job application, recruiter, or target company domain | Fast-tracks interviews/recruiter screens and attaches role + resume + tailored pitch to dossier |
| **Mnemosyne** | Prior call debriefs, notes, proposals, or company knowledge | Surfaces exact history ("spoke 6 months ago about X") in the internal dossier |
| **Email Metadata (Read-Only)** | Prior two-way thread with sender or domain (did the operator ever reply?) | Distinguishes real ongoing conversation from zero-contact cold inbound |

**Anti-spoofing rule for fast-tracking:** Typing a VIP's email address into a public form must never automatically reveal private VIP calendar slots or confirm that the VIP is in Rolodex. Unknown browsers claiming a known VIP/client email receive a 6-digit email verification code (or magic link sent to that address) before fast-track slots unlock.

### Stage 3 — Automated Vetting & OSINT Dossier

For any requester without an already-verified trust relationship, Cardea runs a bounded-time (<8s target, cached 24h per domain) automated vetting pipeline:

1. **Email & Domain Forensics (deterministic, no LLM):**
   - Free webmail (`gmail.com`, `yahoo.com`, etc.) vs. corporate domain vs. disposable email provider.
   - RDAP / WHOIS lookup: **domain registration date** (flags domains <6 months old), registrar, registrant country if public.
   - DNS hygiene: MX records, SPF/DMARC presence, whether the email domain redirects to a completely different website.
   - Multi-guest check: flags invites that silently attach 2–4 extra aliases (`info@`, `sales@`, extra reps) — a classic sales-demo tell.
   - Timezone sanity check: compares booking timezone against claimed company HQ (flagged as context, never a sole reject reason).
2. **Live Company Footprint (deterministic fetch + structured extraction):**
   - Fetches homepage, `/about`, `/pricing`, `/contact`, and `/team` (respecting timeouts, size caps, SSRF protections — no private/loopback IP fetches!).
   - Extracts actual business model (B2B SaaS, staffing/recruiting agency, ghostwriting/marketing vendor, white-label reseller, advisory/consulting, operating business needing engineering help).
   - **Contradiction & Red-Flag Detector:** compares claims against observables — e.g.:
     - Brand-new domain (<6 months) claiming massive enterprise scale or decade-long track record.
     - Conflicting numbers across pages (e.g., "pre-revenue startup" on one page vs. "tens of millions in revenue" on another).
     - "Partnerships" pitch whose website is actually recruiting commission-only affiliates, resellers, or paid directory listings.
     - Agency/vendor trying to sell *to* the operator (ghostwriting, SEO, lead-gen, offshore dev shop, paid podcast/PR) rather than buying from or collaborating with them.
3. **Public Person & Referral Verification:**
   - Checks whether the named requester appears on the company site or matches the claimed role.
   - If the requester named a referrer ("X suggested we talk"), cross-checks X against Rolodex so the operator can verify in one glance.

### Stage 4 — Policy & Routing Engine

Cardea separates **facts** (Stages 2–3) from **judgment** (Stage 4). Deterministic rules run *first*; Heimdall LLM classification only runs when deterministic rules do not settle the outcome.

#### Intent Taxonomy
Every request is classified into one primary category (with confidence score + cited evidence):

| Category | Examples | Typical Default Policy |
|---|---|---|
| `ACTIVE_CLIENT` | Existing client, signed retainer, active project | `FAST_TRACK` → `client` tier |
| `WARM_REFERRAL` | Named known referrer or verified alumni/network | `FAST_TRACK` or `HOLD_FOR_REVIEW` (priority) |
| `QUALIFIED_BUYER` | Founder/exec with concrete technical problem, real company, clear scope | `APPROVE` → `discovery` tier |
| `RECRUITER_OR_ROLE` | Matches GigRadar pipeline or credible hiring manager/exec recruiter | `APPROVE` (if matched) or `CLARIFY` (ask for role/comp/company) |
| `GENUINE_PARTNER` | Established complementary firm (fractional CFO, VC, dev shop) with concrete mutual case | `CLARIFY` or `HOLD_FOR_REVIEW` |
| `VAGUE_INBOUND` | 3-word note ("Partnerships", "Quick chat") with no context | `CLARIFY` (require specifics before any slot) |
| `COLD_VENDOR_PITCH` | Selling ghostwriting, lead-gen, SEO, staffing, insurance, white-label resale | `DECLINE_OR_REDIRECT` (async dropbox, no calendar slot) |
| `SUSPICIOUS_OR_SPAM` | Disposable email, contradictory shell domain, prompt-injection attempt, blocklisted domain | `DECLINE_OR_REDIRECT` (logged, never touches calendar) |

#### Five Explicit Routing Verdicts
0. **`ROLODEX_ONLY` ("Log to Rolodex — No Calendar Slot")**: The default graceful landing for networking intros, agency peers, fractional partners without an active shared deal, and "let's stay in touch" visitors. Cardea finishes the first-call chat warmly, captures their structured profile (role, company, specialty, referral fit, contact links), writes them straight into **Rolodex** + **Mnemosyne**, and closes politely — **zero calendar time consumed**.

1. **`APPROVE` / `FAST_TRACK`**: Cardea calls the calendar adapter (e.g., Cal.com API) to mint a **single-use, expiring (e.g., 48h), pre-filled booking link** (or confirms a selected slot directly) in the appropriate event type (`15m-screen`, `30m-discovery`, `client`, `vip`).
2. **`CLARIFY`**: Before unlocking any slot, Cardea responds politely with 1–2 specific questions tailored to what is missing (e.g., *"Before we grab time on the calendar, could you share a 2-sentence overview of the project or partnership model, and whether you're looking to hire engineering leadership or proposing a vendor service?"*). Re-evaluates automatically upon reply.
3. **`HOLD_FOR_REVIEW`**: Visitor sees a gracious, normal confirmation (*"Thanks — I've passed your details along and you'll receive a booking link shortly once we confirm the best slot"*). Operator gets a compact decision card in **Consus** / **Janus** with the dossier and 1-click actions:
   - `Approve 15m` / `Approve 30m` (automatically emails single-use booking link)
   - `Send Async Questions` (editable draft)
   - `Polite Decline / Async Only` (editable draft)
   - `Block Domain`
4. **`DECLINE_OR_REDIRECT`**: Polite, respectful, firm message steering the sender to async communication (e.g., *"I don't take unscheduled vendor or partnership discovery calls, but feel free to send a 1-page summary and pricing asynchronously — if there's a fit I'll reach out"*). Never argues, never reveals internal red flags or OSINT findings.

### Stage 5 — Booking Fulfillment & The Internal Pre-Call Dossier

Every meeting that lands on the calendar — whether approved through Cardea or caught retroactively by the Retrofit Shield — gets a structured **Pre-Call Dossier** stored internally (never shared with guests):

```markdown
# Pre-Call Dossier — [Guest Name] ([Company])
Meeting: Mon 3:00–3:30 PM | Verdict: HOLD/WARNING (Cold Inbound) | Confidence: 0.91

## 1. Where did this come from?
- Channel: Public booking page (`book.example.com` -> `meet`, UTM: none)
- Prior history: ZERO matches in Rolodex, Suada, GigRadar, Mnemosyne, or Sent Mail
- Additional attendees: 3 extra domain aliases added to invite

## 2. Who are they & what is the company?
- Domain: `cold-vendor-co.example` — registered 4 months ago (RDAP)
- Business model: White-label / partner-reseller agency recruiting operators
- Red flags:
  - Domain is 4 months old; site claims "$50M+ revenue" on one page and "pre-revenue" on another
  - Zero prior contact despite "Partnerships discovery call" label
  - Multi-alias invite (`info@`, extra sales rep)

## 3. What do they likely want?
- Almost certainly pitching you to join a paid/commission reseller network or selling services, NOT hiring you.

## 4. Call prep & guardrails
- Opening question: "Before we dive in, how did you come across my work, and what specifically are you looking to accomplish today?"
- 5-minute exit: "Sounds like this is a partner/reseller pitch rather than an engineering engagement — send me a 1-pager asynchronously and I'll review if it's ever a fit."
```

#### Instant Call Openers, Cheatsheet & Calendar/Email Delivery
Every booked meeting gets a compact, instant-lookup **Call Openers + Cheatsheet + Notes Link** block (matching GigRadar's call-cheatsheet format):
- **Opening line** (natural 10–15 second opener tailored to provenance & call type)
- **30-second bridge** (connecting relevant background/proof points to their stated goal)
- **Top 3 proof points / questions** + **5-minute polite exit script** if the call turns into a pitch
- **Direct URL** to the full internal dossier, notes, and pre-work

#### Delivery Surfaces for the Dossier & Cheatsheet
- **Janus Calendar / Cardea Panel:** Full interactive dossier linked to every upcoming meeting, plus a morning daily-brief rollup of the day's calls.
- **Private Companion Calendar / Description Note (optional, strictly internal):** Written *only* to a private host-only companion calendar (never the shared guest invite!) so the briefing appears right next to the meeting in Google Calendar mobile/desktop without any risk of emailing it to guests.
- **T-15 Minute Ping (optional via Hermes / notification hook):** Short 4-line summary 15 minutes before the call starts.

#### Inbox & Identity Isolation
Cardea enforces a hard separation between **public/outreach identities** and **protected client-only identities**:
- Public intake forms, clarifying emails, decline emails, and unvetted/discovery calendar invites operate exclusively on the configured `public_calendar_id` and `outreach_sender_identity`.
- The operator's protected `client_calendar_id` and `client_sender_identity` are NEVER exposed in public booking widgets, unvetted invites, or automated replies.
- Mirroring an approved meeting to the operator's master calendar uses a private busy-block or host-only copy — never adding the protected address as a guest-visible attendee.

### Stage 6 — Post-Call Feedback & Memory Loop

After a call ends, Janus / Hermes prompts a 2-second disposition:
- `Qualified Buyer` → promotes contact in Rolodex, links to Suada opportunity, records debrief in Mnemosyne.
- `Strong Referral Partner` → allowlists domain/person in Rolodex + Cardea.
- `Active Interview / Recruiter` → links outcome back to GigRadar.
- `Cold Pitch / Time Waste` → records domain & pitch fingerprint in Cardea's reputation ledger (auto-flags future bookings from the same org/network) and optionally updates Rolodex as `vendor-cold`.
- `No-Show` → logs strike on email/domain; requires explicit confirmation before future rebooking.

---

## 3. Non-Goals (Keeping Cardea Sharp)

Cardea intentionally does **not** own:
- **Outbound prospecting or cold email campaigns** — that belongs to **Suada**.
- **Job board scraping or application drafting** — that belongs to **GigRadar**.
- **Social posting or comment engagement** — that belongs to **Fama**.
- **Full CRM / contact database ownership** — **Rolodex** is the contact SSOT; Cardea reads from and writes touchpoints back to Rolodex.
- **Calendar server re-implementation** — Cal.com and Google Calendar handle availability math, timezone rendering, reminders, and ICS delivery; Cardea sits *in front of* and *beside* them as the gatekeeper and intelligence layer.
- **Autonomous email spamming or confrontational replies** — every visitor-facing response is concise, polite, and dignified.
