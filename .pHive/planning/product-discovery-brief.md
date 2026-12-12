## Product Discovery Brief

Source: `README.md`, `KICKOFF.md`, `docs/deep-dive/00–03`, and the operator's kickoff answers on 2026-12-11. No separate discovery interview was run; the deep-dive already covered the seven discovery areas.

### Problem Statement
A solo operator with a public booking link pays 30 minutes of focus for every stranger who types three words into a form, and still walks into legitimate meetings with no idea where the booking came from. Static forms annoy the people who belong there, and split "client" and "internal" booking URLs leak.

### Target Users
- **Primary persona:** the operator. A solo operator, fractional executive or consultant running several brands, who needs their calendar guarded and every call briefed.
- **Secondary personas:** visitors (clients, referrals, recruiters, buyers, networkers, cold vendors) who want time; clients of the operator's business who will run their own Cardea on the hosted service; self-hosters of the OSS release.
- **User evidence:** personal experience. The operator has the problem today on their own calendars. Demand from clients and the OSS audience is an assumption.

### Competitive Landscape
- **Existing alternatives:** Cal.com, Calendly and HubSpot Meetings with a static intake form; commercial AI receptionist services at $0.15–$0.50/min or $49–$299/month.
- **Key gaps in alternatives:** schedulers treat any booking as a win and do no vetting or provenance; receptionist services answer calls but do not know the operator's contacts, pipeline or history, and are closed and costly.
- **Build rationale:** the value comes from joining the first conversation to the operator's own records (Rolodex, Suada, GigRadar, Mnemosyne) under a strict trust boundary. No existing tool has that access or that boundary.

### Value Proposition
- **Core differentiator:** Cardea takes the first call herself and decides, from the operator's own records plus live vetting, whether a visitor gets a slot, a Rolodex entry, a question or a polite redirect.
- **Unfair advantage:** the Pantheon record set behind the trust boundary, and an open-source stack that runs voice at $0.006–$0.04/min.
- **Switching motivation:** no blind meetings from the first week (S1 needs no change to public links), then no wasted slots.

### Success Metrics
- **Primary metric:** share of calendar meetings that arrive with a dossier and cheatsheet. Target 100%.
- **Secondary metrics:** calendar hours saved per week (requests ending in `ROLODEX_ONLY` or redirect); false-positive rate of non-approve verdicts in shadow mode (target zero before any `active` rule); share of unknown requesters resolved without operator action; intake-to-verdict latency (vetting under 8s).
- **Minimum success bar:** S1 running on the operator's real calendars with briefings delivered before every call, and shadow verdicts the operator agrees with.

### MVP Scope
**In v1 (S0–S2):**
- S0 service scaffold and provisioning: a running, health-checked service registered in Pantheon.
- S1 Retrofit Shield: every existing or external booking gets provenance lookup, vetting, openers, cheatsheet and dossier, delivered to a host-only companion calendar and the operator's inbox. Ends blind calls with no change to public links.
- S2 Chat-first front desk: visitors chat with Cardea instead of seeing a calendar; verdicts mint a single-use link, file to Rolodex, hold for the operator, or redirect. Ends wasted slots.

**Deferred to v2+:**
- S3 operator queue in Janus / Consus: S2 holds are handled by a minimal built-in approval path first.
- S4 voice and phone provisioning: depends on the chat pipeline and operator queue.
- S5 signed tier tokens replacing static tier URLs (D7).
- S6 email-thread intake.
- Hosted multi-tenant signup and billing (D8): the tenant boundary and usage metering are in v1; signup and billing are not.

**Hard exclusions (never):**
- Outbound prospecting (Suada), job scraping (GigRadar), social posting (Fama).
- Owning the contact database (Rolodex is the source of truth).
- Re-implementing calendar availability, reminders or ICS (Cal.com and Google Calendar do this).
- Confrontational or bulk automated email.

### Technical Constraints
- **Platform:** hybrid: an internal HTTP service with a public web chat surface and, later, voice.
- **Performance:** vetting under 8s, cached 24h per domain; 4s per fetch; voice turns under 800ms (S4).
- **Compliance:** none formally identified. PII hygiene in the audit log; read-only Gmail metadata only; call recording and consent rules need review before S4.
- **Infrastructure:** hosted and always on from the first deployment; port 8752 internal only; runs as a Pantheon compose profile and as a standalone `docker compose up`.
- **Integrations:** Cal.com API v2, Google Calendar, email (Resend / SMTP / Gmail read-only), RDAP and DNS; in Pantheon mode Portunus, Heimdall, Rolodex, Mnemosyne, Suada, GigRadar, Consus, Janus, Argus.

### Key Decisions Made
- D1 name `cardea`. D2 chat-first, with `ROLODEX_ONLY` as a first-class outcome.
- S1 before S2: immediate value with no public change while rules are tuned in shadow mode.
- D3 rollout: shadow, then hold plus Rolodex-only, then per-rule active.
- D4 briefings to both the companion calendar and email.
- D5 the marketing site proxies chat turns to Cardea.
- D6 Cal.com private single-use links.
- D7 static tier URLs stay until S5.
- D8 single operator first, hosted from day one; then multi-tenant at a flat monthly fee plus call usage.
- Hive: project type `consumer-app`, has a UI, ships by GitHub release, BDD, metrics on.

### Open Questions
1. Which Rolodex, Suada and GigRadar read APIs exist today, and what does S1 do when one is missing? (S1 research.)
2. Where does the tenant boundary sit in the schema: a `tenants` table above `brands`, or a database per tenant? (S0 architecture.)
3. What is the minimal approval path for `HOLD_FOR_REVIEW` in S2 before the Janus / Consus queue lands in S3?
4. Which UI stack does the chat front desk use, and does the marketing-site proxy (D5) live in this repo or in the site's repo?
5. Who is the standalone operator-facing surface for in v1: is a built-in inbox needed before S3?
6. Google Calendar push channels expire and need renewal; is polling an acceptable fallback?
7. Call recording, consent and data retention rules for S4 and the hosted service.

### Session Notes
The operator accepted every documented recommendation without change. The one new input was scale: the first deployment is for the operator alone, but it has to be a real hosted service, and the direction after that is a paid hosted offering for the operator's own clients. That moved tenant isolation and usage metering from "later" to a v1 design constraint. All four documented pain points were confirmed as current.
