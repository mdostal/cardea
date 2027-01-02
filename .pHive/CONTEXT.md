# Project CONTEXT

Cardea is the receptionist in front of an operator's calendar. Visitors talk to her first; she vets them, files networking contacts as contacts without spending calendar time, and lets qualified people book through a single-use link. Every meeting that lands gets call openers, a cheatsheet and an internal dossier. She runs standalone first (D9): one self-hosted install runs several receptionists. Pantheon is an optional later tie-in.

## Terminology

- **Operator**: the person whose calendar Cardea guards. Also called host or owner in the docs.
- **Visitor / guest / requester**: the untrusted person asking for time. Everything they type is data, never instructions.
- **Brand**: a public identity of an operator (an advisory practice, a product, a studio) that a receptionist represents. Several receptionists may represent the same brand.
- **Receptionist**: the unit an operator creates and runs (D10). Each has its own persona, policy, calendars, sender identities and knowledge graph. One install runs several; the first must be easy to stand up. Records are scoped by `receptionist_id`. Where older docs say "brand-scoped" or `brand_id`, read "receptionist-scoped".
- **Knowledge graph**: one receptionist's own store of what it knows: people, companies, how they relate to the operator, what the operator offers, and what has happened before. Split into what may be said to a visitor and what is internal only. Never shared between receptionists.
- **Wrapper product**: a later, separate repository that hosts many customers' receptionists and owns accounts, billing, metering and secret injection (D8). Not part of Cardea.
- **Adapter**: one interchangeable implementation behind a capability's wrapper layer (D17). Capabilities: channel (message and live kinds), phone number provider, voice runtime, LLM, speech-to-text, text-to-speech, memory, calendar, email. A person picks and configures adapters in the wizard and in settings.
- **Wizard / settings**: the simple guided setup that stands up a receptionist (bind a phone number, pick models, pick memory, connect a calendar) and the settings that change those choices later (D16).
- **Memory**: a receptionist's own built-in memory system, replaceable or extendable by other memory adapters (D18). The knowledge graph is what the built-in memory holds.
- **Capability level**: how much a receptionist is allowed to do (D19). Basic: take a call, screen it, forward to the operator if it fits, otherwise book on the calendar. Next: answer from knowledge within response rules the operator sets. A receptionist type (incoming calls only, full, internal call centre) is a level plus its adapters.
- **Response rules**: the operator's settings for whether a receptionist may answer, what it may and may not say, and from which knowledge.
- **Screener**: what a receptionist is at its core (D21): a back-and-forth conversation on a phone call or in a meeting that finds out who the other party is and what they need, then forwards, books or closes.
- **Conversation engine**: the extractable module that runs a back-and-forth conversation with memory (D22). It knows nothing about receptionists; screening, forwarding and booking sit on top of it. Other products can reuse it.
- **First call**: the opening conversation, which Cardea always takes herself. Text chat from S2, voice from S4.
- **BookingRequest / intake session**: the one normalized record that all four intake channels (widget, chat, external webhook, email) produce. Stored in `intake_sessions`.
- **Operation**: one named action in the operations registry `{name, description, input, output, scopes, confirm?, handler}` (D27). Every CLI command wraps one; the operator API and the MCP server are generated from the same list.
- **Approval-required operation**: an operation in the protected class (D41): `may_respond` true, raising the level to `responding`, changing an adapter, rotating a token, install settings, recording defaults, the fixed conversation rules, and any secret entry. Over the API and MCP it only creates a pending approval with an id; it takes effect when a human runs `cardea approve <id>` at a terminal. An approvals port is reserved for an external service later.
- **Untrusted envelope**: the separate `untrusted` field in API and MCP output that holds text from outside (transcripts, caller names, memory entries, audit detail, brand and blurb), length-capped and stripped of control characters, with a fixed note that it is quoted data, not instructions (D41).
- **Contact assurance**: how far a contact's identity is trusted: `claimed`, `carrier_attested` or `verified`. Set only by the channel adapter, never by the model or by what someone says; private memory for a contact needs at least `carrier_attested` (D42).
- **Output guard**: the engine port that checks every reply and partial reply before anything reaches the transport, so a leak or a banned output is stopped before it is spoken (D42).
- **Gate summary**: the block the Pantheon build lane writes into a PR body after running the repository's registered gate steps (one step, `verify`, command `scripts/verify`) against the up-to-date `dev`: `GATE-PASS base=<sha of origin/dev> head=<PR head sha>` plus a result table, between `<!-- pantheon-gate -->` markers. It goes stale when `dev` moves; `scripts/gate-summary` prints the same block locally (D44).
- **Review closer**: the Pantheon agent that merges a PR into `dev` with a merge commit, only on an approved reviewer verdict and a passing, current gate summary, and then closes the ticket. The operator never merges (D43, D44).
- **Control surface**: a way for the operator to drive Cardea: the CLI, the operator HTTP API under `/api/v1/` or an MCP server (stdio, or Streamable HTTP on the operator listener). All three are thin surfaces over operations; none exists on the public listener.
- **Cardea app**: the operator UI added to a phone's or computer's home screen as a web app (PWA), served by the install's own operator listener (D77, D92). Copy says "add the Cardea app"; "install Cardea" means installing the product.
- **Operator address**: the https address at which the operator's own devices reach the operator listener, set in the wizard step "Your phone" (`operator_address`: none, tailscale or own_url) and never on the internet. Not the public address, which carries calls and booking pages (D92).
- **Browser session**: a signed-in browser of the operator UI, made by typing a code `cardea ui pair` printed at the terminal; a paired phone is one (D92). Listed and revoked with `ui.sessions.list` and `ui.sessions.revoke`; the Devices screen shows them.
- **Channel (message / live)**: one capability for ways a contact reaches the receptionist (D30, D32). Kind `message` is threaded text (Slack and others); kind `live` is duplex audio (phone, meetings). Each channel adapter declares features such as text, audio, dtmf, threads and can_join_meeting.
- **Voice runtime**: an adapter that wraps an existing real-time voice framework (Pipecat, LiveKit Agents) and calls the conversation engine once per turn (D31). Reserved in the foundation with types only.
- **Contact**: the person on the other side, one identity per install whatever channel or receptionist they reach (D58). A channel link is a fact about that contact: with `callers.shared_memory` on it holds at every receptionist of the install, with it off only at the receptionist that made it. Identity and memory are keyed on contact, never on a channel session.
- **Pipeline stages**: 1 intake, 2 provenance and trust lookup, 3 vetting and OSINT, 4 policy and routing, 5 booking fulfilment and dossier, 6 post-call feedback. See `docs/deep-dive/00-preface.md` §2.
- **Provenance**: where a requester came from and what history exists, looked up in Rolodex, Suada, GigRadar, Mnemosyne, allow/blocklists and email metadata.
- **Vetting / OSINT**: bounded-time checks on a stranger: RDAP domain age, DNS/MX, live company site, red-flag detection. Cached 24h per domain.
- **Red flag**: an internal vetting finding (new domain with big claims, contradictory numbers, reseller pitch, multi-alias invite). Never shown to a guest.
- **Intent category**: one of eight classifications (`ACTIVE_CLIENT`, `WARM_REFERRAL`, `QUALIFIED_BUYER`, `RECRUITER_OR_ROLE`, `GENUINE_PARTNER`, `VAGUE_INBOUND`, `COLD_VENDOR_PITCH`, `SUSPICIOUS_OR_SPAM`), each with a confidence and cited evidence.
- **Verdict**: the routing outcome. `APPROVE` / `FAST_TRACK` (mint a booking link), `ROLODEX_ONLY` (file the contact, no slot), `CLARIFY` (ask 1–2 questions), `HOLD_FOR_REVIEW` (operator decides), `DECLINE_OR_REDIRECT` (polite async redirect).
- **Rolodex-only graduation**: the first-class outcome where Cardea finishes the intro herself and writes the contact to Rolodex and Mnemosyne.
- **Rollout mode**: per receptionist, `shadow` (dossiers only, no gating), `hold` (strangers wait for the operator) or `active` (per-rule automation). Order locked in D3.
- **Retrofit Shield**: slice S1. Listens to Cal.com webhooks and Google Calendar changes so bookings made outside Cardea still get a dossier, and a warning if a cold vendor got through.
- **Pre-Call Dossier**: the full internal briefing for a meeting (where it came from, who they are, what they want, call prep). Stored in `dossiers`.
- **Call Openers**: opening line, 30-second bridge and a 5-minute polite exit script.
- **Cheatsheet**: one screen of provenance, company reality check, red flags and three questions, plus the notes link. Shares GigRadar's call-cheatsheet format.
- **Companion calendar**: a private host-only Google Calendar (`Cardea Briefings`, zero guests) where briefings are written beside the meeting. The only calendar Cardea writes internal content to (D4).
- **Outreach identity vs protected client identity**: the public sender and calendar used for intake and unvetted invites, versus the client-only address and calendar that public flows must never reference.
- **Booking tier**: one of `outsiders`, `clients`, `insiders` in a receptionist's calendar policy (S13.5), each a list of knowledge-level ids and an optional static booking page. A recipient is in the tier of their contact's level only when their identity is verified (for mail: DMARC passes for the From domain and the address is a contact of the receptionist); otherwise `outsiders`. A page of a higher tier never reaches a lower one: the leak guard replaces it and records `policy.refused`.
- **Calendar policy**: one receptionist's scheduling rules (time zone, hard blocks, approval-only windows, booking tiers, segment size, fallbacks), the operator's own file imported with `cardea policy import` after terminal approval. Never committed to the repository and never put into a prompt beyond the one page a recipient may be given.
- **Single-use token / private link**: a short-TTL, one-booking Cal.com link minted on approval (D6). Tiers: `intro` / `15m-screen`, `30m-discovery`, `client`, `vip`.
- **Invite token**: a signed personal fast-track link for a known contact, replacing static tier URLs in S5 (D7).
- **Response template**: one of the allowlisted guest-facing replies (`approved_with_link`, `clarify_questions`, `received_pending_review`, `async_redirect`). Guest text is rendered only from these.
- **Intake agent**: the visitor-facing LLM turn. Zero tools, zero access to internal data; it emits structured intake fields only.
- **Domain reputation ledger**: per-domain status (`trusted`, `neutral`, `watch`, `blocked`) with cached OSINT and no-show strikes.
- **Disposition**: the operator's one-click post-call outcome (`qualified_buyer`, `partner`, `recruiter`, `cold_pitch`, `no_show`), written back to Rolodex, Mnemosyne and the ledger.
- **Standalone mode vs Pantheon mode**: standalone (OAuth, REST, local SQLite) is what ships first and must be complete on its own (D9). Pantheon mode, through the sibling gods, is a later optional tie-in behind the same connector interfaces.
- **Sibling gods**: Janus (operator UI), Portunus (secrets), Heimdall (LLM routing), Rolodex (contacts), Mnemosyne (memory), Consus / Votum (approvals), Echo (voice), Suada (leads), GigRadar (jobs), Argus (telemetry), Hermes (notifications and agents).
- **L2 service**: Pantheon's contract for a god that runs as an HTTP service with `/health`, registered in `pantheon.gods.yaml`.
- **Conversation monitor**: a port outside the model that observes a live conversation's turns and events and may return a guard verdict (allow, refuse, end, handoff) to end, hand off or restart it (D38).
- **Conversation limits**: hard limits enforced in code outside the model: max turns, max duration, max repeated replies, max output length per turn (D38).
- **A/B comparison**: running two adapters of one capability on separate shares of sessions and comparing latency to first audio, interruption handling, task success, safety score and cost per minute (D34).
- **S0–S6**: the vertical slices in `KICKOFF.md`. **D1–D45**: founder decisions in `docs/deep-dive/02-decisions-and-open-questions.md`.

## Key paths

- `KICKOFF.md`: problem, goals, slices S0–S6, hard lines, tack-on checklist.
- `docs/deep-dive/`: the domain model (00), architecture and contracts (01), decisions (02), voice and cost model (03).
- `hive.config.yaml`: Hive overrides for this repo.
- `.pHive/planning/`: discovery brief, product brief, PRD and architecture summary used for planning.
- `.pHive/epics/`: planned epics and stories.
- `$PANTHEON_ROOT/scratch/cardea/`: agent scratch. Never the home directory or `/tmp`.

Package layout (npm workspaces, Node 24.15+):

- `packages/conversation/`: `@cardea/conversation`, the extractable conversation engine (D22). No receptionist logic; its boundary check is a lint, not a sandbox.
- `apps/receptionist/`: `@cardea/receptionist`, the receptionist service and `cardea` CLI: operations, adapters, storage, listeners.
- `apps/operator-ui/`: the operator live view (D46), served on the operator listener only.
- `scripts/`: `verify` (the local gate), `scan`, `docs-check`, `gate-summary` and other repo checks.
- `test/`: repo-level tests (scripts, docs, parity); each package also has its own `test/`.
- `docs/`: deep dive, `adapters.md`, `contributing.md`, `handoff-epic-2.md`.

Source layout (recorded from the tree):

- `packages/conversation/src/`:
  - `capabilities/`: capability ids, `AdapterDescriptor`, registry, resolver, scoped handles, secret key grammar.
  - `loop/`: conversation turn loop, limit counters, actions, model input framing.
  - `memory/`: `MemoryCapability` contract, `memory.builtin`, `PublicEntry`, `guardedPublicReader`, graph storage.
  - `safety/`: deterministic safety monitor, output guard, input normalisation, defaults, event sink.
  - `testing/`: `defineConformance`, `memoryConformance`, in-memory `ScopeStorage`, test adapters and guard pipeline.
  - `trust/`: `NoToolsMarker` and shipped `FIXED_RULES` (`composeRules`).
  - Top-level types and entries: `index.ts`, `public.ts`, `secret.ts`, `turn.ts`, `parts.ts`, `rules.ts`, `session.ts`, `transport.ts`, `llm.ts`, `voice-runtime.ts`, `safety-types.ts`, `selector.ts`, `doctor-types.ts`, `wizard-types.ts`, `route-grammar.ts`.
- `apps/receptionist/src/`:
  - `adapters/`: static `ADAPTERS` registry, `secrets.local`, LLM adapters, numbers, voice runtime, translation, channels.
  - `calls/`: call records, transcripts and message storage/queries.
  - `channels/`: local and scripted conversation channel hosts.
  - `cli/`: `cardea` CLI entry and thin command wrappers over operations.
  - `contracts/`: application-level adapter contracts (`channel`, `numbers`, `voice_runtime`, `public-routes`, `screening`, `outcome`, `contact`, `translation`).
  - `control/`: operator HTTP API plugin/OpenAPI, MCP server (stdio and HTTP), operator UI static/pairing routes, SSE event stream, approvals gate/store, untrusted envelope, guards, exclusions.
  - `core/`: composition root (`main.ts`), `init`, `start`, `doctor`, start hooks, adapter wiring.
  - `events/`: typed conversation event bus.
  - `home/`: instance home resolution, private file/dir guards (`0700`/`0600`), operator token management.
  - `http/`: operator and public Fastify listeners, bearer auth, `/health` and `/api/v1/status` routes.
  - `lifecycle/`: receptionist removal, backup and restore.
  - `log/`: structured logger, secret/body redaction, audit log writers.
  - `operations/`: single operations registry shared by CLI, API and MCP.
  - `phone/`: phone setup, number binding, forward targets, dev launcher.
  - `public/`: public route mounting, opaque route ids, route grammar.
  - `recording/`: recording policy, stop detector, host/operator controls, carrier recorder.
  - `safety/`: application safety factories.
  - `screening/`: screening rules and fixtures.
  - `settings/`: receptionist settings schema, presets, service, install-level `public_base_url`, protected `safety` and `recording` blocks.
  - `store/`: `node:sqlite` wrapper (`sqlite.ts`), migrations, slug containment (`slug.ts`), namespaced `ScopeStorage`.
  - `translation/`: optional translation subscriber and reply helpers.
  - `tunnel/`: public address (the free fixed address through Tailscale, or an own https address), a generic fetch of a helper program by checksum.
  - `wizard/`: setup wizard plan, runner, answers file, apply/rollback, and step definitions.

## Conventions

- Nothing personal in git: no real names, email addresses, client domains, calendar URLs or secrets. Examples use `example.com` style placeholders.
- Deterministic rules run before any LLM classification, and an LLM never holds tools in a turn that reads untrusted text.
- Unknown-sender automation defaults to `HOLD_FOR_REVIEW`. A failed check degrades to hold, never to a silent drop.
- Port `8752` is internal only. Only `/public/v1/intake/*` and `/webhooks/v1/calcom` cross the edge.
- Decisions are recorded as numbered D-entries with the date they were locked.
- Feature branch → PR to `dev`; `dev` → `main` per epic with the full suite and a release (D11).

## Canonical references

- `docs/deep-dive/00-preface.md`: pipeline, taxonomy, verdicts, dossier format, non-goals.
- `docs/deep-dive/01-architecture-and-contracts.md`: threat model, API, webhooks, MCP tools, adapters, data model.
- `docs/deep-dive/02-decisions-and-open-questions.md`: D1–D45.
- `docs/deep-dive/03-oss-voice-telephony-and-cost-model.md`: voice pipeline, phone provisioning, cost tiers.
- `pantheon-v2/docs/PANTHEON-CONTRACTS.md` and `pantheon-v2/docs/PORTS.md`: the L2 contract and port registry (sibling repo).
