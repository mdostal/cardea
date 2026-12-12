## Product Discovery Brief

Source: `README.md`, `KICKOFF.md`, `docs/deep-dive/00–03`, and the operator's kickoff answers on 2026-12-11. No separate discovery interview was run; the deep-dive already covered the seven discovery areas.

### Problem Statement
A solo operator with a public booking link pays 30 minutes of focus for every stranger who types three words into a form, and still walks into legitimate meetings with no idea where the booking came from. Static forms annoy the people who belong there, and split "client" and "internal" booking URLs leak.

### Target Users
- **Primary persona:** the operator. A solo operator, fractional executive or consultant running several brands, who needs their calendar guarded and every call briefed.
- **Secondary personas:** visitors (clients, referrals, recruiters, buyers, networkers, cold vendors) who want time; self-hosters of the OSS release, who pull it down and stand up their own receptionist (D9).
- **User evidence:** personal experience. The operator has the problem today on their own calendars. Demand from the OSS audience is an assumption.

### Competitive Landscape
- **Existing alternatives:** Cal.com, Calendly and HubSpot Meetings with a static intake form; commercial AI receptionist services at $0.15–$0.50/min or $49–$299/month.
- **Key gaps in alternatives:** schedulers treat any booking as a win and do no vetting or provenance; receptionist services answer calls but do not know the operator's contacts, pipeline or history, and are closed and costly.
- **Build rationale:** the value comes from joining the first conversation to what the receptionist knows about the operator's people and offers (its own knowledge graph; Rolodex, Suada, GigRadar and Mnemosyne when tied in later) under a strict trust boundary. No existing tool has that access or that boundary.

### Value Proposition
- **Core differentiator:** Cardea takes the first call herself and decides, from the operator's own records plus live vetting, whether a visitor gets a slot, a Rolodex entry, a question or a polite redirect.
- **Unfair advantage:** each receptionist's own knowledge behind the trust boundary (with the Pantheon record set as a later option), and an open-source stack that runs voice at $0.006–$0.04/min.
- **Switching motivation:** no blind meetings from the first week (S1 needs no change to public links), then no wasted slots.

### Success Metrics
- **Primary metric:** share of calendar meetings that arrive with a dossier and cheatsheet. Target 100%.
- **Secondary metrics:** calendar hours saved per week (requests ending in `ROLODEX_ONLY` or redirect); false-positive rate of non-approve verdicts in shadow mode (target zero before any `active` rule); share of unknown requesters resolved without operator action; intake-to-verdict latency (vetting under 8s).
- **Minimum success bar:** S1 running on the operator's real calendars with briefings delivered before every call, and shadow verdicts the operator agrees with.

### MVP Scope
**In v1 (S0–S2):**
- S0 standalone foundation: a running service, a first-run path (`init`, `doctor`, `start`) that stands up the first receptionist, several separate receptionists per install (D10), standalone connectors, the local verify gate and release (D11, D44). The knowledge graph that makes each receptionist useful is recommended as the next epic, before S1; first-run setup (brand, description, later offers and FAQs) is part of scope.
- S1 Retrofit Shield: every existing or external booking gets provenance lookup, vetting, openers, cheatsheet and dossier, delivered to a host-only companion calendar and the operator's inbox. Ends blind calls with no change to public links.
- S2 Chat-first front desk: visitors chat with Cardea instead of seeing a calendar; verdicts mint a single-use link, file to Rolodex, hold for the operator, or redirect. Ends wasted slots.

**Deferred to v2+:**
- S3 operator queue in Janus / Consus: S2 holds are handled by a minimal built-in approval path first.
- S4 voice and phone provisioning: depends on the chat pipeline and operator queue.
- S5 signed tier tokens replacing static tier URLs (D7).
- S6 email-thread intake.
- Pantheon registration and connectors (D9): a separate, later piece of work behind the connector interfaces.
- Hosting many customers, with accounts, billing and metering (D8): a separate wrapper product in another repository, never part of Cardea.

**Hard exclusions (never):**
- Outbound prospecting (Suada), job scraping (GigRadar), social posting (Fama).
- Owning the contact database (Rolodex is the source of truth).
- Re-implementing calendar availability, reminders or ICS (Cal.com and Google Calendar do this).
- Confrontational or bulk automated email.

### Technical Constraints
- **Platform:** hybrid: an internal HTTP service with a public web chat surface and, later, voice.
- **Performance:** vetting under 8s, cached 24h per domain; 4s per fetch; voice turns under 800ms (S4).
- **Compliance:** none formally identified. PII hygiene in the audit log; read-only Gmail metadata only; call recording and consent rules need review before S4.
- **Infrastructure:** works locally first, then the operator self-hosts their own instance (D8); port 8752 internal only, loopback by default; runs as a standalone `docker compose up` or directly with Node. A Pantheon compose profile is a later option.
- **Integrations:** Cal.com API v2, Google Calendar, email (Resend / SMTP / Gmail read-only), RDAP and DNS; in the later Pantheon mode Portunus, Heimdall, Rolodex, Mnemosyne, Suada, GigRadar, Consus, Janus, Argus.

### Key Decisions Made
- D1 name `cardea`. D2 chat-first, with `ROLODEX_ONLY` as a first-class outcome.
- S1 before S2: immediate value with no public change while rules are tuned in shadow mode.
- D3 rollout: shadow, then hold plus Rolodex-only, then per-rule active.
- D4 briefings to both the companion calendar and email.
- D5 the marketing site proxies chat turns to Cardea.
- D6 Cal.com private single-use links.
- D7 static tier URLs stay until S5.
- D8 Cardea is a standalone receptionist, not a hosted multi-customer service: run and test locally, then the operator self-hosts; a separate wrapper product may host customers later.
- D9 standalone first; the Pantheon tie-in is separate, later work.
- D10 several receptionists per install, each with its own knowledge graph; a brand is what a receptionist represents.
- D11 feature branch to `dev` by PR, tested locally and gated through Pantheon, no GitHub Actions (D43, D44); `dev` to `main` per epic with the full suite, then a tag and GitHub release.
- Hive: project type `consumer-app`, has a UI, ships by GitHub release, BDD, metrics on.

### Open Questions
1. Which Rolodex, Suada and GigRadar read APIs exist today, and what does S1 do when one is missing? (S1 research.)
2. How are receptionists isolated: one SQLite file per receptionist plus a registry (recommended) or one database with `receptionist_id` on every row? (S0 design discussion, A2.)
3. What is the minimal approval path for `HOLD_FOR_REVIEW` in S2 before the Janus / Consus queue lands in S3?
4. Which UI stack does the chat front desk use, and does the marketing-site proxy (D5) live in this repo or in the site's repo?
5. What is the standalone operator-facing surface in v1: is a built-in inbox needed before S3? And where does the knowledge graph land: inside S0 or as its own epic next? (S0 design discussion, A1.)
6. Google Calendar push channels expire and need renewal; is polling an acceptable fallback?
7. Call recording, consent and data retention rules for S4 and self-hosted instances.

### Session Notes
The operator accepted every documented recommendation without change at kickoff. At the S0 design gate the direction changed: Cardea is a standalone receptionist first (no customer accounts, billing or metering; no Pantheon attachment), one install runs several separate receptionists each with its own knowledge, and work flows through `dev` with CI and a release per epic. This supersedes the kickoff note that moved tenant isolation and usage metering into v1. All four documented pain points were confirmed as current.
