---
epic: cardea-s14-calendar-blocks
ticket: PANT-2553
status: planned (revised after grill round 1; see grill-record.md)
depends_on: Cal.com and Calendly work of s4 (merged: #170, #171, #182, #189)
followed_by: PANT-2554 (cardea-s15-calendar-assistants), whose track B needs this epic's connections
decisions: D4, D10, D17, D27, D41, D49, D57, D60, D88
generated: 2026-12-22
base: origin/dev 0f4dc6d1 (code claims), merged with origin/dev before the pull request
---

# Several calendars, kept from double-booking with blocks

## 1. What the operator asked for (PANT-2553, D57)

The operator connects many calendars at once, for example ten Google calendars and one Microsoft work
calendar. A busy event in one puts a block in the others, so nothing is double-booked. This replaces
what the operator pays Reclaim for. It also makes the free times a receptionist offers true across all
of the calendars.

The eight asks, numbered as on the ticket:

1. Calendar connections that belong to the install, any number of them, each with a name, an account
   and a colour.
2. A separate write capability that creates, moves and deletes Cardea's own blocks and never touches
   any other event. Google comes first. Microsoft is supported for one work calendar, the one exception
   to D49, named in D57.
3. Sync rules, either per pair or all-to-all. A rule sets:
   - which calendars are read;
   - which calendars receive blocks;
   - the block's title (default "Busy");
   - working hours;
   - whether all-day, tentative and "free" events count;
   - how many days ahead it looks.
4. An internal note on each block, for the operator only. Other people who see the target calendar
   must not learn the source: the block is private, and the note can be a link that only Cardea
   resolves.
5. A block follows its event when the event is moved, shortened, cancelled, or when one occurrence of
   a series changes. A block is never copied again (each block carries a mark), so two-way rules cannot
   loop.
6. Every change is visible and can be undone. There is a dry run before the first sync, a list of
   blocks per calendar, "remove all blocks", and a limit on changes per run.
7. Free times for booking come from every calendar a receptionist is given, not just one.
8. CLI, API, MCP and operator UI. Turning a rule on or widening it needs the operator's approval (D41).

## 2. What is already there (checked on `dev` 0f4dc6d1)

Paths are relative to `apps/receptionist/` unless they start with `apps/`, `docs/` or `.pHive/`.

| Ask | Today | Where |
|---|---|---|
| Connections | None at install level. Each receptionist has one `calendar` adapter. Adapters: `google`, `caldav`, `ics-feed`, `calcom`, `calendly` | `src/contracts/calendar.ts`, `src/adapters/calendar/` |
| Install-level calendar account | One shared concierge Google account (`concierge.google.account`, `client_id`, `poll_seconds`) with full `calendar` scope. `booking.google` and plus-tag routing use it. Secrets are in the install secret store | `src/settings/install.ts:62-69`, `src/adapters/calendar/google/settings.ts:13-15`, `src/adapters/booking/google/descriptor.ts` |
| Install id | None in `src` | (nothing) |
| Event shape | `CalendarEventSchema` is a strict object with `uid`, `originalStart`, times, `status`, `sequence`, people, text and conference. It has no provider id, mark, all-day flag, transparency or the operator's own answer | `src/contracts/calendar.ts:36-48` |
| All-day events | Every reader drops them (Google `events.ts:92`, ICS `parse.ts:5`). An event that fails to parse comes back as `skipped` while the read stays `complete` | `src/adapters/calendar/google/events.ts:85-96` |
| Read errors | No `rate_limited` reason. Google maps everything except 401 to `provider_error` | `src/contracts/calendar.ts:71-84`, `src/adapters/calendar/google/reader.ts:58-59` |
| Reading more calendars | Policy `busy_calendars`: at most 20 ids, same account only, Google freebusy | `src/policy/schema.ts:166`, `src/core/receptionist-runtime.ts:652-677` |
| Busy across several readers | `busyAcross(readers[], window)` merges intervals and returns `complete: false` when one reader fails | `src/calendar/busy.ts:55` |
| Writing to a calendar | The read contract has no write method, and the conformance suite checks that (`readOnly: 'exposes no write method'`). `booking.google` writes bookings into the receptionist's secondary calendar in the concierge account. Internal content goes only to the companion calendar (D4) | `test/conformance/calendar.suite.ts:38`, `src/adapters/calendar/google/secondary-calendar.ts`, `.pHive/CONTEXT.md:48` |
| Google permission | Reader scope: `calendar.events.readonly`. Concierge scope: `calendar`. The operator creates their own Google Cloud client, and the wizard marks Google "advanced" (PR #320, open) | `src/adapters/calendar/google/settings.ts`, `docs/calendar.md` |
| Microsoft | Nothing (D49: nobody here builds it; D57 makes one exception) | none |
| Approvals | API and MCP calls create pending approvals for protected changes. `cardea approve` takes a typed-back code (D41, D93). Operations can declare `approvalRequiredWhen` | `src/operations/ops/approvals.ts`, `src/operations/registry.ts:191-198` |
| Storage | Install SQLite and a file lock | `src/store/sqlite.ts`, `src/store/file-lock.ts` |
| Operator UI | Per-receptionist screens and the wizard; there is no calendars screen | `apps/operator-ui/src/screens/` |

So reading many calendars is half there: Google only, one account, busy times only. The rest is new:
install-level connections, an install id, a richer read shape, a write contract for blocks, the sync
and Microsoft.

## 3. Shape of the work

```mermaid title="Story order"
flowchart LR
  C[s14-connections] --> K[s14-concierge-connection]
  C --> V[s14-read-contract-v2]
  V --> W[s14-block-contract]
  W --> G[s14-blocks-google]
  W --> M[s14-microsoft]
  C --> R[s14-sync-rules]
  W --> E[s14-sync-engine]
  R --> E
  E --> N[s14-block-notes]
  E --> S[s14-sync-safety]
  C --> F[s14-free-times]
  V --> F
  S --> U[s14-operator-ui]
  N --> U
  G -.real provider.-> E
  C --> X[(PANT-2554 track B)]
```

### Fixed boundaries (from the grill)

- **The block writer writes blocks only.** `BlockWriter` is never extended to bookings or to any event
  Cardea did not create as a block. A later epic that writes other events gets its own capability. This
  answers s15 Q1(c) (PANT-2554), which would otherwise widen it.
- **Blocks hold no source text.** The block's description is a short id or nothing. Internal content
  still goes only to the companion calendar (D4), so this epic does not amend D4. G2 dropped the
  `plain` note mode for this reason.
- **Readers given to receptionists never list blocks.** A reader handed to a receptionist (its own
  `calendar` adapter, `busy_connections`, and s15 grants later) drops this install's marked blocks from
  `list()`. They still count in `busy()`. A canary test pins this, and s15 must keep it.

### s14-connections (ask 1, large)

A connection is two things:

- **An account credential** `{ account_id, adapter, account_label, scopes }`. Its secrets are in the
  install secret store under the account id, never in settings, events, approvals or logs.
- **Calendar connections under the account**, `{ id, name, colour, account_id, calendar, can_write }`.
  Ten Google calendars in two accounts take two consents, not ten (G4).

The registry also covers:

- **Limits.** Any number of connections, with a soft cap of 50.
- **Same calendar twice.** Two connections that resolve to the same provider calendar id are refused,
  even across accounts. A calendar shared into a second account would otherwise copy its own events
  back into itself (G3).
- **Install id.** A random install id is generated once and stored in the install database. It is
  carried by backup and restore (`storage.restic`, `storage.folder`) and by a host move. The block mark
  depends on it, and losing it would make every existing block `not_ours` (G10).
- **Operations** (D27): `calendar.accounts.list/add/remove` and
  `calendar.connections.list/show/add/rename/recolour/test/remove`.
- **Adding an account runs only in the terminal.** It needs a consent or device-code sign-in. Like
  today's consent flow, it is excluded from the API and MCP with a written exclusion in
  `operations/exclusions.ts`, so it is not a pending approval (G11).
- **Adding a calendar under an existing account** over API or MCP is a pending approval.
- **Changes that run at once:** rename, recolour and test.
- **Remove** is refused while a rule or a receptionist setting uses the connection.
- Account addresses are masked outside the terminal (`m•••@example.com`). Calendar names that come
  from the provider are outside data (`untrusted`).

Receptionists keep their own `calendar` adapter in this epic. Giving a receptionist a connection is
PANT-2554's grants. This epic does only the minimum needed for ask 7 (s14-free-times).

### s14-concierge-connection (ask 1, small; G15)

The concierge Google account becomes account `concierge` with connection `concierge`, through a
migration that is a no-op on an empty home. The concierge account's primary calendar holds every
receptionist's invitations, so this connection defaults to **not a source**: a rule that names it in
`from` needs an explicit choice and shows a warning. It can be a target without new consent, because
it already has the `calendar` scope. Regression tests pin `booking.google` and plus-tag routing to
read and write exactly as before. This answers PANT-2554 Q6 as recommended there.

### s14-read-contract-v2 (asks 3 and 5; G1, G5)

The sync needs more than the read contract gives. This story adds optional, non-text fields to
`CalendarEvent`:

- `provider_id`
- `block_mark` (the `{install, blockId}` of a Cardea block, of any install)
- `all_day` (date-only start and end)
- `transparency` (`busy` | `free`)
- `self_response` (`accepted` | `tentative` | `declined` | `needs_action` | absent)

It also covers:

- **All-day events are opt-in** (`list(window, { all_day: true })`). The meetings watcher and today's
  callers see exactly what they see now.
- **Rate limits.** The reason `rate_limited` is added to the read error enum. Google maps 429 and 403
  `rateLimitExceeded`/`quotaExceeded` to it.
- **Receptionist-facing readers drop marked blocks from `list()`.** They keep them in `busy()` (see
  the fixed boundaries).
- **Adapters and suite.** Google, CalDAV and ICS fill the fields they can. The calendar conformance
  suite gains cases for each field and keeps `exposes no write method`.

Not verified: whether Google returns `extendedProperties.private` to a different OAuth client or
account than the one that wrote it. The story checks it against the recorded fake and the provider's
documentation. The loop guard does not depend on it (see s14-sync-engine step 2).

### s14-block-contract (ask 2)

A capability of its own, `calendar_blocks`, separate from the read contract. The read contract stays
read-only and keeps its suite.

```ts
interface BlockWriter {
  create(target: TargetRef, block: BlockSpec, signal): Promise<{ providerId: string; uid: string }>;
  update(target: TargetRef, providerId: string, block: BlockSpec, signal): Promise<void>;
  remove(target: TargetRef, providerId: string, signal): Promise<void>;
  listMarked(target: TargetRef, window, signal): Promise<{ blocks: MarkedBlock[]; complete: boolean }>;
}
// BlockSpec: start, end, allDay, title, note (short id or empty), mark { install, blockId }; private and busy fixed
```

- **Only its own events.** `update` and `remove` fetch the event first. They refuse with `not_ours`
  unless the event carries this install's mark. No method takes an arbitrary event. The mark holds the
  install id and an opaque block id, nothing about the source.
- **Always private and busy, nothing sent.** Private and busy are fixed in the adapter, not options.
  There are no attendees and no reminders.
- **Errors** are a fixed enum: `not_ours`, `not_found`, `unauthorised`, `rate_limited`,
  `provider_error`. They carry no provider text, URL or secret.
- **Conformance suite** for every writer. It checks that:
  - an unmarked event is refused, and so is another install's marked event;
  - private and busy round-trip;
  - `listMarked` returns only this install's blocks;
  - the mark holds no source text;
  - `create` returns the uid the provider gives the event (Google `iCalUID`, Graph `iCalUId`).

### s14-blocks-google (ask 2, Google)

`blocks.google` writes to a Google connection with:

- `extendedProperties.private.cardea_block = <install>:<blockId>`
- `visibility: private`
- `transparency: opaque`
- `reminders: { useDefault: false }`
- no attendees and `sendUpdates=none`, so no mail goes out

Write permission:

- **The operator gives it per account, again, in the terminal wizard.** The browser and the API never
  start a consent flow, as today.
- **Scope: `calendar.events`.** Not verified yet whether Google's narrower `calendar.events.owned`
  covers secondary calendars the operator owns. The story checks it and takes the narrower scope if it
  does.
- **Read-only accounts stay sources.** An account with only the read scope can only be a source until
  consent is given again.

**Private is not invisible.** Google's private visibility hides details from viewers with "see all
event details", but not from people with edit or owner rights. The wizard and the docs say so (G18).
This is from the provider's documentation and not verified here.

### s14-microsoft (ask 2, the D57 exception)

One adapter pair on Microsoft Graph:

- **Reader:** `calendarView` with `Prefer: outlook.timezone="UTC"`, plus
  `$expand=singleValueExtendedProperties` for the mark.
- **Writer:** the mark in a fixed-GUID single-value extended property, `sensitivity: private`,
  `showAs: busy`, `isReminderOn: false`, no attendees.

Sign-in and permissions:

- **Own app registration.** The operator registers their own Entra app, as with the Google client.
  The wizard says where, and that "Allow public client flows" must be on.
- **Device-code sign-in** in the terminal, which needs no local listener.
- **Permissions:** `Calendars.ReadWrite` and `offline_access`.
- **Feasibility not verified here (G19).** None of these details has been tried here; the story
  checks each against the provider's documentation and the recorded fake.

When the work tenant refuses outside apps (admin consent required), the wizard says so. It offers the
calendar's published ICS address through the existing `ics-feed` adapter instead. That connection can
be a source, never a target, and Outlook may take hours to update a published calendar. `cardea
doctor` says which kind of connection it is. The reader passes the calendar read suite and the writer
passes the calendar_blocks suite. `docs/adapters.md` notes that this is the one Microsoft adapter, for
D57.

### s14-sync-rules (ask 3)

Each rule is install-level. Its fields:

| Field | Meaning | Default |
|---|---|---|
| `id`, `name` | Identify the rule | |
| `from` | Connections read: a list, or `all` | |
| `to` | Connections that receive blocks: a list, or `all` | |
| `title` | Block title | "Busy" |
| `working_hours` | Per weekday, in a time zone | absent: all day |
| `count.all_day` | All-day events count | no |
| `count.tentative` | Events the operator answered "tentative" count | yes |
| `count.free` | Events marked "free" count | no |
| `days_ahead` | How far ahead the rule looks | 14, max 60 |
| `note_mode` | `link` or `none` | `link` |
| `enabled` | Rule is on | |

Declined and cancelled events never count.

- **What `all` expands to.** `all` never includes the target itself. It never includes a connection
  with `can_write: false` as a target, and never the concierge connection as a source unless the rule
  names it.
- **Changes that need approval over API or MCP** (D41), done through `approvalRequiredWhen`:
  - enabling a rule;
  - adding a source or target;
  - widening `days_ahead` or `count`;
  - changing `title` (others see it);
  - `note_mode` from `none` to `link`.
- **Install-level settings that need approval over API or MCP:** raising
  `blocks.max_changes_per_run` and lowering `blocks.sync_minutes` (G11).
- **Changes that run at once:** disabling, narrowing and removing.
- **Disable** keeps the rule's blocks frozen as they are.
- **Remove** asks whether to remove the rule's blocks too (default yes). If not, the blocks stay and
  `blocks.list` shows them as `orphaned`, so remove-all can still find them (G8).
- **A rule cannot be enabled without a dry run.** The dry run must be on record for the rule's current
  shape (s14-sync-safety).
- `title` is operator text: a single line of at most 100 characters, never filled from the source
  event.

### s14-sync-engine (asks 3 and 5, large)

One reconcile loop per install runs every `blocks.sync_minutes` (default 5, min 2). It holds the
install's sync file lock (`store/file-lock.ts`), so a CLI dry run or `remove-all` never runs at the same
time as the daemon's loop (G20). State lives in the install SQLite (`blocks`, `runs`, `changes`).

1. **Read each source once per run**, whatever the number of rules: ten calendars all-to-all are
   ninety directions but ten reads. Each read covers the whole window `[now, now + max days_ahead]`,
   with all-day events opted in.
2. **Loop guard.** Drop every event with a `block_mark` from any install. Also drop every event whose
   `uid` is the stored uid of a block (the `iCalUID` / `iCalUId` returned at create). This catches
   sources read through a feed that loses the mark (G3).
3. **Filter by the rule.** Apply the counts, `self_response`, transparency and working hours. A
   wanted block is keyed by `(rule, source connection, uid, originalStart, target)`. So a moved,
   shortened or cancelled occurrence updates or removes its own block, and one changed occurrence of a
   series touches one block. If the target already holds an unmarked event with the same `uid` that
   overlaps in time (the same invitation in two of the operator's accounts), no block is made (G17).
4. **Diff against the state table and `listMarked` of each target.** The state table holds: id, rule,
   source key, target connection, provider id, uid, start, end, all_day, hash, state. A block the
   operator deleted or moved by hand is marked `tombstoned`. It is not recreated or moved back, and
   `blocks.list` shows it (G9).
5. **Removals need a complete read (G7).** A source keeps its blocks unchanged for the run if any of
   these happened:
   - its read failed;
   - it returned `complete: false`;
   - it returned `skipped > 0`;
   - it hit a page cap;
   - it has no time zone.

   If a complete read would still remove more than 30% of one source's blocks, the run stops for that
   source and tells the operator.
6. **Write through the block writer.** Record every change in the run log, with before and after
   times. Never record the source title.
7. **Cap changes per run.** Stop at `blocks.max_changes_per_run` (default 50). The rest waits, the run
   is marked `capped`, and the operator is told once (through the D88 notification path).
8. **Back off on rate limits.** A `rate_limited` answer backs that account off across runs, with
   doubling delays up to one hour, shown in `cardea doctor` (G5). Google's per-user quotas are not
   verified here.

Time zones: all-day sources become all-day blocks on the same dates in the target's time zone. Working
hours are in the rule's time zone. Fake-clock tests cover:

- the spring and fall DST changes;
- an all-day event;
- an event that crosses midnight;
- an event that crosses a working-hours edge (G16).

Push notifications (Google watch, Graph subscriptions) need a public address and are left out of v1.

### s14-block-notes (ask 4, small)

`note_mode` per rule:

- `link` (default): the block's description is one line, `Cardea block <short id>`. `cardea blocks
  show <id>` and the operator UI (operator listener only) resolve it to the source.
- `none`: no description.

There is no mode that writes the source's name or title onto the calendar. A later epic can add one
only by amending D4 with the operator (G2).

What `blocks.show` returns:

- **The source event's title** goes in the `untrusted` field (`control/untrusted.ts`) and only to the
  CLI and an operator-UI session (G12).
- **An MCP client with `read` scope** gets times, rule and connection ids only, never the title.

### s14-sync-safety (ask 6)

Operations:

- **`blocks.sync --dry-run [--rule]`**
  - Shows the plan: create, update and remove counts per target, with times only.
  - Shows the total number of changes and an estimated time to converge at the current cap and
    interval.
  - Writes nothing. It is recorded as the dry run of the rule's current shape.
- **First fill.** The first run after a rule is enabled may use a one-time allowance (`--initial-fill
  N`, at most 2000, given in the terminal or approved). This lets ten calendars all-to-all converge in
  minutes rather than hours (G6).
- **`blocks.list <connection>`** lists the blocks in a calendar, each with:
  - rule, times and source connection;
  - its state: `live`, `tombstoned` or `orphaned`.
- **`blocks.remove-all <connection> [--rule]`**
  - Removes every block of this install in that calendar, including ones missing from the state table
    (found by `listMarked`).
  - Disables the rules that target the calendar.
  - Runs at once from any surface, because it only removes Cardea's own events. Over API or MCP it
    also notifies the operator.
- **`blocks.undo <run>`**
  - Pauses (disables) the rules involved first, so the next run does not redo the work (G8).
  - Then reverses the run's changes that still match what the run wrote. Others are listed as skipped.
- **`blocks.runs` and `blocks.run <id>`** show the run log.

### s14-free-times (ask 7)

The free times a receptionist offers are worked out over its own `calendar` adapter and every
connection in `calendar.busy_connections`, through `busyAcross` (`src/calendar/busy.ts:55`).

- **The setting.** `calendar.busy_connections` is a protected receptionist setting; over API or MCP a
  change is a pending approval.
- **Relation to s15 (G13).** It is defined to be exactly PANT-2554's future `free_busy` grant: a
  connection id with busy times only. s15-calendar-scope's migration must fold `busy_connections`
  into `free_busy` grants as well as `busy_calendars`. This is noted for PANT-2554.
- **Failure.** If one connection cannot be read, nothing is offered, as today.
- **Cardea's blocks count as busy.** That is the point.

### s14-operator-ui (ask 8)

A Calendars screen:

- **Accounts and connections:** colour, adapter, read or write, last read, errors, back-off.
- **Rules:** sources and targets as colour chips, and enabled state, with a pending approval shown.
- **Block counts per target**, with tombstoned and orphaned blocks listed.
- **Before enabling a rule:** the dry-run plan and the time to converge.
- **The run log.**
- **"Remove all blocks"**, with a confirmation.

Every button is an operation (D27). Outside text is rendered as text.

## 4. Done when

Tests use fakes. The operator also runs it once against real accounts: two Google accounts with three
calendars between them, and one Microsoft calendar. It is done when all of this holds:

- An all-to-all rule passes its dry run and is enabled through an approval.
- A meeting in calendar A puts a private "Busy" block in B, C and the Microsoft calendar. The block's
  description holds only a short id.
- Moving the meeting moves the blocks.
- Deleting one occurrence of a series removes that one block.
- No block is ever copied into a further block.
- A block the operator deletes by hand is not recreated.
- A receptionist given A and B offers no time that is busy in either, and never sees a block in a
  `list()`.
- "Remove all blocks" on C leaves only the operator's own events in C.
- The docs say that people with edit rights on a target can still open a private block.

## 5. Order and size

| Story | Needs | Size | Criteria |
|---|---|---|---|
| s14-connections | none | large | S14.01-06 |
| s14-concierge-connection | connections | small | S14.07-08 |
| s14-read-contract-v2 | connections | medium | S14.09-12 |
| s14-block-contract | read-contract-v2 | medium | S14.13-15 |
| s14-blocks-google | block-contract | medium | S14.16-18 |
| s14-microsoft | block-contract | large | S14.19-22 |
| s14-sync-rules | connections | medium | S14.23-26 |
| s14-sync-engine | block-contract, sync-rules | large | S14.27-36 |
| s14-block-notes | sync-engine | small | S14.37-38 |
| s14-sync-safety | sync-engine | medium | S14.39-43 |
| s14-free-times | connections, read-contract-v2 | small | S14.44-45 |
| s14-operator-ui | sync-safety, block-notes | medium | S14.46-47 |

The engine's tests use the fake writer, so it starts after s14-block-contract, beside
s14-blocks-google and s14-microsoft (G21). The operator's real-account check waits for
s14-blocks-google.

## 6. Questions for the operator

None of these is a locked decision until the operator answers; the decision number is given when it
is locked.

- **Q1. Block note.** Use `link` by default (the description says `Cardea block <id>`; you look the
  source up in Cardea), with `none` as the option? A mode that writes the source's title on the
  calendar was dropped, because the target calendar is not the companion calendar (D4). Recommended:
  `link`.
- **Q2. Per occurrence or per series.** A recurring source event can get one block per occurrence in
  the window, which is simple and exact for changed occurrences but means more writes. Or it can get
  one recurring block with exceptions. Recommended: per occurrence, with `days_ahead` at 14 keeping
  the count small.
- **Q3. Google permission.** Every Google account that gets blocks gives `calendar.events` again in
  the terminal (or `calendar.events.owned` if it fits). An account read with the old scope stays a
  source only. Accept? Note that a private block is still readable by people with edit rights on that
  calendar.
- **Q4. Microsoft refused by the tenant.** Fall back to the published ICS address as a source only?
  Blocks from work would go to the other calendars, and nothing would be written into work.
  Recommended: yes.
- **Q5. Change limit.** Ten calendars all-to-all with about 40 events each over 14 days is about 3,600
  blocks. That takes about 6 hours at 50 changes per 5 minutes. Recommended:
  - 50 changes per run in steady state;
  - a one-time first fill of up to 2000, shown in the dry run with its time to converge;
  - a stop when a run would remove more than 30% of one source's blocks.
- **Q6. Concierge account.** Make the concierge Google account a connection (`concierge`), so there is
  one owner of "a calendar account in this install" (PANT-2554 Q6)? It would be a target, but not a
  source unless a rule names it. Recommended: yes.
- **Q7. Sync interval.** Every 5 minutes by default, which is ten reads per run for ten calendars.
  Recommended: yes, with 2 minutes as the lowest setting.
