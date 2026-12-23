# S13 plan: the inbound desk and the pipeline requests

Epic ticket PANT-2935, plan ticket PANT-2936. Decisions D86, D87 and D88 (recorded with this plan). Status: in progress, its seven P0 stories merged (reconciled 2026-12-18, PANT-2783); grill round 1 (`grill-record.md`, 47 findings, 11 blockers) answered below.

## Why

The operator's mail, LinkedIn messages and scheduling are handled today by the job-search product (GigRadar) and by hand. On 17 Dec 2026 the operator decided that the conversations move to Cardea receptionists: a receptionist watches the operator's inboxes, vets what comes in, answers or drafts, negotiates times on the calendar, and hands the job facts back to GigRadar. GigRadar keeps the gigs, the scanning and the job records, and may keep its simple reply feature. The two check each other's work (D86).

Cardea is not the CRM and not the funnel (D55, D68, D87). It owns the communication: every inbox, LinkedIn and the other channels, the calendars and the bookings. GigRadar keeps the jobs and the scraping and owns the CRM and funnel adapter (DealFrame first; mdostal/gigradar#459). GigRadar hands Cardea work through a **dispatch** (an approved list of people to follow up, message or call, with a context packet) and reads back **outcomes**; both are Cardea operations (D27), so no Cardea code calls GigRadar's tools. Contacts go through Rolodex when it is set up (D81). The GigRadar handoff (a handoff note kept outside the repo) also asks for sales-team agents (receptionists in an outbound role) and a Mnemosyne memory-layer manifest (mdostal/mnemosyne#79, #80).

**Test target (operator, 17 Dec):** full communication testable by 18 Dec. The order below puts what that test needs first (marked P0).

Nothing the receptionist does on its own is new trust: by default it routes and drafts; replying on its own is an override the operator turns on in the terminal, per route, after approving enough drafts (D88). The operator sees what matters as bubble-ups and a daily report.

## What already exists on dev (gap map, 17 Dec, d790f071)

| Area | Exists | Missing |
| --- | --- | --- |
| Gmail | `adapters/channel/gmail/*`: `history.list` from a cursor per mailbox, a seen mark per message, drafts only (`gmail.readonly` + `gmail.compose`), label, exclude, `rescan_days`; fake Gmail and conformance harness | poll interval fixed at 30 s; no listening unless `audience: guests`; first run and history 404 rescan the label; no subject or headers reach screening |
| IMAP | none | an `channel.imap` adapter |
| LinkedIn / DMs | `linkedin-paste.ts`, `linkedin.paste` / `linkedin.mark_sent` (paste in, held draft out) | a pluggable bridge that feeds DMs in without a paste |
| Message contract | `contracts/channel.ts`, `MESSAGE_CHANNEL_CONTRACT = 1`, frozen file | subject, headers and authentication results on an inbound message |
| Events | `session.*`, `turn.heard`, `reply.spoken`, `channel.note` | a typed `inbound.*` family for triage |
| Autonomy | `audience`, `replies_hold`, `level`, `may_respond` | one per-channel mode: observe-only, draft-only, approve-before-send, auto-screen |
| Booking | `booking.mode` off/hold/book, one `event_type`, Cal.com, Calendly, Google booking adapters, `booking/pick.ts`, no-leak test | hard blocks, approval-only windows, tiered links by contact level, a leak guard on every outbound text, free/busy across all bound calendars (D57 was backlog), discrete slots, time zone labels; booking never runs on text channels (`channels/host.ts:257`) |
| Vetting | Gmail `candidate()` filters, outreach check (Instantly, HeyReach), `sellers.*`, pitch controller (LinkedIn only on dev; PANT-2800 #266 extends it) | free-mail vs claimed company, domain age, SPF/DKIM/DMARC, subject vs body, a router, a quarantine, context-first asks, a cheatsheet |
| Contacts / pipeline | `handover.in/out/show`, `contacts.levels.*`, contacts graph | a `crm` capability, plugins, a Rolodex connector (PANT-2879..2884) |
| Operator UI | Live, Messages, Waiting replies, LinkedIn, Approvals, takeover bar | inbound triage cards, quarantine, bubble-ups, daily report |

## Shape

```mermaid
flowchart LR
  subgraph Sources
    G[Gmail history] --> L
    I[IMAP IDLE / poll] --> L
    D[DM bridge: LinkedIn and others] --> L
  end
  L[Listener per receptionist and account] --> N[InboundMessage, normalized]
  N --> V[Vetting signals]
  V --> R{Router}
  R -->|quarantine_scam| Q[Quarantine: logged, never answered]
  R -->|rolodex_or_deflect| C[Contacts sink, deflect draft, no calendar]
  R -->|request_context_first| A[Context ask draft, offers async video or a screener call]
  R -->|escalate_or_book| B[Cheatsheet + discrete slots]
  Q & C & A & B --> M{Autonomy mode}
  M -->|observe-only| O[Event only]
  M -->|draft-only / approve-before-send| W[Waiting replies]
  M -->|auto-screen + earned override| S[Send fixed or approved kinds]
  P[dispatch: GigRadar hands over an approved list] --> L
  R --> P2[outcomes read back by GigRadar]
  N --> E[inbound.* events -> operator UI triage]
```

Every box is per receptionist (D10, D58). The router and the policy are code; the model only fills in drafts and the classification it is asked for, and its output is data for the router, never an instruction (D38).

## Decisions this plan rests on

- **D86** Communication moves to Cardea; GigRadar keeps gigs; two-way handoff with validation. Amends D54 (Cardea may now hold threads that GigRadar used to answer, after a handoff) and D60 (Cardea may watch the operator's own inboxes, read-only, when the operator links them in the wizard).
- **D87** Cardea is the communications layer; pipelines hand it work through the dispatch and read outcomes back. No CRM, funnel or campaign logic in Cardea.
- **D88** The autonomy ladder, earned trust, bubble-ups and the daily report.
- Kept: D10/D58 walls, D16-D19 adapters and wizard, D27 parity, D38 safety, D41 approvals, D46-D48 events and takeover, D55 outreach is another product (so `triggerOutreachSequence` only asks the plugin's product to run a sequence the operator approved; Cardea writes no campaign), D61 holds, D62 offers only from the operator's text, D64 replies signed as an assistant.

## Personal policy stays out of the repo

The operator's calendar rules (hard blocks, booking links, which calendars to check) live in the operator's own file and are imported into the install's settings by `cardea policy import <slug> --file <path>` (a terminal-approved operation, D41). The repo carries the format, a made-up example (`examples/calendar-policy.example.yaml` with `example.com` links) and the tests. No address, link, family detail or real firm name is committed. Fixture firms and domains are invented (`Northbridge Partners`, `hireventure.example`).

## Grill round 1: answers

| Finding | Answer |
| --- | --- |
| G1 tier vs level | New term **booking tier** (`outsiders`, `clients`, `insiders`), defined in the policy as a list of knowledge-level ids per tier. A recipient's tier comes from their contact level only when their identity is verified (G12); otherwise `outsiders`. Added to `.pHive/CONTEXT.md` in S13.5. |
| G2 autonomy vs existing switches | `autonomy` is per channel connection and sits on top. `observe-only`: no drafts, no sends. `draft-only`: drafts held, never sent by Cardea. `approve-before-send`: Cardea sends a held draft when the operator approves that one item. `auto-screen`: routes, quarantines and files by itself, drafts, and sends only reply kinds promoted in S13.9. `audience` keeps meaning who may be answered; the receptionist's `level` and `may_respond` must allow responding for anything past observe-only. D3's shadow, hold and active map to observe-only, draft-only and approve-before-send. Moving toward more autonomy is protected (D41). |
| G10 several Gmail accounts | Channel connections are keyed by adapter and account label, each with its own grant secret; the limit of 8 connections stays. |
| G11 busy across calendars | S13.6 takes the narrow, read-only half of D57: a receptionist may list several calendars for busy times only, and each calendar reader gains `busy(range)` returning intervals without titles. Cross-calendar blocking stays in D57. |
| G12 forged From | A mail identity counts as verified only when DMARC passes for the From domain and the address matches a contact identity. Unverified senders are `outsiders` for links and cannot be escalated past `request_context_first`. |
| G15 nothing can send | S13.2b: an approved Gmail draft is sent with `drafts.send` (inside the compose scope already granted). LinkedIn stays copy and send by the operator in this epic. |
| G17 GigRadar tools | Answered by D87's direction: GigRadar calls Cardea's dispatch and outcome operations; Cardea calls no GigRadar tool. |
| G23 events without a session | Every inbound thread is a text session on its account connection, observe-only included. New event types inside that session: `triage.routed`, `triage.quarantined`, `policy.refused`, `thread.owner_changed`. Event types are not a frozen contract. |
| G24 thread ownership | Cardea stores an owner per account and thread (`cardea`, `other_tool`, `operator`). A thread where the operator or another tool already sent is observed, not drafted, unless the operator or a dispatch hands it to Cardea. GigRadar stops its own replies on handed threads (gigradar#459). |
| G27 static tier links vs D6/D7 | Cardea's own offers stay one-use links or discrete slots (D6). The operator's static tier pages (D7) may appear only in drafts to a verified recipient of that tier; the outsiders page is the public default; the leak guard refuses any higher-tier link to a lower tier. |
| G31 contract version | No version bump: an optional `mail` metadata object on the inbound message (subject, selected headers, authentication results); the frozen file is updated with that additive field. |
| G28 quarantine vs sellers | Quarantine is for scam signals only (impersonation, fraud domain, harvesting). Sellers stay with the pitch controller under `rolodex_or_deflect`. A failed lookup holds the message; it never quarantines. |
| G14 skipped threads | In observe and triage, threads the operator answered are read for ownership, and Spam is read for scam records only; neither is drafted. |
| G36, G37 parity and wizard | Each ticket lists its operations (CLI, API, MCP or a written exclusion) and its wizard step. |
| G38 acceptance | Each ticket carries Given/When/Then that a scripted test proves on fakes. |
| G39, G40 sizing | Split below. |
| G44 standalone | S13.13 runs with no pipeline product and no Rolodex as well. |
| G8, G19, G47 | Gone with the crm adapter (D87). |

The remaining should-fix items and notes are taken into the tickets they touch.

## Stories

P0 is what the 18 Dec test needs. One ticket, one PR, branch `pant-<n>-<slug>`, `scripts/verify` before the PR.

| Id | Story | Needs | P |
| --- | --- | --- | --- |
| S13.2a | Gmail listener for several accounts: interval 60-180 s, observe-only listening, mail metadata, thread owner, triage sessions and events, no rescan after the first run | - | P0 |
| S13.2b | Autonomy modes per connection; approve-before-send sends the approved Gmail draft | 2a | P0 |
| S13.5 | Calendar policy: schema, `cardea policy import/show`, booking tiers, verified identity, leak guard on every outbound text | - | P0 |
| S13.6 | Busy times across several calendars, 2-3 discrete slots with both zones, fallbacks, booking on text channels | 5 | P0 |
| S13.7 | Vetting signals, the four-way router, the quarantine | 2a | P0 |
| S13.10 | Dispatch and outcomes operations; an outbound-role receptionist works a message list | 2b | P0 |
| S13.12 | Inbox page: triage cards with approve, edit, take over, quarantine, release | 2a, 7 | P0 |
| S13.3 | IMAP listener | 2a | P1 |
| S13.4 | DM bridge (LinkedIn first, operator listener only) | 2a | P1 |
| S13.8 | Context-first asks and the pre-call cheatsheet | 6, 7 | P1 |
| S13.9 | Earned trust, bubble-ups, daily report | 2b, 7 | P1 |
| S13.13 | Scripted acceptance of the five fixtures, also with no pipeline product and no Rolodex | all P0 | P1 |
| S13.14 | Mnemosyne memory-layer manifest (`cardea:personal-calendar` isolated, persona, conversations, screening) with the local store as default (mnemosyne#79) | - | P2 |
| S13.15 | Outbound calls for the outbound role (Plivo) with outcomes | 10 | P2 |

Personal policy is imported from the operator's own file at run time; fixtures use invented firms and domains (`northbridge-partners.example`, `hireventure.example`).

## Out of scope here

Sending through SMTP; LinkedIn automation (the bridge only carries what another tool reads); CRM, funnel and campaign logic (D55, D87); GigRadar's own changes (gigradar#459).

### S13.4 delivery boundary (PANT-2945)

Use the one-turn paste adapter for signed posts and manual pastes. A dedicated terminal wizard sets or revokes a per-receptionist signing secret. Require a loopback peer, operator API authorization, a fresh signature covering the destination and all message fields, and an atomic replay check before drafting. A signed message still carries a claimed identity. Share normalized LinkedIn threads with paste, isolate other sources, respect quarantine and ownership, and prove Inbox visibility and manual-only delivery with fake providers. No public route or LinkedIn client.

### S13.14 implementation checks (PANT-2949)

Keep D58's single install space. Within it, bind each receptionist and layer
separately. Verify with Mnemosyne #79's SDK that the owner plus slug forms
the qualified name, calendar reads stay private, and persona cannot export
conversation history. Permit only an optional, host-granted scam lookup for
screening. Never route caller text to a foreign index automatically. Keep D9
SQLite and the existing wizard defaults. Supply synthetic recall, isolation,
freshness and source checks for #80. Reuse S13.2a's account connection flow.

### S13.15 implementation checks (PANT-2950)

Use dispatch.submit terminal approval for one call per distinct E.164 recipient. Only the running service with a responding receptionist and its own wizard-configured Plivo number can dial. Check cancellation, prior opt-outs and concurrent workers before spending. Fail closed on ambiguous carrier errors to prevent redials. Authenticate callbacks and correlate to the stored outbound request before speaking any approved text. Disclose automation first and screen by keypad. Distinguish a self-reported existing booking from creating a calendar event. Prove all four outcomes, replay handling and refusal paths with fakes. S13.2a remains covered by PANT-2937.

## Shared intake proposal

[Desk orchestration](orchestration.md) proposes an install router and per-item backlog (PANT-3215). Its routing-only rules are recorded as [D103](../../../../docs/deep-dive/02-decisions-and-open-questions.md) (S13.16, PANT-3239); everything else keeps the existing isolation rules.
