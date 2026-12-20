---
epic: cardea-s15-calendar-assistants
round_number: 1
source_draft: .pHive/epics/cardea-s15-calendar-assistants/docs/plan.md (commit 76bb375c)
base: origin/dev 5dd853d8
generated: 2026-12-20
reviewer: independent grill agent (no access to the planner's reasoning, only the draft and the code)
unresolved_count: 3   # G2 (Q6), G6 (Q1) and G12 (Q5) wait on the operator; the rest are answered in the revised plan
---

# Grill record: cardea-s15-calendar-assistants, round 1

The draft was read against `.pHive/CONTEXT.md`, `CLAUDE.md`, decisions D1 to D91 and the code on `dev`.
The planner spot-checked the evidence of G1, G6, G7, G8 and G9 in the code before revising
(`src/policy/schema.ts:162-166`, `src/core/main.ts:716-718`, `src/adapters/booking/google/settings.ts:1-3`,
`src/settings/protected.ts:36-41`, `src/knowledge/catalogue.ts:24-29`). Paths are relative to `apps/receptionist/`.

Summary: 14 findings. 4 blockers (G1, G3, G7, G9), 10 should-fix. Each row of section 2 says how the revised plan answers it.

## 1. Findings

**G1. The "already there" table misses the existing multi-calendar busy read (blocker).** The calendar policy already reads busy times from further calendars (`busy_calendars`, "read-only half of D57"; `src/policy/schema.ts:162-166`, `src/core/receptionist-runtime.ts:636-659`). Grants would sit beside it. Fold it into `free_busy` grants with a migration, or say why both stay.

**G2. Install-level calendar accounts partly exist (should-fix).** Install settings already hold a shared concierge Google account (`src/settings/install.ts:54-60`; s10-calendar-plus-tags). PANT-2553 connections, these grants and the concierge would be three owners of one idea.

**G3. A shared concierge connection with `details` leaks between receptionists (blocker).** Granting the concierge connection to two receptionists gives each the other's invitations; today only plus-tag routing keeps them apart (`src/adapters/calendar/google/plus-tags.ts:70-104`). A grant on a shared connection needs a filter applied inside the scoped reader.

**G4. `free_busy` should mean `busy()`, not a stripped `list()` (should-fix).** `uid` and `sequence` survive stripping, and a CalDAV/iCal uid can carry a domain. The contract already has `busy()` returning bare intervals (`src/contracts/calendar.ts:126-127`).

**G5. Other paths that read the calendar (should-fix).** The meetings watcher takes `resolver.get(slug,'calendar')` (`src/core/meetings-watch.ts:56-57`), `status` reads it (`src/core/status.ts:21`), booking `allowSlots` reads busy times. Every consumer needs the scoped reader and its own leak test. Not verified by the grill: dossier and companion calendar writers.

**G6. Booking already writes into a calendar directly (should-fix).** `booking.google` writes bookings to the receptionist's own secondary calendar in the concierge account (`src/adapters/booking/google/settings.ts:1-3`). Q1 must be a three-way choice.

**G7. Templates would set protected keys over API and MCP (blocker).** `knowledge.levels`, `meetings.auto_join`, `meetings.trusted_organisers.*`, `booking.event_type` are protected (`src/settings/protected.ts:5-7,36-41,56-58`); `receptionist.add` asks for approval only for a non-default persona sound (`src/operations/ops/receptionist.ts:28-31`). The draft held back only `may_respond` and the level.

**G8. Templates name levels that do not exist (should-fix).** Default knowledge level ids are `public`, `role`, `receptionist`, `private` and are renamed by the install (`src/knowledge/catalogue.ts:24-29`); there is no `internal` level, and "level" also means capability level.

**G9. Pausing is not a registry flip (blocker).** Channels, meetings, dispatch ticker, voice hooks, comparisons, card retries and public routes take the `ready` list once at boot (`src/core/main.ts:716-718, 787, 847, 872, 883-886, 936-946`); Plivo `resolveLine` checks `ready` (`:1083`). After a restart a paused receptionist's routes are not mounted, so a carrier webhook finds no binding instead of a busy reject, and push channels cannot "store unread".

**G10. The removal drain does not reuse as written (should-fix).** `receptionist.release` and live removal refuse unless the state is `removing`, and `finish` closes the files (`src/core/live-removal.ts:43-54,113-127`; `src/operations/ops/lifecycle.ts:217-221`). Twilio has a `draining` busy reject (`src/adapters/channel/phone-twilio/handlers.ts:966-968`); the planner found Plivo has one too (`src/adapters/channel/phone-plivo/adapter.ts:135`).

**G11. What pause forgets (should-fix).** `replies.approve` (`replies.ts:161`), `booking.approve`/`reschedule` (`booking.ts:105,214`), `dispatch.submit` (`dispatch.ts:136`) and its outcomes webhook, the a2a public agent card (`core/agent-peers.ts:74-75`), `talk.*`/`try.*`, meetings sync polling, the background brain, outbound follow-ups under `book`, retention over every receptionist (`core/main.ts:849-851`), tunnels (not verified).

**G12. Pause over MCP silences the screener (should-fix).** A typed confirmation does not stop a misled AI client (D41); a paused public screener means busy for everyone.

**G13. "Handover" and "outcome" are taken (should-fix).** `handover.*` is with an outside product, and `HANDOVER_OUTCOMES`, `outcomes.list/add` exist (`src/operations/ops/handover.ts:1-3`, `src/handover/store.ts:14`, `src/operations/ops/dispatch.ts:407,444`).

**G14. Sizes, order and testability (should-fix).** Calendar grants is too big (split); pause is undersized; the roster add form should extend the existing browser wizard (`apps/operator-ui/src/wizard/Wizard.tsx`); `receptionistStateField` and the UI enum need `paused` (`src/operations/ops/fields.ts:19`); track A has no end-to-end acceptance of its own.

Note: `meetings.auto_join` defaults to `anyone` (`src/settings/schema.ts:755`); templates narrowing it is good, but it stays a protected key (G7).

## 2. How the revised plan answers each finding

| Finding | Answer in the revised plan | Closes with |
|---|---|---|
| G1 | Table row added; `busy_calendars` folds into `free_busy` grants by migration in s15-calendar-scope | test S15.19 |
| G2 | Recorded as a PANT-2553 planning input: the concierge account becomes one install connection; plan section 2 and Q6 | operator answer Q6 |
| G3 | A grant on a shared connection carries a required filter (plus tag) applied in the scoped reader | test S15.18 |
| G4 | `free_busy` exposes only `busy()`; the scoped reader type has no `list()` for it | test S15.16 (type-level) |
| G5 | s15-calendar-scope lists every consumer; one leak test each | test S15.17 |
| G6 | Q1 rewritten as a three-way choice | operator answer Q1 (open) |
| G7 | A template that sets any protected key or chooses an adapter makes `receptionist.add` over API/MCP a pending approval | test S15.09 |
| G8 | Templates reference default level ids only; "template" added to CONTEXT glossary | test S15.10 |
| G9 | Pause story lists each subsystem with a live stop/start hook; paused routes stay mounted and answer busy; restart test | tests S15.01, S15.06 |
| G10 | Drain extracted into a helper that takes the target state; `finish` does not close files on pause | test S15.05 |
| G11 | Pause story carries a stop/allow/queue table for every operation and job; retention keeps running (data rules still apply) | test S15.07 |
| G12 | Pause over API/MCP runs but notifies the operator at once (D88); whether it should be a pending approval is Q5 | operator answer Q5 (open) |
| G13 | Renamed: "pass" (`pass.rules.*`, `pass.show`), "pass record", audit `receptionist_pass_refused` | n/a (naming) |
| G14 | Grants split into s15-calendar-scope and s15-calendar-grants; pause re-sized large; roster add extends the browser wizard; track A gets its own done-when | epic.yaml |
