# Cardea — Locked Defaults & Open Decisions for Kickoff

## Locked in This Preface (Hard Defaults)

1. **Retrofit Shield first (Slice S1 before S2):** Immediate automatic Pre-Call Dossiers for *all* incoming Cal.com and Google Calendar bookings before touching any public booking page.
2. **Hard trust firewall:** Visitor-facing LLM turns never hold tools or see Rolodex, Mnemosyne, Gmail, calendars, or internal red flags.
3. **Zero personal data in repo:** Core code, configs, and examples remain strictly generic and OSS-ready.
4. **Inbox/identity isolation:** Public front-desk traffic and unvetted bookings never touch or reveal protected client-only identities.
5. **Single-use booking access:** Public visitors do not receive reusable raw Cal.com URLs once Slice S2 is active.
6. **Fail-safe degradation:** Timeouts or upstream outages fall back to `HOLD_FOR_REVIEW`, never silent drops or blind auto-approvals.

---

## Open Decisions to Settle at Kickoff (Minerva / Consus)

| # | Decision | Options | Recommendation |
|---|---|---|---|
| **D1** | **God name** | Keep **`cardea`** (Roman goddess of the hinge/threshold who opens & shuts the door for Janus) vs. rename (e.g., `iris`, `hestia`, `atrium`). | Keep **`cardea`** — zero collisions in Pantheon and exact mythological pairing with **Janus** (door) and **Portunus** (keys). |
| **D2** | **Default public intake UX (Slice S2)** | (A) Fast 3–4 field adaptive form that only asks follow-ups when needed, vs. (B) Chat-first conversational receptionist on first load. | **(A) Adaptive form first** (faster, higher conversion for serious founders/buyers, lower LLM cost), with **(B) Conversational chat** as an opt-in helper / Slice S4 upgrade. |
| **D3** | **Initial rollout mode for unknown requesters** | `shadow` (dossiers only, no gating) → `hold` (all strangers park in Consus/Janus for 1-click approve/decline) → `active` (high-confidence cold pitches auto-redirect; clear buyers auto-approve). | Start **`shadow`** in S1, graduate to **`hold`** for the first 2 weeks of S2, then enable per-rule **`active`** automation once false-positive rate is zero. |
| **D4** | **Dossier delivery inside Google Calendar** | (A) Janus UI + T-15m Hermes ping only, vs. (B) Also mirror private briefings into a dedicated host-only companion Google Calendar (`Cardea Briefings`, zero guests). | **(B)** — puts the internal dossier directly beside every event on desktop & mobile calendars while guaranteeing guests can never see it. |
| **D5** | **Public edge hosting path** | (A) Marketing site (`book.<brand>`) renders the intake UI and server-proxies requests to Cardea over a signed token / Pantheon edge, vs. (B) Serve intake UI directly from Pantheon Edge Funnel (`docker/edge`). | **(A)** for cleanest custom-domain UX, edge caching, and Turnstile/WAF protection; Cardea still exposes the canonical `/public/v1/intake/*` API so either works. |
| **D6** | **Cal.com single-use link strategy** | (A) Cal.com API v2 private single-use links (`maxUsageCount: 1`), vs. (B) Cardea proxies available slots via Cal.com API and creates the booking server-side. | **(A)** in S2 (lowest UI maintenance; native timezone/reschedule UX from Cal.com), with **(B)** optional later if full inline custom UI is desired. |
| **D7** | **Existing static tier URLs (`/book/clients`, `/book/internal`)** | Keep as-is behind unlisted links, or migrate to Cardea-minted signed VIP/client invite tokens (Slice S5). | Keep functioning during S1–S2 for zero disruption, then replace with signed Cardea tokens in S5. |
