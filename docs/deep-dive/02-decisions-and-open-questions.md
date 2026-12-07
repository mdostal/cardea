# Cardea — Locked Decisions & Open Questions for Kickoff

## Locked by Founder (2026-12-07)

1. **D1 — God name: `cardea` (LOCKED).** Roman goddess of the hinge and threshold (*cardo*) from Ovid's *Fasti* (6.101–130), entrusted by Janus *"to open what is shut, and to shut what is open"* and guard the door against night-vampires (*striges*). Completes the Pantheon triad alongside **Janus** (door/portal) and **Portunus** (keys/vault).
2. **D2 — First-call ownership & UX: Chat-first receptionist takes the first call 100% (LOCKED).** Public visitors talk directly to Cardea first (conversational chat in S2; voice via Echo in S4+) instead of claiming raw calendar slots. If a visitor simply wants to connect, network, or be a future partner/vendor contact, **`ROLODEX_ONLY`** is a first-class outcome: Cardea vets them, logs their structured profile + referral fit into **Rolodex** + **Mnemosyne**, and wraps up warmly with zero calendar time consumed.
3. **Call Openers + Cheatsheet + Calendar/Email Delivery (LOCKED).** Every meeting that earns a slot on the operator's calendar (or is caught by Retrofit Shield) automatically gets **Call Openers**, a **1-screen Cheatsheet**, and a **direct link to full notes/pre-work**, copied into the linked private/companion calendar event description (never guest-visible) and/or emailed to the operator's linked inbox.
4. **Retrofit Shield first (Slice S1 before S2):** Immediate automatic Pre-Call Dossiers + calendar/email briefing delivery for *all* incoming Cal.com and Google Calendar bookings before touching any public booking page.
5. **Hard trust firewall:** Visitor-facing chat turns never hold tools or see Rolodex, Mnemosyne, Gmail, calendars, or internal red flags.
6. **Zero personal data in repo:** Core code, configs, and examples remain strictly generic and OSS-ready.
7. **Inbox/identity isolation:** Public front-desk traffic and unvetted bookings never touch or reveal protected client-only identities.
8. **Single-use booking access:** Public visitors do not receive reusable raw Cal.com URLs once Slice S2 is active.

---

## Remaining Decisions to Settle at Kickoff (Minerva / Consus)

| # | Decision | Options | Recommendation |
|---|---|---|---|
| **D3** | **Initial rollout mode for unknown requesters** | `shadow` (dossiers only, no gating) → `hold` (strangers park in Consus/Janus for 1-click approve / Rolodex-only / decline) → `active` (high-confidence networking/vendors auto-route to `ROLODEX_ONLY` or async redirect; clear buyers auto-approve). | Start **`shadow`** in S1, run **`hold` + `ROLODEX_ONLY`** for the first 2 weeks of S2, then enable per-rule **`active`** automation once false-positive rate is zero. |
| **D4** | **Calendar description vs. email delivery** | (A) Write openers + cheatsheet + notes link into a dedicated host-only companion Google Calendar (`Cardea Briefings`, zero guests), (B) Email pre-call briefing to operator's linked inbox, or (C) Both. | **(C) Both** (configurable per brand): host-only companion calendar makes it instant-lookup on mobile/desktop right next to the meeting, and email guarantees delivery even without Google Calendar write OAuth. Never write internal red flags into a shared guest-visible invite description. |
| **D5** | **Public edge hosting path** | (A) Marketing site (`book.<brand>`) renders the Cardea chat UI and server-proxies turns to Cardea over a signed token / Pantheon edge, vs. (B) Serve chat UI directly from Pantheon Edge Funnel (`docker/edge`). | **(A)** for cleanest custom-domain UX, edge caching, and Turnstile/WAF protection; Cardea still exposes the canonical `/public/v1/intake/*` API so either works. |
| **D6** | **Cal.com single-use link strategy** | (A) Cal.com API v2 private single-use links (`maxUsageCount: 1`), vs. (B) Cardea proxies available slots via Cal.com API and creates the booking server-side. | **(A)** in S2 (lowest UI maintenance; native timezone/reschedule UX from Cal.com), with **(B)** optional later for inline slot picking inside the chat transcript. |
| **D7** | **Existing static tier URLs (`/book/clients`, `/book/internal`)** | Keep as-is behind unlisted links, or migrate to Cardea-minted signed VIP/client invite tokens (Slice S5). | Keep functioning during S1–S2 for zero disruption, then replace with signed Cardea tokens in S5. |
