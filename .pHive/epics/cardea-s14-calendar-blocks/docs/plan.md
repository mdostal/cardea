---
epic: cardea-s14-calendar-blocks
ticket: PANT-2553
status: planned (draft for grill round 1)
depends_on: Cal.com and Calendly work of s4 (merged: #170, #171, #182, #189)
followed_by: PANT-2554 (cardea-s15-calendar-assistants), whose track B needs this epic's connections
decisions: D10, D17, D27, D41, D45, D49, D57, D60, D88
generated: 2026-12-22
base: origin/dev 0f4dc6d1
---

# Several calendars, kept from double-booking with blocks

## 1. What the operator asked for (PANT-2553, D57)

The operator connects many calendars at once (for example ten Google calendars and one Microsoft
work calendar). A busy event in one puts a block in the others, so nothing is double-booked. This
replaces what the operator pays Reclaim for, and makes the free times a receptionist offers true
across all of them.

The eight asks, numbered as on the ticket:

1. Calendar connections that belong to the install, any number, each with a name, an account and a
   colour.
2. A separate write capability: create, move and delete Cardea's own blocks, never any other event.
   Google first; Microsoft for one work calendar (the one exception to D49, named in D57).
3. Sync rules, per pair or all-to-all: which calendars are read, which receive blocks, the block's
   title (default "Busy"), working hours, whether all-day, tentative and "free" events count, how many
   days ahead.
4. An internal note on each block, for the operator only. Others who see the target calendar must not
   learn the source: the block is private, and the note can be a link only Cardea resolves.
5. A block follows its event (moved, shortened, cancelled, one occurrence of a series changed). A block
   is never copied again (each carries a mark), so two-way rules cannot loop.
6. Every change is visible and can be undone: a dry run before the first sync, a list of blocks per
   calendar, "remove all blocks", a limit on changes per run.
7. Free times for booking come from every calendar a receptionist is given, not one.
8. CLI, API, MCP and operator UI; turning a rule on or widening it needs the operator's approval (D41).

## 2. What is already there (checked on `dev` 0f4dc6d1)

Paths are relative to `apps/receptionist/` unless they start with `apps/` or `docs/`.

| Ask | Today | Where |
|---|---|---|
| Connections | None at install level. One `calendar` adapter per receptionist; adapters `google`, `caldav`, `ics-feed`, `calcom`, `calendly` | `src/contracts/calendar.ts`, `src/adapters/calendar/` |
| Install-level calendar account | One shared concierge Google account (`concierge.google.account`, `client_id`, `poll_seconds`), full `calendar` scope; secrets in the install secret store | `src/settings/install.ts:54-60`, `src/adapters/calendar/google/settings.ts:13-15` |
| Reading further calendars | Policy `busy_calendars` (max 20 ids, same account only, Google freebusy) | `src/policy/schema.ts:166`, `src/core/receptionist-runtime.ts:650-675` |
| Busy across several readers | `busyAcross(readers[], window)` merges intervals; `complete: false` when one fails | `src/calendar/busy.ts:55` |
| Writing to a calendar | Read contract has no write method, and the conformance suite checks it (`readOnly: 'exposes no write method'`). `booking.google` writes bookings into the receptionist's secondary calendar of the concierge account | `test/conformance/calendar.suite.ts:38`, `src/adapters/calendar/google/secondary-calendar.ts` |
| Google permission | Reader: `calendar.events.readonly`; concierge: `calendar`. The operator creates their own Google Cloud client; Google is "advanced" in the wizard (PR #320, open) | `src/adapters/calendar/google/settings.ts`, `docs/calendar.md` |
| Microsoft | Nothing (D49: nobody here builds it; D57 makes one exception) | none |
| Approvals | API/MCP create pending approvals for protected changes; `cardea approve` with a typed-back code (D41, D93) | `src/operations/ops/approvals.ts`, `src/settings/protected.ts` |
| Operator UI | Per-receptionist screens and wizard; no calendars screen | `apps/operator-ui/src/screens/` |

So: reading many calendars is half there (Google only, one account, busy only); install-level
connections, a write contract for blocks, the sync and Microsoft are new.

## 3. Shape of the work

```mermaid title="Story order"
flowchart LR
  C[s14-connections] --> W[s14-block-contract]
  W --> G[s14-blocks-google]
  W --> M[s14-microsoft]
  C --> R[s14-sync-rules]
  G --> E[s14-sync-engine]
  R --> E
  E --> N[s14-block-notes]
  E --> S[s14-sync-safety]
  C --> F[s14-free-times]
  S --> U[s14-operator-ui]
  N --> U
  M -.after.-> E
  C --> X[(PANT-2554 track B)]
```

### s14-connections (ask 1, large)

An install-level registry of calendar connections: `{ id, name, colour, adapter, account_label,
settings }`, secrets in the install secret store under the connection id, never in settings, events or
logs. Any number (soft cap 50). Operations `calendar.connections.list/show/add/rename/recolour/test/remove`
(D27). The adapters are the existing reader adapters, given at install level; their wizard steps are
reused (`cardea calendar connect`). Adding a connection over API/MCP is a pending approval (it is an
adapter choice and a secret, D41); rename, recolour, test run; remove is refused while a rule or a
receptionist uses it.

- The concierge Google account becomes connection `concierge` by a migration (answers PANT-2554 Q6 as
  recommended there; see Q6 below). No-op on an empty home.
- Receptionists keep their own `calendar` adapter in this epic. Giving a receptionist a connection is
  PANT-2554's grants (s15-calendar-scope); this epic needs only the minimum for ask 7 (s14-free-times).
- `name` and `account_label` are operator text; the account address is shown masked outside the
  terminal (`m•••@example.com`).

### s14-block-contract (ask 2)

A capability of its own, `calendar_blocks`, separate from the read contract, which stays read-only and
keeps its suite. Shape:

```ts
interface BlockWriter {
  create(target: TargetRef, block: BlockSpec, signal): Promise<{ eventId: string }>;
  update(target: TargetRef, eventId: string, block: BlockSpec, signal): Promise<void>;
  remove(target: TargetRef, eventId: string, signal): Promise<void>;
  listMarked(target: TargetRef, window, signal): Promise<{ blocks: MarkedBlock[]; complete: boolean }>;
}
// BlockSpec: start, end, allDay, title, note, mark: { install, blockId }, private: true (fixed)
```

- **Only its own events.** `update` and `remove` fetch the event first and refuse (`not_ours`) unless it
  carries this install's mark. There is no method that takes an arbitrary event. The mark holds an
  install id and an opaque block id, nothing about the source.
- **Always private and busy.** Visibility private / sensitivity private and busy (opaque) are fixed in
  the adapter, not options.
- **Errors** are a fixed enum (as `CalendarReadError`): `not_ours`, `unauthorised`, `rate_limited`,
  `not_found`, `provider_error`, ...
- A conformance suite every writer passes against its fake: refuses an unmarked event; a marked event of
  another install is not ours either; private and busy round-trip; `listMarked` returns only marked
  events; no source text in the mark.

### s14-blocks-google (ask 2, Google)

`blocks.google` on a Google connection: `extendedProperties.private.cardea_block = <install>:<blockId>`,
`visibility: private`, `transparency: opaque`, `reminders: { useDefault: false }`, no attendees, so no
mail goes out. Needs a write permission per account, given again by the operator in the terminal
wizard (the browser and API never start a consent flow, as today). Scope: `calendar.events` on that
account (not verified yet whether Google's narrower `calendar.events.owned` covers secondary calendars
the operator owns; the story checks it and takes the narrower one if it does). A connection made with
the read scope stays read-only and can only be a source until consent is given again.

### s14-microsoft (ask 2, the D57 exception)

One adapter pair on Microsoft Graph: read (`calendarView` with `Prefer: outlook.timezone="UTC"`) and
write (`singleValueExtendedProperties` with a fixed GUID-named property holding the mark, `sensitivity:
private`, `showAs: busy`, `isReminderOn: false`). The operator registers their own Entra app (as with
the Google client; the wizard says where), and signs in with the device-code flow in the terminal, which
needs no local listener. Permissions: `Calendars.ReadWrite` and `offline_access`.

- **When the work tenant refuses outside apps** (admin consent required), the wizard says so and
  offers the calendar's published ICS address (Outlook "publish calendar") through the existing
  `ics-feed` adapter: it can then be a source, never a target. `cardea doctor` names which.
- `docs/adapters.md` and D49 text note that this is the one Microsoft adapter, for D57.

### s14-sync-rules (ask 3)

Install-level rules, each `{ id, name, from: [conn] | 'all', to: [conn] | 'all', title (default
"Busy"), working_hours (per weekday, time zone), count: { all_day, tentative, free } (defaults: no,
yes, no), days_ahead (default 14, max 60), note_mode, enabled }`. `all` never includes the target
itself, and never a read-only connection as a target. Operations `blocks.rules.list/show/set/enable/
disable/remove`.

- Over API/MCP, enabling a rule, adding a target or source, or widening days or what counts is a
  pending approval (D41). Disabling, narrowing and removing run at once.
- A rule cannot be enabled until it has a dry run on record whose plan the operator has seen
  (s14-sync-safety).
- `title` is operator text, single line, max 100; it is never filled from the source event.

### s14-sync-engine (asks 3 and 5, large)

One reconcile loop per install, every `blocks.sync_minutes` (default 5, min 2):

1. Read each source connection once per run, whatever the number of rules (ten calendars all-to-all are
   ninety directions but ten reads), the whole window `[now, now + max days_ahead]`.
2. Drop every event that carries a Cardea mark (any install), and every event whose id is a block in
   the state table (for sources read without marks, e.g. a Google calendar read through its feed).
   This is the loop guard.
3. Filter by the rule's counts and working hours; one wanted block per (rule, source occurrence,
   target), keyed by `(source conn, uid, originalStart)`, so a moved, shortened or cancelled occurrence
   updates or removes its own block, and one changed occurrence of a series touches one block.
4. Diff against the state table (`blocks`: id, rule, source key, target conn, target event id, start,
   end, all_day, hash). Create, update, remove.
5. **Never remove on an incomplete read.** A source whose read is `complete: false` or failed keeps its
   blocks as they are this run.
6. Write through the block writer; record every change in a run log (`runs`, `changes`) with before and
   after times, never the source title.
7. Stop at `blocks.max_changes_per_run` (default 50): the rest waits, the run is marked `capped`, the
   operator is told once (D88 notification path).

A `rate_limited` answer backs off that connection for the run. Push notifications (Google watch, Graph
subscriptions) need a public address and are left out of v1.

### s14-block-notes (ask 4)

`note_mode` per rule:

- `link` (recommended default): the block's description is one line, `Cardea block <short id>`, and
  `cardea blocks show <id>` or the operator UI (operator listener only) shows the source connection and
  event. Nothing on the calendar names the source.
- `plain`: the description says the source connection's name and the event's title. Only for targets
  nobody else sees in detail; the wizard says that a calendar shared with "see all event details" or
  edit rights shows it.
- `none`: no description.

The source title is outside data: it is written as plain text only in `plain` mode, cut to 200
characters, and never in the block's title, the mark, logs or events.

### s14-sync-safety (ask 6)

- `blocks.sync --dry-run [--rule]`: the plan (create/update/remove counts and per target, times only),
  writes nothing, and is recorded as the rule's dry run.
- `blocks.list <connection>`: blocks in a calendar with rule, times and source connection.
- `blocks.remove-all <connection> [--rule]`: removes every marked block of this install in that
  calendar, also ones missing from the state table (found by `listMarked`), and disables the rules that
  target it. Runs at once from any surface (it only removes Cardea's own events); over API/MCP it also
  notifies the operator.
- `blocks.undo <run>`: reverses the changes of one run that still match what the run wrote.
- `blocks.runs` and `blocks.run <id>`: the run log.

### s14-free-times (ask 7)

The free times a receptionist offers are worked out over every connection it reads, through
`busyAcross` (`src/calendar/busy.ts:55`), plus its own `calendar` adapter. Until PANT-2554's grants
land, a receptionist reads connections through a setting `calendar.busy_connections: [conn ids]`
(protected; over API/MCP a pending approval), which s15-calendar-scope later folds into `free_busy`
grants, as it folds `busy_calendars`. If one cannot be read, nothing is offered (as today). Cardea's own
blocks count as busy: that is the point.

### s14-operator-ui (ask 8)

A Calendars screen: connections with colour, adapter, read/write, last read and errors; rules with
sources and targets as colour chips and enabled state (pending approval shown); per target the block
count; the dry-run plan before enabling; the run log; "remove all blocks" with a confirmation. Every
button is an operation (D27). Outside text is rendered as text.

## 4. Done when

With fakes in tests, and once by the operator against real accounts: three Google connections and one
Microsoft connection; an all-to-all rule passes its dry run and is enabled through an approval. A
meeting in calendar A puts a private "Busy" block in B, C and the Microsoft calendar, none of which
names the source to a viewer with "see all event details"; moving the meeting moves the blocks; deleting
one occurrence of a series removes that one block; no block is ever copied into a further block. A
receptionist given A and B offers no time that is busy in either. "Remove all blocks" on C leaves only
the operator's own events in C.

## 5. Order and size

| Story | Needs | Size | Criteria |
|---|---|---|---|
| s14-connections | none | large | S14.01-05 |
| s14-block-contract | connections | medium | S14.06-08 |
| s14-blocks-google | block-contract | medium | S14.09-11 |
| s14-microsoft | block-contract | large | S14.12-15 |
| s14-sync-rules | connections | medium | S14.16-18 |
| s14-sync-engine | blocks-google, sync-rules | large | S14.19-25 |
| s14-block-notes | sync-engine | small | S14.26-27 |
| s14-sync-safety | sync-engine | medium | S14.28-31 |
| s14-free-times | connections | small | S14.32-33 |
| s14-operator-ui | sync-safety, block-notes | medium | S14.34-35 |

`s14-microsoft` can run beside the engine; the engine's tests use the fake writer, and the Microsoft
writer passes the same suite.

## 6. Questions for the operator

None is a locked decision until the operator answers; the decision number is given when it is locked.

- **Q1. Block note default.** `link` (nothing on the calendar names the source; you look it up in
  Cardea) or `plain` (source name and title in the private description)? Recommended: `link`.
- **Q2. Per occurrence or per series.** A recurring source event gets one block per occurrence in the
  window (simple, exact for changed occurrences, more writes) or one recurring block with exceptions?
  Recommended: per occurrence, with `days_ahead` 14 keeping the count small.
- **Q3. Google permission.** Every written-to Google account gives `calendar.events` (or
  `calendar.events.owned` if it fits) again in the terminal. Accept, knowing that a Google account read
  only with the old scope stays a source only?
- **Q4. Microsoft refused by the tenant.** Fall back to the published ICS address as a source only
  (blocks from work go to the others, nothing is written into work)? Recommended: yes.
- **Q5. Change limit.** Default 50 changes per run, rest waits for the next run and you are told.
  Recommended: yes; the first real run after enabling is capped at 20.
- **Q6. Concierge account.** Make the install's concierge Google account a connection (`concierge`), so
  there is one owner of "a calendar account in this install" (PANT-2554 Q6)? Recommended: yes.
- **Q7. Sync interval.** Every 5 minutes by default (ten reads per run for ten calendars). Recommended:
  yes, with 2 minutes as the lowest setting.
