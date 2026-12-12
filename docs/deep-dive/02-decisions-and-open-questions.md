# Cardea — Locked Decisions

## Locked by Founder (2026-12-07)

1. **D1 — God name: `cardea` (LOCKED).** Roman goddess of the hinge and threshold (*cardo*) from Ovid's *Fasti* (6.101–130), entrusted by Janus *"to open what is shut, and to shut what is open"* and guard the door against night-vampires (*striges*). Completes the Pantheon triad alongside **Janus** (door/portal) and **Portunus** (keys/vault).
2. **D2 — First-call ownership & UX: Chat-first receptionist takes the first call 100% (LOCKED).** Public visitors talk directly to Cardea first (conversational chat in S2; voice via Echo in S4+) instead of claiming raw calendar slots. If a visitor simply wants to connect, network, or be a future partner/vendor contact, **`ROLODEX_ONLY`** is a first-class outcome: Cardea vets them, logs their structured profile + referral fit into **Rolodex** + **Mnemosyne**, and wraps up warmly with zero calendar time consumed.
3. **Call Openers + Cheatsheet + Calendar/Email Delivery (LOCKED).** Every meeting that earns a slot on the operator's calendar (or is caught by Retrofit Shield) automatically gets **Call Openers**, a **1-screen Cheatsheet**, and a **direct link to full notes/pre-work**, copied into the linked private/companion calendar event description (never guest-visible) and/or emailed to the operator's linked inbox.
4. **Retrofit Shield first (Slice S1 before S2):** Immediate automatic Pre-Call Dossiers + calendar/email briefing delivery for *all* incoming Cal.com and Google Calendar bookings before touching any public booking page.
5. **Hard trust firewall:** Visitor-facing chat turns never hold tools or see Rolodex, Mnemosyne, Gmail, calendars, or internal red flags.
6. **Zero personal data in repo:** Core code, configs, and examples remain strictly generic and OSS-ready.
7. **Inbox/identity isolation:** Public front-desk traffic and unvetted bookings never touch or reveal protected client-only identities.
8. **Single-use booking access:** Public visitors do not receive reusable raw Cal.com URLs once Slice S2 is active.

9. **D3 — Rollout mode for unknown requesters (LOCKED 2026-12-11).** `shadow` in S1 (dossiers only, no gating). `hold` + `ROLODEX_ONLY` for the first 2 weeks of S2. Per-rule `active` automation only after the false-positive rate is zero.
10. **D4 — Briefing delivery (LOCKED 2026-12-11): both, configurable per brand.** Openers + cheatsheet + notes link go to a host-only companion Google Calendar (`Cardea Briefings`, zero guests) and to the operator's linked inbox. Internal red flags never go into a guest-visible invite description.
11. **D5 — Public edge hosting (LOCKED 2026-12-11): marketing site proxy.** `book.<brand>` renders the Cardea chat UI and server-proxies turns to Cardea over a signed token / Pantheon edge. Cardea still exposes the canonical `/public/v1/intake/*` API, so the Pantheon Edge Funnel path keeps working.
12. **D6 — Cal.com single-use links (LOCKED 2026-12-11): API v2 private links** (`maxUsageCount: 1` + expiry) in S2. Server-side slot proxying and booking stays an optional later addition for inline slot picking in the chat.
13. **D7 — Static tier URLs (LOCKED 2026-12-11).** `/book/clients` and `/book/internal` keep working through S1–S2, then are replaced by Cardea-minted signed invite tokens in S5.
14. **D8 — Deployment and commercial path (LOCKED 2026-12-11).** The first deployment is a single operator running Cardea for their own brands. It must still be a hosted, always-on service from day one (it takes calls, books meetings and watches calendars). The next stage is a hosted multi-tenant offering: a client of the operator's business sets up their own Cardea through the operator and pays a flat monthly fee (target about $10/month) plus pass-through call usage. Tenant isolation, per-tenant usage metering and billing hooks are therefore design constraints from S0, even though billing itself ships later.

---

## Decision History (D3–D7 as presented at kickoff)

The options below were open until 2026-12-11. All five were locked at the recommendation.

| # | Decision | Options | Recommendation |
|---|---|---|---|
| **D3** | **Initial rollout mode for unknown requesters** | `shadow` (dossiers only, no gating) → `hold` (strangers park in Consus/Janus for 1-click approve / Rolodex-only / decline) → `active` (high-confidence networking/vendors auto-route to `ROLODEX_ONLY` or async redirect; clear buyers auto-approve). | Start **`shadow`** in S1, run **`hold` + `ROLODEX_ONLY`** for the first 2 weeks of S2, then enable per-rule **`active`** automation once false-positive rate is zero. |
| **D4** | **Calendar description vs. email delivery** | (A) Write openers + cheatsheet + notes link into a dedicated host-only companion Google Calendar (`Cardea Briefings`, zero guests), (B) Email pre-call briefing to operator's linked inbox, or (C) Both. | **(C) Both** (configurable per brand): host-only companion calendar makes it instant-lookup on mobile/desktop right next to the meeting, and email guarantees delivery even without Google Calendar write OAuth. Never write internal red flags into a shared guest-visible invite description. |
| **D5** | **Public edge hosting path** | (A) Marketing site (`book.<brand>`) renders the Cardea chat UI and server-proxies turns to Cardea over a signed token / Pantheon edge, vs. (B) Serve chat UI directly from Pantheon Edge Funnel (`docker/edge`). | **(A)** for cleanest custom-domain UX, edge caching, and Turnstile/WAF protection; Cardea still exposes the canonical `/public/v1/intake/*` API so either works. |
| **D6** | **Cal.com single-use link strategy** | (A) Cal.com API v2 private single-use links (`maxUsageCount: 1`), vs. (B) Cardea proxies available slots via Cal.com API and creates the booking server-side. | **(A)** in S2 (lowest UI maintenance; native timezone/reschedule UX from Cal.com), with **(B)** optional later for inline slot picking inside the chat transcript. |
| **D7** | **Existing static tier URLs (`/book/clients`, `/book/internal`)** | Keep as-is behind unlisted links, or migrate to Cardea-minted signed VIP/client invite tokens (Slice S5). | Keep functioning during S1–S2 for zero disruption, then replace with signed Cardea tokens in S5. |
