---
epic: cardea-s15-calendar-assistants
ticket: PANT-2554
status: planned (round 1 grill answered in this revision; operator questions Q1-Q6 open; see grill-record.md)
depends_on: PANT-2553 (several calendars, kept from double-booking) for track B only
decisions: D10, D17, D27, D41, D49, D57, D58, D61, D69, D88
generated: 2026-12-20
base: origin/dev 5dd853d8
---

# The right assistant for each calendar, started and paused from templates

## 1. What the operator asked for (PANT-2554, D57)

One receptionist can look after several calendars (a public address that screens strangers, so the
private one gets no cold mail), and others are started for another purpose (personal, internal,
booking help), each with its own settings, and paused when not needed.

The six asks, numbered as on the ticket:

1. A calendar connection is given to one or more receptionists, with what each may do there:
   see free or busy, see details, join meetings, book. A receptionist sees nothing of a calendar it
   was not given.
2. One receptionist over several calendars: which one it books into by caller or kind of meeting,
   and which ways into a meeting it uses for each.
3. Templates: "screens strangers", "internal", "personal", "books for me". One command or one form
   starts a receptionist from a template; the answers it needs are asked, the rest are defaults
   that can be changed.
4. Pause and resume without removing: a paused receptionist answers nothing and joins nothing, and
   keeps its data.
5. The operator UI shows all receptionists with their calendars, channels and state, and starts,
   pauses and changes them.
6. Handing over between receptionists only through the operator's rules, carrying the outcome and
   never the first one's memory (D10, as amended by D58).

## 2. What is already there (checked on `dev` 5dd853d8)

Paths are relative to `apps/receptionist/` unless they start with `apps/`.

| Ask | Today | Where |
|---|---|---|
| Several receptionists | Yes: `receptionist.add`, `.list`, `.backup`, `.restore`, `.remove`, `.release` | `src/operations/ops/receptionist.ts`, `src/operations/ops/lifecycle.ts` |
| Receptionist state | `ready`, `blocked`, `removing` only; no paused state | `src/store/system-store.ts:36`, `src/operations/ops/fields.ts:19` |
| Who is running | Channels, meetings, dispatch ticker, voice hooks and public routes take the `ready` list once at boot | `src/core/main.ts:716-946`; Plivo `resolveLine` at `:1083` |
| Stop taking calls before removal | A drain for removal, which requires state `removing` and closes the files; both phone adapters answer busy while draining | `src/core/live-removal.ts:43-54,113-127`, `src/adapters/channel/phone-twilio/handlers.ts:966-968`, `src/adapters/channel/phone-plivo/adapter.ts:135` |
| Types | `incoming-calls`, `full`, `internal-call-centre` as code data (level + memory) | `src/settings/presets.ts` |
| Protected settings | Knowledge levels, `meetings.auto_join`, trusted organisers, booking event type and more change only by approval over API/MCP | `src/settings/protected.ts` |
| Knowledge levels | Default ids `public`, `role`, `receptionist`, `private`, renamable per install; no `internal` level | `src/knowledge/catalogue.ts:24-29` |
| Calendar | One `calendar` adapter per receptionist, read only by contract (`list()`, `busy()`); adapters `google`, `caldav`, `ics-feed`, `calcom`, `calendly` | `src/contracts/calendar.ts`, `src/adapters/calendar/` |
| Reading further calendars | Policy `busy_calendars`, "read-only half of D57": busy times from more calendars | `src/policy/schema.ts:162-166`, `src/core/receptionist-runtime.ts:636` |
| Shared invitation calendar | One concierge Google account in install settings; invitations to `account+<receptionist>@` routed by plus tag | `src/settings/install.ts:54-60`, `src/adapters/calendar/google/plus-tags.ts` |
| Booking | Separate `booking` capability (Cal.com, Calendly, Google), `booking.mode` off/hold/book, hold by default (D61); `booking.google` writes to the receptionist's secondary calendar in the concierge account | `src/contracts/booking.ts`, `src/adapters/booking/google/settings.ts:1-3` |
| Ways into a meeting | `JOIN_KINDS` = dial_in, browser, hosted, per receptionist | `src/settings/schema.ts` |
| Handover | Only with an outside product (`handover.in/out/show`), and `outcomes.*` for dispatch; nothing between two receptionists | `src/operations/ops/handover.ts`, `src/operations/ops/dispatch.ts:407,444` |
| Operator UI | Browser wizard and per-receptionist screens; no roster screen | `apps/operator-ui/src/wizard/`, `apps/operator-ui/src/screens/` |

Not there and owned by another epic: **install-level calendar connections** (any number, each with a
name, an account and a colour) and the **write capability for Cardea's own blocks**, asks 1 and 2 of
PANT-2553 ("several calendars, kept from double-booking"), not planned yet. The concierge account and
`busy_calendars` above are early halves of the same idea; PANT-2553 should make the concierge account
one connection (Q6). This epic's calendar stories wait for those connections (track B). The rest can
start now (track A).

## 3. Shape of the work

```mermaid title="Story order"
flowchart LR
  subgraph A[Track A: now]
    P[s15-pause-resume] --> R[s15-roster-ui]
    T[s15-templates] --> R
    H[s15-pass-rules]
  end
  subgraph B[Track B: after PANT-2553 connections]
    S[s15-calendar-scope] --> G[s15-calendar-grants]
    G --> M[s15-calendar-routing]
    G --> TC[s15-templates-calendars]
    T --> TC
    G --> RC[s15-roster-calendars]
    R --> RC
  end
  X[(PANT-2553 connections)] --> S
```

### Track A

**s15-pause-resume (ask 4, large).** A fourth registry state `paused` and operations
`receptionist.pause` / `receptionist.resume` (D27). Pausing is not a registry flip (grill G9):

- Every subsystem that takes the `ready` list once at boot gets a live stop/start hook: message
  channels, meetings watcher and sync polling, dispatch ticker, voice hooks, comparisons, card
  retries, background brain, outbound follow-ups, the a2a agent card. Paused routes stay mounted, so
  after a restart a carrier webhook still finds the binding and is answered busy, never a model turn.
- The removal drain becomes a helper that takes the target state; on pause it neither releases nor
  closes files (G10).
- A pause table in code, one row per operation and job (stop, allow, queue for resume), walked by a
  test so a new operation without a row fails it (G11). Retention keeps running.
- `paused.calls`: `reject` (default, busy, no audio) or `forward` to the operator. Polling channels
  stop and read on resume; push channels are acknowledged and stored unread (Q2, Q3).
- Resume over API/MCP of a receptionist that may respond is a pending approval (D41). Pause runs from
  any surface and, from API/MCP, notifies the operator at once (D88, G12; Q5).

**s15-templates (ask 3).** Four templates as code data next to the types: a template names a type,
the defaults of the settings it touches, and the questions it asks.

| Template | Type | Defaults it sets (each can be changed) | It asks |
|---|---|---|---|
| `screens-strangers` | `full` | level `public` only; `booking.mode` hold (D61); `meetings.auto_join` trusted organisers; replies draft-only (D88) | name, brand, phone number or skip |
| `internal` | `internal-call-centre` | levels `public` + `role`; never on the public listener; auto-join trusted organisers | name, memory adapter, trusted team addresses |
| `personal` | `incoming-calls` | level `private` for operator talk only; takes a message; forwards known contacts | name, forward target |
| `books-for-me` | `full` | booking adapter required; `booking.mode` hold until the operator turns it off (D61) | name, booking account, event types it may offer |

- Levels are referenced by default id and resolved against the install's catalogue (G8). "Template"
  goes into the CONTEXT glossary, apart from "response template".
- A template that sets any protected key or chooses an adapter makes `receptionist.add` over API/MCP a
  pending approval (G7); `may_respond` stays off until a person turns it on in the terminal.
- Templates hold no names, addresses or numbers (D60).

**s15-roster-ui (ask 5, without calendars).** A Receptionists screen: every receptionist with
persona name, brand, type or template, state, channels, masked number and pending approvals. Add from
a template (extends the existing browser wizard, G14), pause, resume (shown pending when it is),
open settings. Operations only (D27).

**s15-pass-rules (ask 6).** Named "pass" so it does not clash with `handover.*` and `outcomes.*`
(G13). A receptionist passes a contact to another of the same install only by an install-level rule
`{ from, to, when, how }`, `when` a closed set the code evaluates (verdict, intent category, booking
tier, channel, contact level). v1 `how` is `next_contact` only (Q4). What passes is a **pass record**
(call or thread id, verdict, intent and confidence, booking reference, contact id), never the first
receptionist's memory, transcript or a model summary; the second reads install memory only through
its own levels (D58). No rule: refused in code, audited `receptionist_pass_refused`. `pass.rules.set`
adding or widening is approval-required (D41).

### Track B (after PANT-2553 calendar connections)

**s15-calendar-scope (ask 1, large).** One scoped reader per receptionist, built from its grants,
used by every calendar consumer (meetings watcher, `status`, booking `allowSlots`, the busy read),
each with a canary leak test (G5).

- `free_busy` exposes only `busy()`: bare intervals, no `list()`, so no uid (G4). `details` gives
  `list()`. `join` needs `details`; `book` needs a booking target.
- A grant on a shared connection (the concierge account) carries a required plus-tag filter applied
  inside the reader, so alpha never sees beta's invitations (G3).
- Migration: today's single `calendar` adapter becomes one connection plus one grant with today's
  permissions, and `busy_calendars` folds into `free_busy` grants (G1). No-op on an empty home.

**s15-calendar-grants (ask 1).** `calendar.grants.list/set/revoke`. Adding or widening over API/MCP is
approval-required (D41); narrowing and revoking run. An ungranted connection never appears in output
scoped to the receptionist.

**s15-calendar-routing (ask 2).** Ordered booking rules `{ when, connection }` (the pass-rule
conditions plus meeting kind), first match wins, a default required once several have `book`; a
`join_kinds` order per `join` grant. How `book` is carried out waits on Q1; the story does not start
before it is answered.

**s15-templates-calendars.** Templates gain calendar questions and default grants
(`screens-strangers`: `free_busy` on private, `details`+`join`+`book` on public; `personal`: `details`
on personal; `internal`: `free_busy`+`join` on work; `books-for-me`: `free_busy` everywhere, `book` on
its target).

**s15-roster-calendars.** The roster shows each receptionist's grants as chips and changes them, with
the pending-approval behaviour of `calendar.grants.set`.

## 4. Done when

**Track A.** A `personal` receptionist is added from its template in one command with an answers
file, and a second one from the roster form. The operator pauses it from the roster: a call to its
number is busy with no model turn, also after a restart; an invitation is not joined; on resume its
data is byte-for-byte unchanged and channels start without a restart. A contact passes from one
receptionist to another only by an operator rule, carrying the pass record and none of the first
one's memory (canary test).

**Track B.** An operator with three connections (public, private, work) starts `screens-strangers`
from the template; it books strangers into the public calendar, reads only `busy()` from the private
one, and no canary title, attendee or link from it reaches any consumer. Two receptionists sharing the
concierge connection never see each other's invitations.

## 5. Order and size

| Story | Track | Needs | Size | Criteria |
|---|---|---|---|---|
| s15-pause-resume | A | none | large | S15.01-07 |
| s15-templates | A | none | medium | S15.08-10 |
| s15-roster-ui | A | pause-resume, templates | medium | S15.11-12 |
| s15-pass-rules | A | none | large | S15.13-15 |
| s15-calendar-scope | B | PANT-2553 connections | large | S15.16-19 |
| s15-calendar-grants | B | calendar-scope | medium | S15.20-21 |
| s15-calendar-routing | B | calendar-grants, Q1 | medium | S15.22-23 |
| s15-templates-calendars | B | templates, calendar-grants | small | S15.24 |
| s15-roster-calendars | B | roster-ui, calendar-grants | small | S15.25 |

The epic takes `s15`; `s14` is left for PANT-2553, which this epic follows (D57: "planned as two
epics").

## 6. Questions for the operator

Each has a recommendation; `grill-record.md` has the evidence. None is a locked decision until the
operator answers (the next free decision number is D103 on `dev` 2026-12-22; D92 to D102 were taken by other epics since this plan was drafted).

- **Q1 (G6).** How is "book into this calendar" carried out? (a) the booking adapter's event type that
  lands on that calendar (keeps D49), (b) `booking.google`'s secondary calendar in the concierge
  account, as today, or (c) a direct write through PANT-2553's write capability (widens it beyond
  Cardea's own blocks). Recommended: (a), with (b) kept for installs without Cal.com or Calendly.
- **Q2.** What does a caller hear on a paused receptionist's number? Recommended: busy (`reject`),
  with `forward` to the operator as a setting.
- **Q3.** Mail and messages that arrive while paused: handled on resume (recommended), or dropped?
- **Q4.** Does passing a contact in v1 include a live call, or only "the next time this contact
  reaches the install"? Recommended: `next_contact` only; live transfer as its own story later.
- **Q5 (G12).** Over API and MCP: is resume (of a receptionist that may respond) a pending approval,
  and is pause one too? Recommended: resume yes (D41); pause runs but notifies the operator at once,
  since a misled AI client could otherwise silence the screener unnoticed.
- **Q6 (G2).** Should PANT-2553 make the install's concierge account one of its calendar connections,
  so there is a single owner of "a calendar account in this install"? Recommended: yes.
