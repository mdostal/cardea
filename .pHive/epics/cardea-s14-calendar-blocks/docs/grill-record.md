---
epic: cardea-s14-calendar-blocks
round_number: 1
source_draft: .pHive/epics/cardea-s14-calendar-blocks/docs/plan.md (commit 25ebd076)
base: origin/dev 0f4dc6d1
generated: 2026-12-22
reviewer: independent grill agent (no access to the planner's reasoning, only the draft and the code)
unresolved_count: 0   # every finding is answered in the revised plan; Q1, Q3, Q5 and Q6 still wait on the operator, and G13/G14 need a note on PANT-2554
---

# Grill record: cardea-s14-calendar-blocks, round 1

The reviewer read the draft against `CLAUDE.md`, `.pHive/CONTEXT.md`, the decisions and the code on
`dev`. Before revising, the planner spot-checked this evidence in the code. Paths are relative to
`apps/receptionist/`.

- `CalendarEventSchema` is a strict object with no mark (`src/contracts/calendar.ts:36-48`).
- The Google reader drops all-day events and returns `skipped` (`src/adapters/calendar/google/events.ts:85-96`).
- There is no install id in `src`.
- The concierge settings are at `src/settings/install.ts:62-69`.
- The companion calendar is the only calendar for internal content (`.pHive/CONTEXT.md:48`, D4).
- `approvalRequiredWhen` exists (`src/operations/registry.ts:197`).

Summary: 21 findings. 2 blockers (G1, G2), 14 should-fix (G3 to G16) and 5 notes (G17 to G21).
Section 2 says how the revised plan answers each one.

## 1. Findings

**G1. The read contract cannot carry the loop guard or the counts (blocker).** `CalendarEvent` has
no mark, provider id, all-day flag, transparency or the operator's own answer. Every reader drops
all-day events. `status: tentative` is the event's status, not the operator's answer. Add a story
before the engine that extends the read contract and its suite, with all-day events opt-in.

**G2. `plain` notes and blocks leak through s15 `details` grants and the meetings watcher (blocker).**
With a `details` grant, a receptionist given calendar B would read calendar A's titles in `plain`
block notes. That contradicts D4 (the companion calendar is the only one that gets internal content).
Readers given to receptionists should drop blocks from `list()`, with a canary test. Drop `plain`, or
put it behind an approval and amend D4.

**G3. The loop guard's fallback keys don't match (should-fix).** The state table keeps the provider
event id, but feeds expose `uid` (`iCalUID`). Store the uid returned at create. Also refuse two
connections that resolve to the same calendar.

**G4. Connection = account or calendar? (should-fix)** Google settings hold one calendar per adapter.
Ten calendars would mean ten consents. Split the account credential from the calendar connections.

**G5. `rate_limited` never fires on reads (should-fix).** Everything except 401 maps to
`provider_error`, and the enum has no `rate_limited`. Add it, map 429 and 403 quota answers, and back
off across runs.

**G6. The change cap makes convergence take hours (should-fix).** Ten calendars all-to-all is about
3,600 creates, which takes about 6 hours at 50 per 5 minutes. Show the total and the time to converge
in the dry run, and add a one-time first-fill allowance.

**G7. `skipped` events and page caps can delete blocks (should-fix).** Step 5 only guards
`complete: false`. Treat skipped events, a page cap or a missing time zone as incomplete, and stop
when a run would remove too large a share of one source's blocks.

**G8. Undo and rule disable/remove are underspecified (should-fix).** Undo with the rule still enabled
is redone by the next run. The draft did not say what happens to blocks on disable or remove.

**G9. Manual edits to blocks cause a fight (should-fix).** A block the operator deletes or moves would
be recreated or moved back forever. Read targets with `listMarked` and keep tombstones.

**G10. No install id exists for the mark (should-fix).** Generate and persist one. It must survive
backup, restore and a host move.

**G11. The D41 list is incomplete (should-fix).** It is missing the note mode, the title, raising the
change limit and lowering the interval. Adding an account needs a terminal sign-in, so it is a written
exclusion, not a pending approval. Use `approvalRequiredWhen`.

**G12. Source titles reach API and MCP readers unmarked (should-fix).** `blocks.show` and `blocks.list`
need the title in `untrusted`, only for the CLI and the operator UI. An MCP client with `read` scope
gets times and ids only.

**G13. The interim `busy_connections` conflicts with s15 (should-fix).** s15's migration folds only
`busy_calendars`. Define `busy_connections` as exactly s15's `free_busy` grant and name it in s15.

**G14. s15 Q1(c) contradicts ask 2 (should-fix).** s15 offers to widen this epic's writer to
bookings. State in s14 that the block writer is never extended.

**G15. The concierge migration is risky inside a large story (should-fix).** `booking.google` and
plus-tag routing depend on the account, and its primary calendar holds every receptionist's
invitations. Make the migration its own story with regression tests, and default it to "not a
source".

**G16. Time zones and all-day blocks (should-fix).** Add fake-clock tests for DST, all-day events and
events that cross midnight or the working-hours edges.

**G17. The same meeting in several calendars (note).** An invitation in two of the operator's
accounts would get a redundant block next to the real event. Skip it when the target holds an
overlapping unmarked event with the same uid.

**G18. "Private" only hides details from some viewers (note).** People with edit or owner rights and
Exchange delegates still see the details. Not verified; say it in the wizard and in "Done when".
Whether private extended properties can be read through another client is not verified either.

**G19. Microsoft feasibility is not verified (note).** The device code needs "Allow public client
flows". Reading the mark needs `$expand`. Published ICS can lag by hours. The reader must also pass
the calendar read suite.

**G20. Concurrency and storage aren't specified (note).** Say where the tables live, and take a file
lock per install sync.

**G21. Ordering and a stale reference (note).** The engine depends only on the fake writer.
`install.ts:54-60` should be `:62-69`.

## 2. How the revised plan answers them

| Finding | Answer in the revised plan |
|---|---|
| G1 | New story **s14-read-contract-v2** (S14.09-12): optional `provider_id`, `block_mark`, `all_day`, `transparency`, `self_response`; all-day events opt-in; suite cases. The engine depends on it. |
| G2 | `plain` is dropped; note modes are `link` and `none`. Receptionist-facing readers drop blocks from `list()` and keep them in `busy()` (S14.11). D4 is not amended. Fixed boundary in plan §3. Q1 is reworded. |
| G3 | `create` returns the provider uid, the state table stores it, and the loop guard matches on it (S14.14, S14.30). Same provider calendar twice is refused (S14.04). |
| G4 | s14-connections splits accounts (credential, scopes) from calendar connections (S14.01). |
| G5 | `rate_limited` is added to the read enum, with Google 429/403 mapping (S14.10). The engine backs off across runs, shown in doctor. Google quotas are marked not verified. |
| G6 | The dry run shows the total and the time to converge. A one-time first fill of up to 2000 (S14.39, S14.42). Q5 now gives the numbers. |
| G7 | Skipped events, a page cap and a missing time zone count as incomplete. A stop at 30% removal per source (S14.31). |
| G8 | Undo disables the rules involved first (S14.41). Disable freezes the blocks. Remove asks; kept blocks show as `orphaned` (S14.26). |
| G9 | The engine reads targets with `listMarked`. A block changed by hand becomes `tombstoned` and is not recreated (S14.33). |
| G10 | The install id is generated, persisted and carried by backup and restore (S14.05). |
| G11 | The approval list is extended: title, note mode, change limit, interval (S14.23). Adding an account is a terminal-only written exclusion (S14.02, S14.06). |
| G12 | `blocks.show` puts the title in `untrusted` for the CLI and the operator UI only. MCP `read` gets times and ids (S14.37-38). |
| G13 | `busy_connections` is defined as exactly s15's `free_busy` grant. The s15 migration must fold it; this is to be noted on PANT-2554 (s14-free-times). |
| G14 | Fixed boundary: the block writer is never extended to bookings (plan §3, s14-block-contract). This is to be noted on PANT-2554 for its Q1(c). |
| G15 | New story **s14-concierge-connection** (S14.07-08) with booking and plus-tag regression tests. Not a source unless a rule names it. |
| G16 | Fake-clock DST, all-day, midnight and working-hours-edge test (S14.35). |
| G17 | The engine skips a target that holds an overlapping unmarked event with the same uid (S14.34). |
| G18 | The wizard, `docs/calendar.md`, "Done when" and Q3 say that edit rights still see private blocks. Private extended-property visibility is checked in s14-read-contract-v2. Both are marked not verified. |
| G19 | s14-microsoft names public client flows, `$expand`, the feed lag and the read suite, all marked not verified. |
| G20 | State lives in the install SQLite. The sync holds the install file lock (s14-sync-engine). |
| G21 | The engine depends on s14-block-contract and s14-sync-rules, not on s14-blocks-google. The line reference is corrected. |
