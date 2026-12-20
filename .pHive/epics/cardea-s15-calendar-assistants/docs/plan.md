---
epic: cardea-s15-calendar-assistants
ticket: PANT-2554
status: planned (round 1 grill open; see grill-record.md)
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

| Ask | Today | Where |
|---|---|---|
| Several receptionists | Yes: `receptionist.add`, `.list`, `.backup`, `.restore`, `.remove`, `.release` | `src/operations/ops/receptionist.ts`, `src/operations/ops/lifecycle.ts` |
| Receptionist state | `ready`, `blocked`, `removing` only; no paused state | `src/store/system-store.ts:36` |
| Stop taking calls before removal | A drain exists for removal: refuse new calls, let calls end, then cut | `src/lifecycle/service-drain.ts` |
| Types | `incoming-calls`, `full`, `internal-call-centre` as code data (level + memory) | `src/settings/presets.ts`, `src/settings/schema.ts:65` |
| Calendar | One `calendar` adapter per receptionist (`adapters.calendar`), read only by contract (no write method); adapters `google`, `caldav`, `ics-feed`, `calcom`, `calendly` | `src/contracts/calendar.ts`, `src/adapters/calendar/` |
| Booking | Separate `booking` capability (Cal.com, Calendly, Google), `booking.mode` off/hold/book, hold by default (D61) | `src/contracts/booking.ts`, `src/settings/schema.ts:483-522` |
| Ways into a meeting | `JOIN_KINDS` = dial_in, browser, hosted, per receptionist | `src/settings/schema.ts` (`JOIN_KINDS`) |
| Shared invitation calendar | s10 plans one concierge account routing `account+<receptionist>@` invitations by plus tag | `.pHive/epics/cardea-s10-live-meetings/stories/s10-calendar-plus-tags.yaml`, `src/adapters/calendar/google/plus-tags.ts` |
| Handover | Only with an outside product (`handover.in`, `handover.out`, `handover.show`); nothing between two receptionists of one install | `src/operations/ops/handover.ts` |
| Operator UI | No roster screen; screens are per receptionist | `apps/operator-ui/src/screens/` |

Not there and owned by another epic: **install-level calendar connections** (any number, each with a
name, an account and a colour) and the **write capability for Cardea's own blocks**. Both are asks 1
and 2 of PANT-2553 (epic "several calendars, kept from double-booking"), which is not planned yet. This
epic's calendar stories build on that, so they wait for it (track B). Everything else can start now
(track A).

## 3. Shape of the work

Two tracks. Track A needs nothing new from other epics. Track B needs PANT-2553's calendar
connections to exist on `dev`.

```mermaid title="Story order"
flowchart LR
  subgraph A[Track A: now]
    P[s15-pause-resume] --> R[s15-roster-ui]
    T[s15-templates] --> R
    H[s15-handover-rules]
  end
  subgraph B[Track B: after PANT-2553 connections]
    G[s15-calendar-grants] --> M[s15-calendar-routing]
    G --> TC[s15-templates-calendars]
    T --> TC
    G --> RC[s15-roster-calendars]
    R --> RC
  end
  X[(PANT-2553 connections)] --> G
```

### Track A

**s15-pause-resume (ask 4).** A fourth registry state, `paused`, next to `ready`, `blocked` and
`removing`, with a migration and audit kinds `receptionist_paused` / `receptionist_resumed`.
Operations `receptionist.pause` and `receptionist.resume` on CLI, API and MCP (D27).

- Pausing narrows what the install does, so it runs from any surface with a confirmation. Resuming a
  receptionist whose `may_respond` is true gives answering back, so over the API and MCP it only
  creates a pending approval (D41); from the terminal it runs with a confirmation.
- Pausing reuses the removal drain: the service refuses new calls, lets calls in progress end for the
  drain time, then ends what is left. Nothing is deleted.
- While paused, in code and not in the prompt: no inbound call is answered by a model turn, no
  meeting is joined (auto-join skips it, an explicit `meetings.join` is refused), no message channel
  replies or sends, no dispatch item is worked, no booking is made. Its files, memory, contacts,
  settings and number binding stay as they were. `backup`, `restore`, `remove` and every read
  operation still work.
- What a caller hears on a paused receptionist's number is a setting (`paused.calls`):
  `reject` (default; the carrier answer is busy, no audio from Cardea) or `forward` to the
  operator's forward target, if one is set. No model is involved in either. (Grill G3.)
- Message channels stop polling while paused; mail stays in the mailbox and is read on resume.
  Push channels (Slack events and other webhooks) are acknowledged and stored unread, and nothing
  replies to them. (Grill G4.)
- `receptionist.list` and `status` show `paused` and since when.

**s15-templates (ask 3).** Four templates as code data, layered on the existing types rather than
replacing them: a template names a type (and so a level and memory), plus the defaults of the
settings it touches, plus the questions it must ask.

| Template | Type | Defaults it sets (each can be changed) | It asks |
|---|---|---|---|
| `screens-strangers` | `full` | public knowledge level only; `booking.mode` hold (D61); meetings `auto_join: trusted_organisers`; reply routes draft-only (D88) | name, brand, phone number or skip, which calendar it guards |
| `internal` | `internal-call-centre` | internal knowledge levels; never on the public listener; auto-join `trusted_organisers` | name, memory adapter, which team addresses are trusted |
| `personal` | `incoming-calls` | private level for operator talk only; takes a message; forwards known contacts | name, forward target |
| `books-for-me` | `full` | booking adapter required; `booking.mode` hold until the operator turns it off (D61) | name, booking account, event types it may offer |

- `cardea receptionist add --template <id>` asks only the template's questions in the terminal,
  or reads them from an answers file (the wizard's answers grammar, `answers.example.yaml`). With no
  template, `receptionist.add` works as today.
- Operations `templates.list` and `templates.show` (read, all surfaces). Creating from a template
  over the API or MCP is the same `receptionist.add` operation and keeps its existing scopes; any
  protected setting a template would turn on (`may_respond` true, a responding level) is never set by
  the template: it stays off and is turned on by a person in the terminal (D41, `presets.ts` already
  does this for types).
- The operator UI form is the same questions (s15-roster-ui).
- Templates never hold names, addresses or numbers (D60); they live in
  `src/settings/templates.ts` next to `presets.ts`.

**s15-roster-ui (ask 5, without calendars).** One operator UI screen, Receptionists: every
receptionist of the install with its persona name, brand, type or template, state (ready, paused,
blocked, removing), channels with their state, phone number (masked as elsewhere) and the count of
pending approvals. Actions: add from a template (the s15-templates form), pause, resume (a pending
approval when it needs one, shown as such), open its settings. `receptionist.list` gains the fields it
needs; the screen calls operations only, like every other screen (D27).

**s15-handover-rules (ask 6).** A receptionist may pass a contact to another receptionist of the
same install only when an operator rule says so.

- Rules live in install settings (one list, not per receptionist, so both sides see the same rule):
  `{ from, to, when, how }`, where `when` is a closed set of conditions the code evaluates
  (verdict, intent category, booking tier, channel, contact level) and never free text a model
  matches, and `how` is `next_contact` (the next time this contact reaches the install, `to` takes
  them) or `call_transfer` (a live call is passed now). Adding or widening a rule is
  approval-required (D41).
- What passes is an **outcome record**: the call or thread id, the verdict, the intent category with
  its confidence, the booking reference if any, and the contact id. Never the first receptionist's
  own memory, its transcript text or a model-written summary. The second receptionist reads the
  contact's install memory only through its own knowledge levels, as it already would (D58).
- `call_transfer` reuses the live channel: the second receptionist starts a fresh conversation on the
  same call with its own persona and greeting; the first one's turn history is not given to it.
  (Grill G7: confirm this is wanted for v1, or ship `next_contact` only.)
- A handover with no matching rule is refused in code and recorded as `handover.refused`.
- Operations `handover.rules.list`, `handover.rules.set` (approval-required), and the handover shows
  in both receptionists' call records.

### Track B (after PANT-2553 calendar connections)

**s15-calendar-grants (ask 1).** A grant ties one install calendar connection to one receptionist
with a set of permissions: `free_busy`, `details`, `join`, `book`.

- Enforced where the receptionist's calendar reader is built, not in the prompt: a receptionist
  gets a scoped reader over exactly its granted connections. With `free_busy` only, every event
  arrives with empty `text`, no `attendees`, no `organiser` and no `conference`; only times and
  status. Without `details` the meeting join path cannot see a conference link, so `join` requires
  `details`. `book` requires a booking target for that connection (see s15-calendar-routing).
- A connection with no grant to a receptionist does not exist for it: not in its reader, not in its
  free times, not in its settings view, not in API output scoped to it.
- Operations `calendar.grants.list`, `calendar.grants.set`, `calendar.grants.revoke`. Adding a grant
  or widening its permissions is approval-required (D41); narrowing and revoking are not.
- Migration: a receptionist's present single `calendar` adapter becomes one connection plus one grant
  with the permissions it has today (`details`, `join`; `book` only if it has a booking adapter), so
  nothing changes for an existing install. The migration is a no-op on a home that has none.

**s15-calendar-routing (ask 2).** For a receptionist with several granted calendars:

- **Booking target by caller or meeting kind:** an ordered rule list per receptionist,
  `{ when, connection }`, with the same closed `when` conditions as handover rules plus the meeting
  kind (event type or length). First match wins; no match falls back to the receptionist's default
  connection, which is required once it has more than one with `book`.
- **Ways in per calendar:** each grant with `join` may set its own `join_kinds` order (a subset of
  `JOIN_KINDS`), overriding the receptionist's default; for example browser for the work calendar,
  dial-in for the personal one.
- Free times: PANT-2553 ask 7 makes free times come from all calendars a receptionist is given. This
  story only states which connections count: the ones granted with `free_busy` or `details`.
- How "book into a calendar" is carried out depends on PANT-2553's write capability and on D49
  (booking goes through Cal.com or Calendly). (Grill G1: decide whether `book` on a connection means
  "the booking adapter's event type that lands on that calendar" or a direct write.)

**s15-templates-calendars.** The templates of s15-templates gain their calendar questions and
default grants: `screens-strangers` gets `free_busy` on the private calendars and `details` + `join`
+ `book` on its public one; `personal` gets `details` on the personal one; `internal` gets
`free_busy` + `join` on the work one; `books-for-me` gets `free_busy` on every connection and `book`
on the one it books into. Each default can be changed in the form.

**s15-roster-calendars.** The roster screen shows each receptionist's granted calendars (name and
colour from the connection, permissions as chips) and changes grants from the screen, with the
pending-approval behaviour of `calendar.grants.set`.

## 4. Done when

A operator with three calendar connections (public, private, work) starts a `screens-strangers`
receptionist from the template in one command, answering only the template's questions; it books
strangers into the public calendar, reads only free or busy from the private one, and never sees a
title, attendee or link from it (proved by a test on the scoped reader). A `personal` receptionist
started from the UI form takes the operator's personal calls. The operator pauses the personal one
from the roster screen: a call to its number is rejected with no model turn, an invitation to it is
not joined, and on resume it works again with its data unchanged. A stranger the first receptionist
screens as a client is passed to the second only because an operator rule says so, and the second
gets the outcome record and nothing of the first one's memory.

## 5. Order and size

| Story | Track | Needs | Size |
|---|---|---|---|
| s15-pause-resume | A | none | medium |
| s15-templates | A | none | medium |
| s15-roster-ui | A | pause-resume, templates | medium |
| s15-handover-rules | A | none | large |
| s15-calendar-grants | B | PANT-2553 connections | large |
| s15-calendar-routing | B | calendar-grants | medium |
| s15-templates-calendars | B | templates, calendar-grants | small |
| s15-roster-calendars | B | roster-ui, calendar-grants | small |

The epic name takes `s15`; `s14` is left for PANT-2553, which this epic follows (D57: "planned as two
epics").

## 6. Questions for the operator

These are the round 1 grill findings that need a decision rather than a test. Each has a
recommendation; see `grill-record.md` for the evidence.

- **Q1 (G1).** Does `book` on a calendar mean "book through the booking adapter whose event type
  lands on that calendar" (keeps D49) or a direct write of the event into that calendar (widens
  PANT-2553's write capability beyond Cardea's own blocks)? Recommended: through the booking adapter.
- **Q2 (G3).** What does a caller hear on a paused receptionist's number? Recommended: busy
  (`reject`), with `forward` to the operator as a setting.
- **Q3 (G4).** Mail and messages that arrive while paused: left unread and handled on resume
  (recommended), or ignored for good?
- **Q4 (G7).** Does handover in v1 include passing a live call, or only "the next time this contact
  reaches the install"? Recommended: `next_contact` first, `call_transfer` as a second story.
- **Q5 (G2).** Is resuming a receptionist that may respond approval-required over API and MCP?
  Recommended: yes (D41 already protects turning `may_respond` on; resuming restores it).
